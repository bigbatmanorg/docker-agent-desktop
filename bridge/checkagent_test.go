package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// `docker-agent-desktop-bridge check-agent` runs `docker-agent debug config` on a file (roadmap 0.3 milestone 3).
// Needs DOCKER_AGENT_DESKTOP_RUNTIME.
func TestCheckAgent(t *testing.T) {
	rt := os.Getenv("DOCKER_AGENT_DESKTOP_RUNTIME")
	if rt == "" {
		t.Skip("DOCKER_AGENT_DESKTOP_RUNTIME not set")
	}
	rt, _ = filepath.Abs(rt)
	dir := t.TempDir()
	good := filepath.Join(dir, "good.yaml")
	bad := filepath.Join(dir, "bad.yaml")
	_ = os.WriteFile(good, []byte("agents:\n  root:\n    model: auto\n    description: ok\n    instruction: x\n"), 0o644)
	_ = os.WriteFile(bad, []byte("agents:\n  root:\n    model: auto\n    descripton: typo\n"), 0o644)
	cfg := func(file string) string {
		return `{"runtime":` + jsonString(rt) + `,"file":` + jsonString(file) + `,"configDir":` + jsonString(filepath.Join(dir, "c")) +
			`,"dataDir":` + jsonString(filepath.Join(dir, "d")) + `,"cacheDir":` + jsonString(filepath.Join(dir, "k")) + "}\n"
	}
	var out strings.Builder
	if code := runCheckAgent(strings.NewReader(cfg(good)), newEmitter(&out)); code != 0 || !strings.Contains(out.String(), `"done"`) {
		t.Fatalf("good: code %d %s", code, out.String())
	}
	out.Reset()
	code := runCheckAgent(strings.NewReader(cfg(bad)), newEmitter(&out))
	if code != 1 || !strings.Contains(out.String(), `unknown field \"descripton\"`) || strings.Contains(out.String(), `\u001b`) {
		t.Fatalf("bad: code %d %s", code, out.String())
	}
}
