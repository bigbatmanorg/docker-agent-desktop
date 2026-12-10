package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func doctorLine(req engineRequest, file string) string {
	b, _ := json.Marshal(map[string]any{
		"runtime": req.Runtime, "configDir": req.ConfigDir, "dataDir": req.DataDir, "cacheDir": req.CacheDir,
		"envFile": req.EnvFile, "env": req.Env, "file": file,
	})
	return string(b) + "\n"
}

func runDoctorLine(line string) (int, map[string]any) {
	var out strings.Builder
	code := runDoctor(strings.NewReader(line), newEmitter(&out))
	var ev map[string]any
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	_ = json.Unmarshal([]byte(lines[len(lines)-1]), &ev)
	return code, ev
}

func TestDoctorArgsAndOutput(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	file := filepath.Join(req.ConfigDir, "agent.yaml")
	code, ev := runDoctorLine(doctorLine(req, file))
	if code != 0 || ev["event"] != "done" || ev["code"] != float64(0) || !strings.Contains(ev["output"].(string), "title from fake") {
		t.Fatalf("code %d %v", code, ev)
	}
	rec, _ := os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	want := "doctor\n--config-dir\n" + req.ConfigDir + "\n--data-dir\n" + req.DataDir + "\n--cache-dir\n" + req.CacheDir +
		"\n--env-from-file\n" + req.EnvFile + "\n--\n" + file + "\nENV DOCKER_AGENT_DEFAULT_MODEL=endpoint/m\n"
	if !strings.HasPrefix(string(rec), want) {
		t.Fatalf("args:\n%s\nwant:\n%s", rec, want)
	}
	// Without a file: no "--".
	_, _ = runDoctorLine(doctorLine(req, ""))
	rec, _ = os.ReadFile(filepath.Join(req.ConfigDir, "args.txt"))
	if strings.Contains(string(rec), "\n--\n") {
		t.Fatalf("args without file:\n%s", rec)
	}
}

func TestDoctorIssuesAreAResultNotAnError(t *testing.T) {
	req := fakeEngine(t, `exit:1:Issues\n  - needs ANTHROPIC_API_KEY\n`)
	code, ev := runDoctorLine(doctorLine(req, ""))
	if code != 0 || ev["event"] != "done" || ev["code"] != float64(1) || !strings.Contains(ev["output"].(string), "needs ANTHROPIC_API_KEY") {
		t.Fatalf("code %d %v", code, ev)
	}
}

func TestDoctorFailureIsRedacted(t *testing.T) {
	req := fakeEngine(t, "fail")
	code, ev := runDoctorLine(doctorLine(req, ""))
	b, _ := json.Marshal(ev)
	if code != 0 || ev["code"] != float64(3) || !strings.Contains(ev["stderr"].(string), "boom [redacted]") || strings.Contains(string(b), "sk-test") || strings.Contains(string(b), `\u001b`) {
		t.Fatalf("code %d %s", code, b)
	}
}

func TestDoctorNoKeyInOutput(t *testing.T) {
	req := fakeEngine(t, "leak")
	code, ev := runDoctorLine(doctorLine(req, ""))
	b, _ := json.Marshal(ev)
	if code != 0 || strings.Contains(string(b), "sk-test-secret") || !strings.Contains(ev["output"].(string), "key=[redacted]") {
		t.Fatalf("code %d %s", code, b)
	}
}

func TestDoctorTimeLimit(t *testing.T) {
	req := fakeEngine(t, "sleep")
	old := doctorLimit
	doctorLimit = time.Second
	defer func() { doctorLimit = old }()
	start := time.Now()
	code, ev := runDoctorLine(doctorLine(req, ""))
	if code != 1 || !strings.Contains(ev["message"].(string), "within 1 s") || time.Since(start) > 10*time.Second {
		t.Fatalf("code %d %v after %s", code, ev, time.Since(start))
	}
}

func TestDoctorBadInput(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	bad := req
	bad.Runtime = "docker-agent"
	for name, line := range map[string]string{
		"relative file":    doctorLine(req, "agent.yaml"),
		"relative runtime": doctorLine(bad, ""),
		"not json":         "nope\n",
	} {
		if code, ev := runDoctorLine(line); code != 1 || ev["event"] != "error" {
			t.Errorf("%s: code %d %v", name, code, ev)
		}
	}
}
