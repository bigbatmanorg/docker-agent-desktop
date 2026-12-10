//go:build linux

package main

import (
	"os/exec"
	"syscall"
)

// systemOpen runs `xdg-open <path>` (the path is one argument; no shell) and does not wait for it:
// xdg-open may stay until the program it starts exits.
func systemOpen(p string) error {
	cmd := exec.Command("xdg-open", p)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} // not stopped with the helper's group
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
