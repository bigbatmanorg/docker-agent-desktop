package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func titleLine(t *testing.T, req engineRequest, file, model, text string) string {
	t.Helper()
	b, _ := json.Marshal(map[string]any{
		"runtime": req.Runtime, "configDir": req.ConfigDir, "dataDir": req.DataDir, "cacheDir": req.CacheDir,
		"envFile": req.EnvFile, "env": req.Env, "file": file, "model": model, "text": text,
	})
	return string(b) + "\n"
}

func runTitleLine(line string) (int, map[string]any) {
	var out strings.Builder
	code := runTitle(strings.NewReader(line), newEmitter(&out))
	var ev map[string]any
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	_ = json.Unmarshal([]byte(lines[len(lines)-1]), &ev)
	return code, ev
}

func TestTitleArgsAndResult(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	file := filepath.Join(req.ConfigDir, "agent.yaml")
	code, ev := runTitleLine(titleLine(t, req, file, "endpoint/other", "--help me fix the bug"))
	if code != 0 || ev["output"] != "title from fake" {
		t.Fatalf("code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	want := "debug\ntitle\n--model\nendpoint/other\n--config-dir\n" + req.ConfigDir + "\n--data-dir\n" + req.DataDir + "\n--cache-dir\n" + req.CacheDir +
		"\n--env-from-file\n" + req.EnvFile + "\n--\n" + file + "\n--help me fix the bug\nENV DOCKER_AGENT_DEFAULT_MODEL=endpoint/m\n"
	if !strings.HasPrefix(string(rec), want) {
		t.Fatalf("args:\n%s\nwant:\n%s", rec, want)
	}
}

func TestTitleFailureIsRedacted(t *testing.T) {
	req := fakeEngine(t, "fail")
	code, ev := runTitleLine(titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "", "hello"))
	msg, _ := ev["message"].(string)
	if code != 1 || !strings.Contains(msg, "boom [redacted]") || strings.Contains(msg, "sk-test") || strings.Contains(msg, "\x1b") {
		t.Fatalf("code %d %q", code, msg)
	}
}

func TestTitleNoKeyInOutput(t *testing.T) {
	req := fakeEngine(t, "leak")
	code, ev := runTitleLine(titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "", "hello"))
	b, _ := json.Marshal(ev)
	if code != 0 || ev["output"] != "Leaky title" || strings.Contains(string(b), "sk-test") {
		t.Fatalf("code %d %s", code, b)
	}
	if got := redact("x quoted-secret-abcdef y abc", envSecrets(req.EnvFile)); got != "x [redacted] y abc" {
		t.Fatalf("redact: %q", got)
	}
}

func TestTitleTimeLimit(t *testing.T) {
	req := fakeEngine(t, "sleep")
	old := titleLimit
	titleLimit = time.Second
	defer func() { titleLimit = old }()
	start := time.Now()
	code, ev := runTitleLine(titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "", "hello"))
	if code != 1 || !strings.Contains(ev["message"].(string), "within 1 s") || time.Since(start) > 10*time.Second {
		t.Fatalf("code %d %v after %s", code, ev, time.Since(start))
	}
}

func TestTitleBadInput(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	for name, line := range map[string]string{
		"relative file": titleLine(t, req, "a.yaml", "", "x"),
		"empty text":    titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "", "  "),
		"flag as model": titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "--evil", "x"),
		"not json":      "nope\n",
	} {
		if code, ev := runTitleLine(line); code != 1 || ev["event"] != "error" {
			t.Errorf("%s: code %d %v", name, code, ev)
		}
	}
	// Long text is cut to maxTitleInput bytes on a character boundary.
	code, _ := runTitleLine(titleLine(t, req, filepath.Join(req.ConfigDir, "a.yaml"), "", strings.Repeat("ž", 5000)))
	if code != 0 {
		t.Fatal("long text")
	}
}
