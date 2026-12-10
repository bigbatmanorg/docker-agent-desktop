package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func engineLine(req engineRequest, extra map[string]any) string {
	m := map[string]any{"runtime": req.Runtime, "configDir": req.ConfigDir, "dataDir": req.DataDir, "cacheDir": req.CacheDir, "envFile": req.EnvFile, "env": req.Env}
	for k, v := range extra {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	return string(b) + "\n"
}

func lastEvent(run func(*emitter) int) (int, map[string]any, string) {
	var out strings.Builder
	code := run(newEmitter(&out))
	var ev map[string]any
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	_ = json.Unmarshal([]byte(lines[len(lines)-1]), &ev)
	return code, ev, out.String()
}

func TestToolsetsArgsAndOutput(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	file := filepath.Join(req.ConfigDir, "my agent.yaml")
	code, ev, _ := lastEvent(func(e *emitter) int {
		return runToolsets(strings.NewReader(engineLine(req, map[string]any{"file": file})), e)
	})
	if code != 0 || ev["event"] != "done" || !strings.Contains(ev["output"].(string), "title from fake") {
		t.Fatalf("code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	want := "debug\ntoolsets\n--json\n--config-dir\n" + req.ConfigDir + "\n--data-dir\n" + req.DataDir + "\n--cache-dir\n" + req.CacheDir +
		"\n--env-from-file\n" + req.EnvFile + "\n--\n" + file + "\n"
	if !strings.HasPrefix(string(rec), want) {
		t.Fatalf("args:\n%s\nwant:\n%s", rec, want)
	}
}

// 1.2 M2: `toolsets --format json` with the global folder flags only (no --env-from-file).
func TestToolsetTypesArgsFailureAndTimeLimit(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	code, ev, _ := lastEvent(func(e *emitter) int { return runToolsetTypes(strings.NewReader(engineLine(req, nil)), e) })
	if code != 0 || ev["event"] != "done" || !strings.Contains(ev["output"].(string), "title from fake") {
		t.Fatalf("code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	want := "toolsets\n--format\njson\n--config-dir\n" + req.ConfigDir + "\n--data-dir\n" + req.DataDir + "\n--cache-dir\n" + req.CacheDir + "\nENV "
	if !strings.HasPrefix(string(rec), want) {
		t.Fatalf("args:\n%s\nwant:\n%s", rec, want)
	}
	failing := fakeEngine(t, "fail")
	code, ev, all := lastEvent(func(e *emitter) int { return runToolsetTypes(strings.NewReader(engineLine(failing, nil)), e) })
	if code != 1 || ev["event"] != "error" || !strings.Contains(ev["message"].(string), "boom") || strings.Contains(all, "sk-test-secret-123456") {
		t.Fatalf("code %d %v", code, all)
	}
	old := toolsetTypesLimit
	toolsetTypesLimit = 500 * time.Millisecond
	defer func() { toolsetTypesLimit = old }()
	code, ev, _ = lastEvent(func(e *emitter) int {
		return runToolsetTypes(strings.NewReader(engineLine(fakeEngine(t, "sleep"), nil)), e)
	})
	if code != 1 || !strings.Contains(ev["message"].(string), "did not finish") {
		t.Fatalf("code %d %v", code, ev)
	}
}

func TestSkillsArgs(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	file := filepath.Join(req.ConfigDir, "a.yaml")
	code, ev, _ := lastEvent(func(e *emitter) int {
		return runSkills(strings.NewReader(engineLine(req, map[string]any{"file": file})), e)
	})
	if code != 0 || ev["event"] != "done" {
		t.Fatalf("code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if !strings.HasPrefix(string(rec), "debug\nskills\n--json\n") || !strings.Contains(string(rec), "\n--\n"+file+"\n") {
		t.Fatalf("args:\n%s", rec)
	}
	if code, _, _ := lastEvent(func(e *emitter) int {
		return runSkills(strings.NewReader(engineLine(req, map[string]any{"file": "rel.yaml"})), e)
	}); code != 1 {
		t.Fatal("relative file accepted")
	}
}

func TestToolsetsFailureAndSecrets(t *testing.T) {
	req := fakeEngine(t, "fail")
	code, ev, all := lastEvent(func(e *emitter) int {
		return runToolsets(strings.NewReader(engineLine(req, map[string]any{"file": filepath.Join(req.ConfigDir, "a.yaml")})), e)
	})
	if code != 1 || ev["event"] != "error" || !strings.Contains(ev["message"].(string), "boom") || strings.Contains(all, "sk-test-secret-123456") {
		t.Fatalf("code %d %s", code, all)
	}
	req = fakeEngine(t, "leak")
	_, ev, all = lastEvent(func(e *emitter) int {
		return runToolsets(strings.NewReader(engineLine(req, map[string]any{"file": filepath.Join(req.ConfigDir, "a.yaml")})), e)
	})
	if ev["event"] != "done" || strings.Contains(all, "sk-test-secret-123456") || !strings.Contains(all, "[redacted]") {
		t.Fatalf("leak: %s", all)
	}
	for _, f := range []string{"", "relative.yaml"} {
		if code, _, all := lastEvent(func(e *emitter) int {
			return runToolsets(strings.NewReader(engineLine(req, map[string]any{"file": f})), e)
		}); code != 1 {
			t.Errorf("file %q: %d %s", f, code, all)
		}
	}
}

func TestToolsetsTimeLimit(t *testing.T) {
	old := toolsetsLimit
	toolsetsLimit = 500 * time.Millisecond
	defer func() { toolsetsLimit = old }()
	req := fakeEngine(t, "sleep")
	start := time.Now()
	code, ev, _ := lastEvent(func(e *emitter) int {
		return runToolsets(strings.NewReader(engineLine(req, map[string]any{"file": filepath.Join(req.ConfigDir, "a.yaml")})), e)
	})
	if code != 1 || !strings.Contains(ev["message"].(string), "did not finish") || ev["reason"] != "timeout" || time.Since(start) > 10*time.Second {
		t.Fatalf("code %d %v after %v", code, ev, time.Since(start))
	}
}

// docker-agent prints a shortened access token in `oauth list --json`; Docker Agent never passes it on.
func TestOAuthListDropsTokens(t *testing.T) {
	list := `[{"resource_url":"https://mcp.example.com/mcp","token_type":"Bearer","scope":"read","expires_at":"2030-01-02T03:04:05Z","expired":false,"access_token":"eyJhbGciOi...Zm9vYmFyYmF6","has_refresh_token":true}]`
	req := fakeEngine(t, "stdout:"+list)
	code, ev, all := lastEvent(func(e *emitter) int {
		return runOAuth(strings.NewReader(engineLine(req, map[string]any{"action": "list"})), e)
	})
	if code != 0 || ev["event"] != "done" || strings.Contains(all, "eyJhbGci") || strings.Contains(all, "access_token") {
		t.Fatalf("code %d %s", code, all)
	}
	tok := ev["tokens"].([]any)[0].(map[string]any)
	if tok["resource_url"] != "https://mcp.example.com/mcp" || tok["expires_at"] != "2030-01-02T03:04:05Z" || tok["has_refresh_token"] != true {
		t.Fatalf("tokens %v", ev["tokens"])
	}
	req = fakeEngine(t, "stdout:[]\n")
	if _, ev, _ := lastEvent(func(e *emitter) int {
		return runOAuth(strings.NewReader(engineLine(req, map[string]any{"action": "list"})), e)
	}); len(ev["tokens"].([]any)) != 0 {
		t.Fatalf("empty: %v", ev)
	}
}

func TestOAuthRemoveAndLoginArgs(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	code, _, all := lastEvent(func(e *emitter) int {
		return runOAuth(strings.NewReader(engineLine(req, map[string]any{"action": "remove", "url": "https://mcp.example.com/mcp"})), e)
	})
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if code != 0 || !strings.HasPrefix(string(rec), "debug\noauth\nremove\n--config-dir\n") || !strings.Contains(string(rec), "\n--\nhttps://mcp.example.com/mcp\n") {
		t.Fatalf("remove: %d %s\n%s", code, all, rec)
	}
	file := filepath.Join(req.ConfigDir, "a.yaml")
	code, _, all = lastEvent(func(e *emitter) int {
		return runOAuth(strings.NewReader(engineLine(req, map[string]any{"action": "login", "file": file, "server": "--help"})), e)
	})
	rec, _ = os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if code != 0 || !strings.Contains(string(rec), "\n--\n"+file+"\n--help\n") {
		t.Fatalf("login: %d %s\n%s", code, all, rec)
	}
	for _, bad := range []map[string]any{
		{"action": "remove", "url": "file:///etc/passwd"},
		{"action": "remove", "url": "--all"},
		{"action": "remove", "url": ""},
		{"action": "login", "file": "rel.yaml", "server": "x"},
		{"action": "login", "file": file, "server": ""},
		{"action": "logout"},
	} {
		if code, _, all := lastEvent(func(e *emitter) int { return runOAuth(strings.NewReader(engineLine(req, bad)), e) }); code != 1 {
			t.Errorf("%v: %d %s", bad, code, all)
		}
	}
}
