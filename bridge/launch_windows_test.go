//go:build windows

package main

// sessionOf: Windows has no sessions in this sense; the setsid check is Linux-only.
func sessionOf(pid int) (int, error) { return pid, nil }
