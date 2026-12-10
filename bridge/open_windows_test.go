//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A file type without a registered program opens in Notepad (the fallback of systemOpen).
func TestSystemOpenFallsBackToNotepad(t *testing.T) {
	f := filepath.Join(t.TempDir(), "fallback-check.appnoassoc")
	if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := systemOpen(f); err != nil {
		t.Fatal(err)
	}
	ps := `Get-CimInstance Win32_Process -Filter "Name='notepad.exe'" | Where-Object { $_.CommandLine -like '*fallback-check.appnoassoc*' } | ForEach-Object { $_.ProcessId }`
	var pids string
	for i := 0; i < 40 && pids == ""; i++ {
		out, _ := exec.Command("powershell", "-NoProfile", "-Command", ps).Output()
		pids = strings.TrimSpace(string(out))
		time.Sleep(250 * time.Millisecond)
	}
	if pids == "" {
		t.Fatal("no notepad.exe with the file")
	}
	for _, pid := range strings.Fields(pids) {
		_ = exec.Command("taskkill", "/F", "/PID", pid).Run()
	}
}
