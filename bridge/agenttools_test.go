package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// mcpExchange sends lines to a server and returns the responses by id.
func mcpExchange(t *testing.T, s *mcpServer, lines ...string) map[string]map[string]any {
	t.Helper()
	var out bytes.Buffer
	s.w = &out
	s.serve(strings.NewReader(strings.Join(lines, "\n") + "\n"))
	res := map[string]map[string]any{}
	for _, l := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("bad line %q", l)
		}
		id, _ := json.Marshal(m["id"])
		res[string(id)] = m
	}
	return res
}

func TestMCPServerProtocol(t *testing.T) {
	s := &mcpServer{name: "t", tools: func() []mcpTool {
		return []mcpTool{{Name: "hi", Description: "d", Schema: schema(nil), ReadOnly: true, Call: func(raw json.RawMessage) (string, error) {
			return "hello " + string(raw), nil
		}}}
	}}
	r := mcpExchange(t, s,
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"hi","arguments":{"a":1}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope"}}`,
		`{"jsonrpc":"2.0","id":5,"method":"ping"}`,
		`{"jsonrpc":"2.0","id":"x","method":"resources/list"}`,
	)
	if len(r) != 6 {
		t.Fatalf("want 6 responses, got %v", r)
	}
	if v := r["1"]["result"].(map[string]any)["protocolVersion"]; v != "2025-03-26" {
		t.Fatalf("protocol %v", v)
	}
	tools := r["2"]["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 1 || tools[0].(map[string]any)["annotations"] == nil {
		t.Fatalf("tools %v", tools)
	}
	content := r["3"]["result"].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
	if content != `hello {"a":1}` {
		t.Fatalf("call %v", content)
	}
	if r["4"]["error"] == nil || r[`"x"`]["error"] == nil || r["5"]["result"] == nil {
		t.Fatalf("errors %v", r)
	}
}

// testBuilder returns a builder over temporary folders whose engine is the fake docker-agent.
func testBuilder(t *testing.T, mode string) *builder {
	t.Helper()
	req := fakeEngine(t, mode)
	root := t.TempDir()
	home := filepath.Join(root, "home")
	folder := filepath.Join(root, "my folder")
	agents := filepath.Join(root, "agents-1")
	for _, d := range []string{home, folder, filepath.Join(agents, "_desktop")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(agents, "assistant.yaml"), []byte("agents:\n  root:\n    description: \"Helps\"\n    toolsets:\n      - type: mcp\n        command: docker-agent-desktop-mcp\n        args: [agent-tools]\n"), 0o644)
	_ = os.WriteFile(filepath.Join(agents, "mine.yaml"), []byte("agents:\n  root:\n    description: Mine\n"), 0o644)
	_ = os.WriteFile(filepath.Join(agents, "_desktop", "assistant.md"), []byte("role"), 0o644)
	cfg := builderConfig{
		Home: home, Folder: folder, AgentsDir: agents, PendingDir: filepath.Join(root, "builder-1"),
		UserHome: filepath.Join(root, "user"), ProjectAgents: "deny",
		Layers: map[string]builderLayer{"assistant": {Source: "built-in"}, "mine": {Source: "global"}},
		Engine: req,
	}
	return &builder{cfg: cfg, seen: map[string]bool{}}
}

func call(t *testing.T, b *builder, name string, args any) (string, error) {
	t.Helper()
	raw, _ := json.Marshal(args)
	for _, tool := range b.tools() {
		if tool.Name == name {
			return tool.Call(raw)
		}
	}
	t.Fatalf("no tool %s", name)
	return "", nil
}

func TestBuilderListAndRead(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	out, err := call(t, b, "list_agents", map[string]any{})
	if err != nil || !strings.Contains(out, "- assistant (built-in): Helps") || !strings.Contains(out, "- mine (global): Mine") || !strings.Contains(out, "not allowed") {
		t.Fatalf("%v %s", err, out)
	}
	if out, err := call(t, b, "read_agent", map[string]any{"name": "mine"}); err != nil || !strings.Contains(out, "Mine") {
		t.Fatalf("%v %s", err, out)
	}
	if _, err := call(t, b, "read_agent", map[string]any{"name": "../x"}); err == nil {
		t.Fatal("a path was read")
	}
}

func readManifest(t *testing.T, b *builder) pendingManifest {
	t.Helper()
	m, err := b.readManifest()
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestBuilderStageAgent(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	yaml := "agents:\n  root:\n    instruction: x\n"
	out, err := call(t, b, "stage_agent", map[string]any{"name": "helper", "layer": "global", "yaml": yaml, "summary": "new"})
	if err != nil || !strings.Contains(out, "staged helper") {
		t.Fatalf("%v %s", err, out)
	}
	m := readManifest(t, b)
	if len(m.Changes) != 1 || m.Changes[0].Kind != "agent" || m.Changes[0].Layer != "global" || m.Changes[0].File == "" {
		t.Fatalf("%+v", m)
	}
	text, _ := os.ReadFile(filepath.Join(b.cfg.PendingDir, "files", m.Changes[0].File))
	if string(text) != yaml {
		t.Fatalf("file %q", text)
	}
	// The check copy sits next to the _desktop files.
	if _, err := os.Stat(filepath.Join(b.cfg.PendingDir, "check", "_desktop", "assistant.md")); err != nil {
		t.Fatal(err)
	}
	// Staging again replaces the change.
	if _, err := call(t, b, "stage_agent", map[string]any{"name": "helper", "layer": "global", "yaml": yaml + "#2\n", "summary": "again"}); err != nil {
		t.Fatal(err)
	}
	if m := readManifest(t, b); len(m.Changes) != 1 || m.Changes[0].Summary != "again" {
		t.Fatalf("%+v", m)
	}
	// Project layer is refused while the folder's own agents are not allowed.
	if _, err := call(t, b, "stage_agent", map[string]any{"name": "p", "layer": "project", "yaml": yaml, "summary": ""}); err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Fatalf("project allowed: %v", err)
	}
	for _, bad := range []string{"../x", "a/b", "", "-x"} {
		if _, err := call(t, b, "stage_agent", map[string]any{"name": bad, "layer": "global", "yaml": yaml}); err == nil {
			t.Fatalf("name %q accepted", bad)
		}
	}
	if _, err := call(t, b, "delete_agent", map[string]any{"name": "assistant"}); err == nil {
		t.Fatal("a built-in agent could be deleted")
	}
	if _, err := call(t, b, "delete_agent", map[string]any{"name": "mine"}); err != nil {
		t.Fatal(err)
	}
	out, _ = call(t, b, "list_staged", map[string]any{})
	if !strings.Contains(out, "write agent helper (global): again") || !strings.Contains(out, "delete agent mine (global)") {
		t.Fatal(out)
	}
	if _, err := call(t, b, "unstage", map[string]any{"kind": "agent", "name": "helper"}); err != nil {
		t.Fatal(err)
	}
	if m := readManifest(t, b); len(m.Changes) != 1 || m.Changes[0].Name != "mine" {
		t.Fatalf("%+v", m)
	}
}

func TestBuilderStageAgentRejected(t *testing.T) {
	b := testBuilder(t, "fail")
	_, err := call(t, b, "stage_agent", map[string]any{"name": "helper", "layer": "global", "yaml": "x: 1\n", "summary": ""})
	if err == nil || !strings.Contains(err.Error(), "rejected") || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("%v", err)
	}
	if m := readManifest(t, b); len(m.Changes) != 0 {
		t.Fatalf("staged: %+v", m)
	}
}

func TestBuilderSecretsAndSkills(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	out, err := call(t, b, "need_secret", map[string]any{"name": "ANTHROPIC_API_KEY", "purpose": "x"})
	if err != nil || !strings.Contains(out, "already saved") || strings.Contains(out, "sk-test") {
		t.Fatalf("%v %s", err, out)
	}
	if _, err := call(t, b, "need_secret", map[string]any{"name": "GITHUB_TOKEN", "purpose": "GitHub MCP"}); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, b, "need_secret", map[string]any{"name": "bad name", "purpose": "x"}); err == nil {
		t.Fatal("bad secret name accepted")
	}
	if m := readManifest(t, b); len(m.Secrets) != 1 || m.Secrets[0].Name != "GITHUB_TOKEN" {
		t.Fatalf("%+v", m)
	}
	skill := "---\nname: notes\ndescription: Writes notes\n---\nBody\n"
	if _, err := call(t, b, "stage_skill", map[string]any{"name": "notes", "location": "folder", "text": skill, "summary": "s"}); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, b, "stage_skill", map[string]any{"name": "notes", "location": "folder", "text": "no frontmatter"}); err == nil {
		t.Fatal("a skill without frontmatter was staged")
	}
	if _, err := call(t, b, "stage_skill", map[string]any{"name": "notes", "location": "elsewhere", "text": skill}); err == nil {
		t.Fatal("unknown location accepted")
	}
	// read_skill only reads what list_skills reported.
	p := filepath.Join(b.cfg.Folder, ".agents", "skills", "x", "SKILL.md")
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	_ = os.WriteFile(p, []byte(skill), 0o644)
	if _, err := call(t, b, "read_skill", map[string]any{"path": p}); err == nil {
		t.Fatal("an unlisted skill was read")
	}
	b.seen[filepath.Clean(p)] = true
	if out, err := call(t, b, "read_skill", map[string]any{"path": p}); err != nil || !strings.Contains(out, "Body") {
		t.Fatalf("%v %s", err, out)
	}
}

func TestBuilderListSkillsRemembersPaths(t *testing.T) {
	b := testBuilder(t, `stdout:[{"agent":"root","skills":[{"name":"a","path":"/x/a/SKILL.md"}]}]`)
	if _, err := call(t, b, "list_skills", map[string]any{"agent": "mine"}); err != nil {
		t.Fatal(err)
	}
	if !b.seen[filepath.Clean("/x/a/SKILL.md")] {
		t.Fatal("path not remembered")
	}
}

func TestBuilderChats(t *testing.T) {
	b := testBuilder(t, "exit:0:")
	if _, err := call(t, b, "list_chats", map[string]any{}); err == nil {
		t.Fatal("no db: want an error")
	}
	b.cfg.SessionDB = filepath.Join(t.TempDir(), "sessions.db")
	db, err := sql.Open("sqlite", b.cfg.SessionDB)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT, title TEXT DEFAULT '', parent_id TEXT)`,
		`CREATE TABLE session_items (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, position INTEGER, item_type TEXT, agent_name TEXT, message_json TEXT)`,
		`INSERT INTO sessions VALUES ('s1','2026-12-04T10:00:00Z','Scrape prices',NULL)`,
		`INSERT INTO sessions VALUES ('s2','2026-12-04T11:00:00Z','child','s1')`,
		`INSERT INTO session_items (session_id,position,item_type,agent_name,message_json) VALUES ('s1',0,'message','','{"role":"user","content":"get the prices"}')`,
		`INSERT INTO session_items (session_id,position,item_type,agent_name,message_json) VALUES ('s1',1,'message','root','{"role":"assistant","content":"","tool_calls":[{"function":{"name":"shell","arguments":"{\"cmd\":\"curl x\"}"}}]}')`,
		`INSERT INTO session_items (session_id,position,item_type,agent_name,message_json) VALUES ('s1',2,'message','','{"role":"tool","content":"42 EUR"}')`,
		`INSERT INTO session_items (session_id,position,item_type,agent_name,message_json) VALUES ('s1',3,'message','root','{"role":"assistant","content":"It costs 42 EUR."}')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	out, err := call(t, b, "list_chats", map[string]any{})
	if err != nil || !strings.Contains(out, "s1  Scrape prices") || strings.Contains(out, "child") {
		t.Fatalf("%v %s", err, out)
	}
	out, err = call(t, b, "read_chat", map[string]any{"id": "s1"})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"[user]\nget the prices", `[root called shell {"cmd":"curl x"}]`, "[tool result] 42 EUR", "[root]\nIt costs 42 EUR."} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in\n%s", want, out)
		}
	}
	if _, err := call(t, b, "read_chat", map[string]any{"id": "nope"}); err == nil {
		t.Fatal("unknown chat read")
	}
}

func TestPrependPath(t *testing.T) {
	env := prependPath([]string{"A=1", "PATH=/usr/bin"}, "/app/mcp")
	if env[1] != "PATH=/app/mcp"+string(os.PathListSeparator)+"/usr/bin" {
		t.Fatal(env)
	}
	if env := prependPath([]string{"A=1"}, "/d"); env[1] != "PATH=/d" {
		t.Fatal(env)
	}
	got := runtimeEnv([]string{"PATH=/bin"}, map[string]string{"DOCKER_AGENT_DESKTOP_MCP_DIR": "/app/mcp"})
	found := false
	for _, kv := range got {
		if strings.HasPrefix(kv, "PATH=/app/mcp") {
			found = true
		}
	}
	if !found && runtime.GOOS != "windows" {
		t.Fatal(got)
	}
}

func TestExtractMembersOneFile(t *testing.T) {
	dir := t.TempDir()
	// tar.gz with the binary in a sub-folder.
	var tb bytes.Buffer
	gz := gzip.NewWriter(&tb)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "prog-x/", Typeflag: tar.TypeDir, Mode: 0o755})
	_ = tw.WriteHeader(&tar.Header{Name: "prog-x/prog", Typeflag: tar.TypeReg, Mode: 0o755, Size: 4})
	_, _ = tw.Write([]byte("BIN1"))
	tw.Close()
	gz.Close()
	tgz := filepath.Join(dir, "prog.tar.gz")
	_ = os.WriteFile(tgz, tb.Bytes(), 0o644)
	if err := extractMembers(tgz, []string{"prog"}, 0o755); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "prog")); string(b) != "BIN1" {
		t.Fatalf("%q", b)
	}
	if _, err := os.Stat(tgz); err == nil {
		t.Fatal("archive kept")
	}
	// zip with the binary at the top.
	var zb bytes.Buffer
	zw := zip.NewWriter(&zb)
	w, _ := zw.Create("prog.exe")
	_, _ = w.Write([]byte("BIN2"))
	zw.Close()
	zp := filepath.Join(dir, "prog.zip")
	_ = os.WriteFile(zp, zb.Bytes(), 0o644)
	if err := extractMembers(zp, []string{"prog.exe"}, 0); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "prog.exe")); string(b) != "BIN2" {
		t.Fatalf("%q", b)
	}
	_ = os.WriteFile(zp, zb.Bytes(), 0o644)
	for _, bad := range []string{"../prog", "a/prog", "missing"} {
		if err := extractMembers(zp, []string{bad}, 0); err == nil {
			t.Fatalf("%q extracted", bad)
		}
	}
}

func TestCopySelf(t *testing.T) {
	dest := filepath.Join(t.TempDir(), "mcp-x", "docker-agent-desktop-mcp")
	code, ev, _ := lastEvent(func(e *emitter) int { return runCopySelf([]string{"--out", dest}, e) })
	if code != 0 || ev["event"] != "done" {
		t.Fatalf("%d %v", code, ev)
	}
	self, _ := os.Executable()
	a, _ := os.Stat(self)
	b, err := os.Stat(dest)
	if err != nil || a.Size() != b.Size() || (runtime.GOOS != "windows" && b.Mode().Perm()&0o100 == 0) {
		t.Fatalf("%v %v", err, b)
	}
	if code, _, _ := lastEvent(func(e *emitter) int { return runCopySelf([]string{"--out", "rel"}, e) }); code == 0 {
		t.Fatal("relative path accepted")
	}
}

func TestMCPDirList(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("PATH case handling covered by TestPrependPath")
	}
	got := runtimeEnv([]string{"PATH=/bin"}, map[string]string{"DOCKER_AGENT_DESKTOP_MCP_DIR": "/a" + string(os.PathListSeparator) + "/b" + string(os.PathListSeparator) + "rel"})
	for _, kv := range got {
		if strings.HasPrefix(kv, "PATH=") && kv != "PATH=/a:/b:/bin" {
			t.Fatal(kv)
		}
	}
}

// agent-desktop's Linux archive holds the program and its clipboard helper: both are taken out.
func TestExtractMembersTakesSeveralFiles(t *testing.T) {
	dir := t.TempDir()
	var tb bytes.Buffer
	gz := gzip.NewWriter(&tb)
	tw := tar.NewWriter(gz)
	for _, f := range []string{"agent-desktop", "agent-desktop-linux-clipboard-owner", "README"} {
		_ = tw.WriteHeader(&tar.Header{Name: f, Typeflag: tar.TypeReg, Mode: 0o755, Size: int64(len(f))})
		_, _ = tw.Write([]byte(f))
	}
	tw.Close()
	gz.Close()
	tgz := filepath.Join(dir, "ad.tar.gz")
	_ = os.WriteFile(tgz, tb.Bytes(), 0o644)
	if err := extractMembers(tgz, []string{"agent-desktop", "agent-desktop-linux-clipboard-owner"}, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"agent-desktop", "agent-desktop-linux-clipboard-owner"} {
		if b, _ := os.ReadFile(filepath.Join(dir, f)); string(b) != f {
			t.Fatalf("%s: %q", f, b)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "README")); err == nil {
		t.Fatal("an unlisted file was extracted")
	}
	if _, err := os.Stat(tgz); err == nil {
		t.Fatal("archive kept")
	}
}
