package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func doctorLineWith(req engineRequest, computer map[string]string) string {
	b, _ := json.Marshal(map[string]any{
		"runtime": req.Runtime, "configDir": req.ConfigDir, "dataDir": req.DataDir, "cacheDir": req.CacheDir,
		"envFile": req.EnvFile, "env": req.Env, "computer": computer,
	})
	return string(b) + "\n"
}

func TestDoctorComputerUseLines(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake programs are shell scripts")
	}
	req := fakeEngine(t, "echo-args")
	dir := t.TempDir()
	browser := filepath.Join(dir, "agent-browser")
	desktop := filepath.Join(dir, "agent-desktop")
	bhome := filepath.Join(dir, "browser")
	t.Setenv("XDG_SESSION_TYPE", "x11")

	// Nothing downloaded yet.
	_, ev := runDoctorLine(doctorLineWith(req, map[string]string{"agentBrowser": browser, "agentDesktop": desktop, "browserHome": bhome}))
	out := ev["output"].(string)
	if !strings.Contains(out, "title from fake") || !strings.Contains(out, "Browser use: agent-browser is not downloaded yet") || !strings.Contains(out, "Computer use: agent-desktop is not downloaded yet") {
		t.Fatalf("output:\n%s", out)
	}

	// Programs there, no Chrome; agent-desktop reports accessibility granted, with its state folder.
	_ = os.WriteFile(browser, []byte("#!/bin/sh\nexit 0\n"), 0o755)
	_ = os.WriteFile(desktop, []byte("#!/bin/sh\n[ \"$1\" = status ] && [ -n \"$AGENT_DESKTOP_HOME\" ] && echo '{\"ok\":true,\"data\":{\"permissions\":{\"accessibility\":{\"state\":\"granted\"}},\"state_root_privacy\":{\"ok\":true}}}'\n"), 0o755)
	_, ev = runDoctorLine(doctorLineWith(req, map[string]string{"agentBrowser": browser, "agentDesktop": desktop, "browserHome": bhome, "desktopHome": filepath.Join(dir, "desktop")}))
	out = ev["output"].(string)
	if !strings.Contains(out, "Chrome for Testing is not installed yet") || !strings.Contains(out, "Computer use: ready; accessibility granted; session x11") {
		t.Fatalf("output:\n%s", out)
	}

	// Chrome installed; accessibility denied gets the hint.
	chrome := filepath.Join(bhome, ".agent-browser", "browsers", "chrome-1", "chrome")
	_ = os.MkdirAll(filepath.Dir(chrome), 0o755)
	_ = os.WriteFile(chrome, []byte("x"), 0o755)
	_ = os.WriteFile(desktop, []byte("#!/bin/sh\necho '{\"ok\":true,\"data\":{\"permissions\":{\"accessibility\":{\"state\":\"denied\"}},\"state_root_privacy\":{\"ok\":true}}}'\n"), 0o755)
	_, ev = runDoctorLine(doctorLineWith(req, map[string]string{"agentBrowser": browser, "agentDesktop": desktop, "browserHome": bhome}))
	out = ev["output"].(string)
	if !strings.Contains(out, "Browser use: ready") || !strings.Contains(out, "accessibility denied; session x11 (turn AT-SPI on") {
		t.Fatalf("output:\n%s", out)
	}
}

func TestDoctorComputerPathsMustBeAbsolute(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	code, ev := runDoctorLine(doctorLineWith(req, map[string]string{"agentDesktop": "agent-desktop"}))
	if code == 0 || ev["event"] != "error" {
		t.Fatalf("code %d %v", code, ev)
	}
}

func TestDoctorWithoutComputerAddsNothing(t *testing.T) {
	req := fakeEngine(t, "echo-args")
	_, ev := runDoctorLine(doctorLine(req, ""))
	if strings.Contains(ev["output"].(string), "Docker Agent: browser") {
		t.Fatalf("output: %v", ev["output"])
	}
}

// On Windows without the Visual C++ Redistributable agent-desktop exits with STATUS_DLL_NOT_FOUND
// before it prints anything (found on the lab machine, 0.8.0 Windows check); the doctor names it.
func TestDoctorNamesAMissingVCRuntime(t *testing.T) {
	for _, code := range []int{-1073741515, 3221225781} {
		if got := startFailureHint(code); !strings.Contains(got, "Visual C++ Redistributable") || !strings.Contains(got, "vc_redist.x64.exe") {
			t.Fatalf("code %d: %q", code, got)
		}
	}
	for _, code := range []int{0, 1, 2, -1} {
		if got := startFailureHint(code); got != "" {
			t.Fatalf("code %d gave a hint: %q", code, got)
		}
	}
}
