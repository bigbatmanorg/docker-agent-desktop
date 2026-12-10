package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeList writes a DOCKER_AGENT_DESKTOP_INSTRUCTIONS file listing the given files and points the env at it.
func writeList(t *testing.T, dir string, files ...instrFile) string {
	t.Helper()
	list := filepath.Join(dir, "instructions.json")
	raw, _ := json.Marshal(instrList{Files: files, Record: filepath.Join(dir, "instructions-loaded.json")})
	if err := os.WriteFile(list, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS", list)
	return list
}

func runHook(t *testing.T) []instrContext {
	t.Helper()
	var out bytes.Buffer
	if code := runInstructionsHook(strings.NewReader(`{"hook_event_name":"turn_start","cwd":"/x"}`), &out); code != 0 {
		t.Fatalf("exit %d", code)
	}
	var v struct {
		HSO struct {
			Event string         `json:"hook_event_name"`
			Ctx   []instrContext `json:"instruction_context"`
		} `json:"hook_specific_output"`
	}
	if err := json.Unmarshal(out.Bytes(), &v); err != nil {
		t.Fatalf("output %q: %v", out.String(), err)
	}
	if v.HSO.Event != "turn_start" {
		t.Fatalf("event %q", v.HSO.Event)
	}
	return v.HSO.Ctx
}

func TestInstructionsHookLoadsInOrderAndSkips(t *testing.T) {
	dir := t.TempDir()
	w := func(name, text string) string {
		p := filepath.Join(dir, name)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	global := w("home/.claude/CLAUDE.md", "- Use tabs.\n")
	copyCRLF := w("home/AGENTS.md", "- Use tabs.\r\n\r\n")
	project := w("proj/AGENTS.md", "Run make test.\n")
	big := w("proj/GEMINI.md", strings.Repeat("x", instrMaxFile+1))
	empty := w("proj/.docker-agent-desktop/AGENTS.md", " \n\t\n")
	writeList(t, dir,
		instrFile{ID: "claude", Layer: "Everywhere", Path: global},
		instrFile{ID: "home-agents", Layer: "Everywhere", Path: copyCRLF},
		instrFile{ID: "desktop", Layer: "Docker Agent everywhere", Path: filepath.Join(dir, "missing.md")},
		instrFile{ID: "project-agents", Layer: "This project", Path: project},
		instrFile{ID: "project-gemini", Layer: "This project", Path: big},
		instrFile{ID: "desktop-project", Layer: "Docker Agent in this project", Path: empty},
		instrFile{ID: "relative", Path: "AGENTS.md"},
	)
	ctx := runHook(t)
	if len(ctx) != 2 {
		t.Fatalf("want 2 entries, got %+v", ctx)
	}
	if ctx[0].Path != global || !ctx[0].CompleteGroup || ctx[0].Group != instrGroup || !strings.HasPrefix(ctx[0].Key, instrKeyStart) {
		t.Fatalf("first entry %+v", ctx[0])
	}
	if !strings.HasPrefix(ctx[0].Content, "Instructions from: "+global+" (Everywhere)\n- Use tabs.") {
		t.Fatalf("content %q", ctx[0].Content)
	}
	if ctx[1].Path != project || ctx[1].CompleteGroup || ctx[0].Key == ctx[1].Key {
		t.Fatalf("second entry %+v", ctx[1])
	}
	if !strings.Contains(ctx[1].ChangedContent, "have changed") || !strings.Contains(ctx[1].RemovedContent, "no longer apply") {
		t.Fatalf("changed/removed texts %+v", ctx[1])
	}
	var rec instrRecord
	raw, err := os.ReadFile(filepath.Join(dir, "instructions-loaded.json"))
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(raw, &rec)
	reasons := map[string]string{}
	for _, s := range rec.Skipped {
		reasons[s.ID] = s.Reason
	}
	if len(rec.Loaded) != 2 || reasons["home-agents"] != "same text as "+global || reasons["desktop"] != "missing" ||
		reasons["project-gemini"] != "larger than 128 KiB" || reasons["desktop-project"] != "empty" {
		t.Fatalf("record %+v", rec)
	}
	if _, listed := reasons["relative"]; listed {
		t.Fatal("a relative path must be dropped from the list, not read")
	}
}

func TestInstructionsHookWithoutListLoadsNothing(t *testing.T) {
	t.Setenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS", "")
	ctx := runHook(t)
	if len(ctx) != 1 || !ctx[0].CompleteGroup || !ctx[0].SetMarker || ctx[0].Content != "" {
		t.Fatalf("want one empty complete marker, got %+v", ctx)
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS", filepath.Join(t.TempDir(), "nope.json"))
	if ctx := runHook(t); len(ctx) != 1 || ctx[0].Content != "" {
		t.Fatalf("missing list: %+v", ctx)
	}
}

func TestStageInstruction(t *testing.T) {
	b := testBuilder(t, "ok")
	dir := t.TempDir()
	loaded := filepath.Join(dir, "AGENTS.md")
	_ = os.WriteFile(loaded, []byte("# Rules\r\n\r\n- Answer in English.\r\n- Never push on Fridays.\r\n"), 0o644)
	writeList(t, dir, instrFile{ID: "project-agents", Path: loaded})

	out, err := call(t, b, "stage_instruction", map[string]string{"layer": "desktop-project", "text": "Write tests first.", "reason": "user asked"})
	if err != nil || !strings.Contains(out, "Staged for Docker Agent in this project") || !strings.Contains(out, "Nothing is written before Apply") {
		t.Fatalf("stage: %q %v", out, err)
	}
	m := readManifest(t, b)
	if len(m.Changes) != 1 || m.Changes[0].Kind != "instruction" || m.Changes[0].Layer != "desktop-project" || !strings.HasPrefix(m.Changes[0].Name, "rule-") || m.Changes[0].Summary != "user asked" {
		t.Fatalf("manifest %+v", m)
	}
	text, _ := os.ReadFile(filepath.Join(b.filesDir(), m.Changes[0].File))
	if string(text) != "Write tests first.\n" {
		t.Fatalf("staged text %q", text)
	}
	if _, err := os.Stat(filepath.Join(b.cfg.Folder, ".docker-agent-desktop", "AGENTS.md")); !os.IsNotExist(err) {
		t.Fatal("stage_instruction must not write the instruction file")
	}

	// A second rule is added next to the first, not instead of it.
	if _, err := call(t, b, "stage_instruction", map[string]string{"layer": "everywhere", "text": "Be brief.", "reason": "r"}); err != nil {
		t.Fatal(err)
	}
	if n := len(readManifest(t, b).Changes); n != 2 {
		t.Fatalf("want 2 staged rules, got %d", n)
	}

	// A rule already in a loaded file (list markers, case of white space and CRLF ignored) is not staged.
	out, err = call(t, b, "stage_instruction", map[string]string{"layer": "desktop", "text": "* Never push   on Fridays.", "reason": "r"})
	if err != nil || !strings.Contains(out, "Already in "+loaded) {
		t.Fatalf("existing: %q %v", out, err)
	}
	if n := len(readManifest(t, b).Changes); n != 2 {
		t.Fatalf("an existing rule was staged: %d", n)
	}
}

func TestStageInstructionRefusals(t *testing.T) {
	b := testBuilder(t, "ok")
	t.Setenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS", "")
	for _, c := range []struct {
		args map[string]string
		want string
	}{
		{map[string]string{"layer": "system", "text": "x", "reason": "r"}, `layer must be desktop-project, project, desktop or everywhere, not "system"`},
		{map[string]string{"layer": "desktop", "text": "  \n ", "reason": "r"}, "text must not be empty"},
		{map[string]string{"layer": "desktop", "text": "a\x00b", "reason": "r"}, "NUL"},
		{map[string]string{"layer": "desktop", "text": strings.Repeat("a", instrMaxRule+1), "reason": "r"}, "longer than 4000"},
	} {
		if _, err := call(t, b, "stage_instruction", c.args); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%v: want %q, got %v", c.args["layer"], c.want, err)
		}
	}
	if n := len(readManifest(t, b).Changes); n != 0 {
		t.Fatalf("a refused rule was staged: %d", n)
	}
}

func TestInstructionToolsServerListsOnlyStageInstruction(t *testing.T) {
	b := testBuilder(t, "ok")
	s := &mcpServer{name: "docker-agent-desktop-instructions", tools: func() []mcpTool { return []mcpTool{stageInstructionTool(b)} }}
	res := mcpExchange(t, s, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
	tools := res["1"]["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 1 || tools[0].(map[string]any)["name"] != "stage_instruction" {
		t.Fatalf("tools %+v", tools)
	}
}
