//go:build linux

package main

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// scopeAvailable says whether `systemd-run --user --scope` works here (a user manager runs and
// answers). Checked once per launch; DOCKER_AGENT_DESKTOP_MANAGED_NO_SCOPE=1 turns the scope off.
func scopeAvailable() bool {
	if os.Getenv("DOCKER_AGENT_DESKTOP_MANAGED_NO_SCOPE") == "1" {
		return false
	}
	path, err := exec.LookPath("systemd-run")
	if err != nil {
		return false
	}
	cmd := exec.Command(path, "--user", "--scope", "--quiet", "--collect", "--", "true")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	done := make(chan error, 1)
	if err := cmd.Start(); err != nil {
		return false
	}
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		return err == nil
	case <-time.After(5 * time.Second):
		_ = cmd.Process.Kill()
		return false
	}
}

// detachedCommand is the command that runs `serve-managed`. In a systemd user session it runs in
// its own transient scope: the app's own unit (an app scope or service started by the desktop)
// can then end without taking the service with it. systemd-run --scope execs the command, so the
// started process is the service itself (its pid is the one in the endpoint file).
func detachedCommand(self, sessionDB string) *exec.Cmd {
	if scopeAvailable() {
		var b [4]byte
		_, _ = rand.Read(b[:])
		unit := "docker-agent-desktop-managed-" + hex.EncodeToString(b[:])
		return exec.Command("systemd-run", "--user", "--scope", "--quiet", "--collect", "--unit="+unit,
			"--description=Docker Agent Desktop background service", "--", self, "serve-managed")
	}
	return exec.Command(self, "serve-managed")
}

// startDetached starts cmd in a new session: no controlling terminal, not in the caller's
// process group, so a terminal hang-up or a group kill of the app does not reach it.
func startDetached(cmd *exec.Cmd) (*exec.Cmd, bool, error) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd, true, cmd.Start()
}

// startInstaller starts the update installer the same way.
func startInstaller(cmd *exec.Cmd) (*exec.Cmd, bool, error) { return startDetached(cmd) }
