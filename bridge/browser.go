package main

// Browser use (roadmap 0.8 milestone 18): agent-browser keeps a daemon and Chrome for Testing
// running per session. Everything it writes goes under DOCKER_AGENT_DESKTOP_BROWSER_HOME (DOCKER_AGENT_DESKTOP_HOME/engine/browser),
// which Docker Agent gives it as HOME (and USERPROFILE on Windows); the session is closed when the folder's
// runtime stops, so no browser outlives Docker Agent.

import (
	"context"
	"flag"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// browserEnv is the runtime's environment with HOME (and USERPROFILE) pointing at home.
func browserEnv(base []string, home string) []string {
	var env []string
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=")
		if strings.EqualFold(k, "HOME") || strings.EqualFold(k, "USERPROFILE") {
			continue
		}
		env = append(env, kv)
	}
	return append(env, "HOME="+home, "USERPROFILE="+home)
}

// closeBrowserSession runs `agent-browser close` for the runtime's session, at most 15 s. extra is
// the runtime's configured environment (DOCKER_AGENT_DESKTOP_AGENT_BROWSER, DOCKER_AGENT_DESKTOP_BROWSER_HOME, AGENT_BROWSER_*).
func closeBrowserSession(extra map[string]string) {
	bin, home := extra["DOCKER_AGENT_DESKTOP_AGENT_BROWSER"], extra["DOCKER_AGENT_DESKTOP_BROWSER_HOME"]
	if bin == "" || home == "" || extra["AGENT_BROWSER_SESSION"] == "" || !filepath.IsAbs(bin) || !filepath.IsAbs(home) {
		return
	}
	if _, err := os.Stat(bin); err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "close")
	cmd.Env = browserEnv(runtimeEnv(os.Environ(), extra), home)
	cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
	hideWindow(cmd)
	_ = cmd.Run()
}

// chromeIn finds the newest Chrome for Testing that `agent-browser install` put under home.
func chromeIn(home string) string {
	dirs, _ := filepath.Glob(filepath.Join(home, ".agent-browser", "browsers", "chrome-*"))
	sort.Sort(sort.Reverse(sort.StringSlice(dirs)))
	for _, d := range dirs {
		for _, name := range []string{"chrome", "chrome.exe"} {
			p := filepath.Join(d, name)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

// runBrowserInstall: `docker-agent-desktop-bridge browser-install --bin <agent-browser> --home <dir>` installs
// Chrome for Testing with `agent-browser install` under <dir> (never --with-deps, which needs
// root) and prints {"event":"done","executable":"<chrome>"}. Already installed: nothing runs.
func runBrowserInstall(args []string, out *emitter) int {
	fs := flag.NewFlagSet("browser-install", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	bin := fs.String("bin", "", "agent-browser program")
	home := fs.String("home", "", "folder that becomes agent-browser's HOME")
	if err := fs.Parse(args); err != nil || !filepath.IsAbs(*bin) || !filepath.IsAbs(*home) {
		return out.fail("browser-install: --bin and --home must be absolute paths")
	}
	if exe := chromeIn(*home); exe != "" {
		out.emit(map[string]any{"event": "done", "executable": exe})
		return 0
	}
	if err := os.MkdirAll(*home, 0o700); err != nil {
		return out.fail("browser-install: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, *bin, "install")
	cmd.Env = browserEnv(os.Environ(), *home)
	var tail limitedBuffer
	cmd.Stdout, cmd.Stderr = &tail, &tail
	hideWindow(cmd)
	if err := cmd.Run(); err != nil {
		return out.fail("browser-install: %v: %s", err, shorten(lastLines(redact(tail.String(), nil), 8), 2000))
	}
	exe := chromeIn(*home)
	if exe == "" {
		return out.fail("browser-install: agent-browser finished but no Chrome was found under %s", *home)
	}
	out.emit(map[string]any{"event": "done", "executable": exe})
	return 0
}
