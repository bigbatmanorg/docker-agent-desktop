package main

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// fakeAgentBrowser writes a shell script that records its arguments and HOME, and on `install`
// creates a Chrome under HOME as agent-browser does.
func fakeAgentBrowser(t *testing.T) (bin, log string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell-script fake; the Windows lab check covers the real program")
	}
	dir := t.TempDir()
	log = filepath.Join(dir, "calls.txt")
	bin = filepath.Join(dir, "agent-browser")
	script := "#!/bin/sh\necho \"$* HOME=$HOME SESSION=$AGENT_BROWSER_SESSION\" >> '" + log + "'\n" +
		"if [ \"$1\" = install ]; then mkdir -p \"$HOME/.agent-browser/browsers/chrome-9.0\" && touch \"$HOME/.agent-browser/browsers/chrome-9.0/chrome\"; fi\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func TestBrowserEnvReplacesHome(t *testing.T) {
	env := browserEnv([]string{"HOME=/real", "userprofile=C:\\real", "PATH=/bin"}, "/app/browser")
	got := strings.Join(env, " ")
	if strings.Contains(got, "/real") || !strings.Contains(got, "HOME=/app/browser") || !strings.Contains(got, "USERPROFILE=/app/browser") || !strings.Contains(got, "PATH=/bin") {
		t.Fatal(got)
	}
}

func TestCloseBrowserSession(t *testing.T) {
	bin, log := fakeAgentBrowser(t)
	home := t.TempDir()
	closeBrowserSession(map[string]string{"DOCKER_AGENT_DESKTOP_AGENT_BROWSER": bin, "DOCKER_AGENT_DESKTOP_BROWSER_HOME": home, "AGENT_BROWSER_SESSION": "docker-agent-desktop-7-proj"})
	b, _ := os.ReadFile(log)
	if got := string(b); got != "close HOME="+home+" SESSION=docker-agent-desktop-7-proj\n" {
		t.Fatalf("%q", got)
	}
	// Without a session or with a relative program nothing runs.
	_ = os.Remove(log)
	closeBrowserSession(map[string]string{"DOCKER_AGENT_DESKTOP_AGENT_BROWSER": bin, "DOCKER_AGENT_DESKTOP_BROWSER_HOME": home})
	closeBrowserSession(map[string]string{"DOCKER_AGENT_DESKTOP_AGENT_BROWSER": "agent-browser", "DOCKER_AGENT_DESKTOP_BROWSER_HOME": home, "AGENT_BROWSER_SESSION": "s"})
	if _, err := os.Stat(log); err == nil {
		t.Fatal("ran without a session or with a relative path")
	}
}

func TestBrowserInstall(t *testing.T) {
	bin, log := fakeAgentBrowser(t)
	home := filepath.Join(t.TempDir(), "engine", "browser")
	var buf bytes.Buffer
	if code := runBrowserInstall([]string{"--bin", bin, "--home", home}, newEmitter(&buf)); code != 0 {
		t.Fatal(buf.String())
	}
	want := filepath.Join(home, ".agent-browser", "browsers", "chrome-9.0", "chrome")
	if !strings.Contains(buf.String(), `"executable":"`+want+`"`) {
		t.Fatal(buf.String())
	}
	// Installed: the second call does not run agent-browser again.
	buf.Reset()
	_ = runBrowserInstall([]string{"--bin", bin, "--home", home}, newEmitter(&buf))
	if b, _ := os.ReadFile(log); strings.Count(string(b), "install") != 1 {
		t.Fatalf("%q", b)
	}
	if code := runBrowserInstall([]string{"--bin", "rel", "--home", home}, newEmitter(&buf)); code == 0 {
		t.Fatal("relative program accepted")
	}
}
