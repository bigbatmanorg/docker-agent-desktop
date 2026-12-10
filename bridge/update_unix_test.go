//go:build !windows

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Found in review: after the window gave up waiting, "Try again" started a second installer that
// rewrote the first one's script and log.
func TestUpdateStartRefusesWhileAnInstallerRuns(t *testing.T) {
	home := t.TempDir()
	script := filepath.Join(t.TempDir(), "install.sh")
	// The fake installer runs until the test removes its stop file.
	stop := filepath.Join(t.TempDir(), "stop")
	if err := os.WriteFile(stop, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	body := "while [ -e '" + stop + "' ]; do sleep 0.05; done\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(stop) })
	b, _ := json.Marshal(map[string]any{"home": home, "script": script, "version": "1.2.3", "waitPid": 4242})
	var out bytes.Buffer
	if code := runUpdateStart(bytes.NewReader(b), newEmitter(&out)); code != 0 {
		t.Fatalf("first: exit %d: %s", code, out.String())
	}
	var ev struct {
		Pid int `json:"pid"`
	}
	_ = json.Unmarshal(out.Bytes(), &ev)
	out.Reset()
	if code := runUpdateStart(bytes.NewReader(b), newEmitter(&out)); code == 0 || !strings.Contains(out.String(), "an update is already running") {
		t.Fatalf("second start while the first runs: exit %d: %s", code, out.String())
	}
	os.Remove(stop)
	// The test process is the installer's parent (in the app the helper exits at once and the system
	// reaps it): reap it here, or it stays a zombie that still counts as alive.
	reaped := make(chan error, 1)
	go func() {
		var ws syscall.WaitStatus
		_, err := syscall.Wait4(ev.Pid, &ws, 0, nil)
		reaped <- err
	}()
	select {
	case err := <-reaped:
		if err != nil {
			t.Fatalf("wait for the fake installer: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("fake installer did not end")
	}
	// Ended: a new attempt is allowed. A record older than installerMaxAge never blocks either.
	if pid := runningInstaller(filepath.Join(home, "updates", "installer.pid"), time.Now()); pid != 0 {
		t.Fatalf("finished installer still counted: %d", pid)
	}
	if err := os.WriteFile(filepath.Join(home, "updates", "installer.pid"), []byte(fmt.Sprintf("%d %d\n", os.Getpid(), time.Now().Add(-time.Hour).Unix())), 0o600); err != nil {
		t.Fatal(err)
	}
	if pid := runningInstaller(filepath.Join(home, "updates", "installer.pid"), time.Now()); pid != 0 {
		t.Fatalf("old record counted: %d", pid)
	}
}
