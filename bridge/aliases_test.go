package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func runAliasesLine(line string) (int, map[string]any) {
	var buf bytes.Buffer
	code := runAliases(strings.NewReader(line+"\n"), newEmitter(&buf))
	var ev map[string]any
	_ = json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &ev)
	return code, ev
}

// The output of v1.168.1 `alias list --json` with a file alias and a registry alias.
const aliasFixture = `[
  {"path": "myorg/notion-expert", "name": "code"},
  {"path": "/home/u/agents/team.yaml", "name": "default", "yolo": true}
]`

func TestParseAliasList(t *testing.T) {
	list, err := parseAliasList(aliasFixture)
	if err != nil || len(list) != 2 {
		t.Fatalf("%v %+v", err, list)
	}
	if list[0].Local || list[0].Name != "code" {
		t.Fatalf("registry alias: %+v", list[0])
	}
	if filepath.Separator == '/' && (!list[1].Local || list[1].Path != "/home/u/agents/team.yaml") {
		t.Fatalf("file alias: %+v", list[1])
	}
	if l, err := parseAliasList("[]\n"); err != nil || len(l) != 0 {
		t.Fatalf("empty: %v %v", err, l)
	}
	if _, err := parseAliasList("Error: something"); err == nil {
		t.Fatal("non-JSON accepted")
	}
}

func TestAliasesRunsAliasListReadOnly(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	t.Setenv("DOCKER_AGENT_DESKTOP_FAKE_ENGINE", "stdout:"+strings.ReplaceAll(aliasFixture, "\n", `\n`))
	line, _ := json.Marshal(map[string]string{"runtime": req.Runtime, "configDir": req.ConfigDir})
	code, ev := runAliasesLine(string(line))
	if code != 0 || ev["event"] != "done" {
		t.Fatalf("code %d %v", code, ev)
	}
	if got := ev["aliases"].([]any); len(got) != 2 {
		t.Fatalf("aliases %v", got)
	}
	// The arguments: alias list --json with the given configuration folder, nothing that writes.
	t.Setenv("DOCKER_AGENT_DESKTOP_FAKE_ENGINE", "echo-args")
	_, _ = runAliasesLine(string(line))
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if !strings.HasPrefix(string(rec), "alias\nlist\n--json\n--config-dir\n"+req.ConfigDir+"\n") {
		t.Fatalf("args:\n%s", rec)
	}
}

func TestAliasesRefusesRelativePathsAndReportsFailures(t *testing.T) {
	req := fakeEngine(t, "fail")
	if code, ev := runAliasesLine(`{"runtime":"docker-agent"}`); code == 0 || ev["event"] != "error" {
		t.Fatalf("relative runtime accepted: %v", ev)
	}
	line, _ := json.Marshal(map[string]string{"runtime": req.Runtime})
	code, ev := runAliasesLine(string(line))
	if code == 0 || ev["event"] != "error" || !strings.Contains(ev["message"].(string), "boom") {
		t.Fatalf("failure: %d %v", code, ev)
	}
}
