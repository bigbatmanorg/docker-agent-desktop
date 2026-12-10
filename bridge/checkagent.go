package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var ansiEscape = regexp.MustCompile(`\x1b\[[0-9;]*[A-Za-z]`)

// runCheckAgent implements `docker-agent-desktop-bridge check-agent`: one JSON line
// {"runtime","file","configDir","dataDir","cacheDir"} on stdin. It runs
// `docker-agent debug config <file>`, which parses and validates an agent file without a server,
// and prints {"event":"done"} or {"event":"error","message":"<docker-agent's message>"}.
func runCheckAgent(stdin io.Reader, out *emitter) int {
	var req struct {
		Runtime   string `json:"runtime"`
		File      string `json:"file"`
		ConfigDir string `json:"configDir"`
		DataDir   string `json:"dataDir"`
		CacheDir  string `json:"cacheDir"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("check-agent: %v", err)
	}
	for _, p := range []string{req.Runtime, req.File, req.ConfigDir, req.DataDir, req.CacheDir} {
		if !filepath.IsAbs(p) {
			return out.fail("check-agent: every path must be absolute")
		}
	}
	if msg := checkAgentFile(req.Runtime, req.File, req.ConfigDir, req.DataDir, req.CacheDir); msg != "" {
		return out.fail("%s", msg)
	}
	out.emit(map[string]any{"event": "done"})
	return 0
}

// checkAgentFile runs `docker-agent debug config <file>` and returns docker-agent's message, or ""
// when the file is valid.
func checkAgentFile(runtime, file, configDir, dataDir, cacheDir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, runtime, "debug", "config", file,
		"--config-dir", configDir, "--data-dir", dataDir, "--cache-dir", cacheDir)
	cmd.Env = runtimeEnv(os.Environ(), nil)
	cmd.Dir = filepath.Dir(file)
	var stderr bytes.Buffer
	cmd.Stdout = io.Discard
	cmd.Stderr = &stderr
	hideWindow(cmd)
	err := cmd.Run()
	if err == nil {
		return ""
	}
	msg := strings.TrimSpace(ansiEscape.ReplaceAllString(stderr.String(), ""))
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		msg = "docker-agent did not finish checking the file within 30 s"
	}
	if msg == "" {
		msg = err.Error()
	}
	if len(msg) > 8000 {
		msg = msg[:8000] + "…"
	}
	return msg
}
