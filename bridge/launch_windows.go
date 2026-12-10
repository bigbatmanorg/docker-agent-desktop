//go:build windows

package main

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func detachedCommand(self, sessionDB string) *exec.Cmd {
	return exec.Command(self, "serve-managed")
}

// startDetached starts the service as a detached process (no console) in its own process group,
// outside the caller's job object when that job allows it, so closing the app does not end it.
// The service then puts itself into its own kill-on-close job for docker-agent and its tools.
func startDetached(cmd *exec.Cmd) (*exec.Cmd, bool, error) {
	return startOutsideJob(cmd, windows.DETACHED_PROCESS|windows.CREATE_NEW_PROCESS_GROUP)
}

// startInstaller starts the update installer (powershell.exe) like startDetached, but with a
// hidden console instead of none: Windows PowerShell 5.1 started without a console exits at once
// and writes nothing (seen on Windows Server 2022, 2026-12-10).
func startInstaller(cmd *exec.Cmd) (*exec.Cmd, bool, error) {
	return startOutsideJob(cmd, windows.CREATE_NO_WINDOW|windows.CREATE_NEW_PROCESS_GROUP)
}

func startOutsideJob(cmd *exec.Cmd, flags uint32) (*exec.Cmd, bool, error) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: flags | windows.CREATE_BREAKAWAY_FROM_JOB}
	err := cmd.Start()
	if err == nil {
		return cmd, true, nil
	}
	// The caller's job does not allow breakaway: start inside it. The service then ends with that
	// job; managed-launch reports it as not detached.
	retry := exec.Command(cmd.Path, cmd.Args[1:]...)
	retry.Dir, retry.Env, retry.Stdin, retry.Stdout, retry.Stderr = cmd.Dir, cmd.Env, cmd.Stdin, cmd.Stdout, cmd.Stderr
	retry.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: flags}
	if err2 := retry.Start(); err2 != nil {
		return nil, false, err
	}
	return retry, false, nil
}

// scopeAvailable: systemd scopes exist only on Linux.
func scopeAvailable() bool { return false }
