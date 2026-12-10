//go:build windows

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The installer's output reaches update.log, which the window reads for READY, DONE and ERROR.
// Started without a console (DETACHED_PROCESS), Windows PowerShell 5.1 wrote nothing at all.
func TestUpdateStartRunsThePowerShellInstallerWithOutput(t *testing.T) {
	home := t.TempDir()
	script := filepath.Join(t.TempDir(), "install.ps1")
	body := "param([string]$Version, [int]$WaitPid, [switch]$Relaunch)\r\n" +
		"Write-Output \"READY: $Version $WaitPid $Relaunch $PWD\"\r\n"
	if err := os.WriteFile(script, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(map[string]any{"home": home, "script": script, "version": "1.2.3", "waitPid": 4242})
	var out bytes.Buffer
	if code := runUpdateStart(bytes.NewReader(b), newEmitter(&out)); code != 0 {
		t.Fatalf("exit %d: %s", code, out.String())
	}
	logPath := filepath.Join(home, "updates", "update.log")
	want := "READY: 1.2.3 4242 True " + home
	deadline := time.Now().Add(30 * time.Second)
	for {
		got, _ := os.ReadFile(logPath)
		if strings.Contains(string(got), want) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("update.log has %q, want a line %q", got, want)
		}
		time.Sleep(100 * time.Millisecond)
	}
}
