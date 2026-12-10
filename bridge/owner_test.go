package main

// COMPLETION P1 service lifecycle with the fake docker-agent (testdata/fakeruntime): one owner per
// session database, the private endpoint file of serve-managed, token enforcement and the
// authenticated shutdown.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestDBOwnerWindowsShareServiceExcludes(t *testing.T) {
	db := filepath.Join(t.TempDir(), "s.db")
	// Two windows on one folder share the database (supported since Docker Agent 0.4).
	w1, err := acquireDBOwner(db, false)
	if err != nil {
		t.Fatal(err)
	}
	w2, err := acquireDBOwner(db, false)
	if err != nil {
		t.Fatalf("second window: %v", err)
	}
	if _, err := acquireDBOwner(db, true); err == nil || !strings.Contains(err.Error(), "already in use by a desktop window") {
		t.Fatalf("service beside windows: %v", err)
	}
	w1.release()
	w2.release()
	svc, err := acquireDBOwner(db, true)
	if err != nil {
		t.Fatalf("service after windows closed: %v", err)
	}
	if _, err := acquireDBOwner(db, false); err == nil || !strings.Contains(err.Error(), "managed service already uses") {
		t.Fatalf("window beside service: %v", err)
	}
	if _, err := acquireDBOwner(db, true); err == nil {
		t.Fatal("second service accepted")
	}
	svc.release()
	w, err := acquireDBOwner(db, false)
	if err != nil {
		t.Fatalf("window after service stopped: %v", err)
	}
	w.release()
}

// startServeCmd runs `docker-agent-desktop-bridge <sub>` with the fake runtime in FAKE_MODE=ready on cfg.
func startServeCmd(t *testing.T, sub string, cfg serveConfig) (*exec.Cmd, chan map[string]any, chan struct{}) {
	t.Helper()
	cmd := exec.Command(buildHelper(t), sub)
	cmd.Env = append(os.Environ(), "FAKE_MODE=ready", "FAKE_PIDFILE="+filepath.Join(t.TempDir(), "pids"))
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	line, _ := json.Marshal(cfg)
	_, _ = stdin.Write(append(line, '\n'))
	events := make(chan map[string]any, 16)
	done := make(chan struct{})
	go func() {
		sc := bufio.NewScanner(stdout)
		for sc.Scan() {
			var ev map[string]any
			if json.Unmarshal(sc.Bytes(), &ev) == nil {
				events <- ev
			}
		}
	}()
	go func() { _ = cmd.Wait(); close(done) }()
	t.Cleanup(func() {
		_ = stdin.Close()
		_ = cmd.Process.Kill()
		<-done
	})
	return cmd, events, done
}

func nextEvent(t *testing.T, events chan map[string]any, limit time.Duration) map[string]any {
	t.Helper()
	select {
	case ev := <-events:
		return ev
	case <-time.After(limit):
		t.Fatalf("no event within %v", limit)
		return nil
	}
}

func TestServeManagedEndpointOwnershipAndShutdown(t *testing.T) {
	cfg := fakeConfig(t, buildFake(t), 0)
	// A descriptor left by a service that died: replaced, not trusted.
	_ = os.WriteFile(endpointPath(cfg.SessionDB), []byte(`{"version":1,"url":"http://127.0.0.1:1","token":"old","pid":1}`), 0o600)

	svc, events, done := startServeCmd(t, "serve-managed", cfg)
	ready := nextEvent(t, events, 15*time.Second)
	if ready["event"] != "ready" {
		t.Fatalf("not ready: %v", ready)
	}
	if _, has := ready["token"]; has {
		t.Fatalf("the managed service printed its token: %v", ready)
	}
	if ready["replacedStale"] != true || ready["endpointFile"] != endpointPath(cfg.SessionDB) {
		t.Fatalf("ready event: %v", ready)
	}
	st, err := os.Stat(endpointPath(cfg.SessionDB))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("endpoint file mode %v", st.Mode().Perm())
	}
	ep, err := readEndpoint(endpointPath(cfg.SessionDB))
	if err != nil || ep.PID != svc.Process.Pid || ep.Token == "old" || !strings.HasPrefix(ep.URL, "http://127.0.0.1:") {
		t.Fatalf("endpoint %+v %v", ep, err)
	}

	// Token enforcement on the service's own routes.
	call := func(method, path, token string) int {
		req, _ := http.NewRequest(method, ep.URL+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if c := call("GET", "/desktop/v1/service", ""); c != http.StatusUnauthorized {
		t.Fatalf("no token: %d", c)
	}
	if c := call("POST", "/desktop/v1/service/shutdown", "wrong"); c != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d", c)
	}
	if c := call("GET", "/desktop/v1/service", ep.Token); c != http.StatusOK {
		t.Fatalf("service info: %d", c)
	}

	// A desktop window's helper on the same database is refused while the service owns it.
	_, wevents, wdone := startServeCmd(t, "serve", cfg)
	if ev := nextEvent(t, wevents, 15*time.Second); ev["event"] != "error" || !strings.Contains(ev["message"].(string), "managed service already uses") {
		t.Fatalf("second owner: %v", ev)
	}
	<-wdone

	// Explicit, authenticated shutdown through `docker-agent-desktop-bridge managed-stop`.
	stop := exec.Command(buildHelper(t), "managed-stop")
	line, _ := json.Marshal(map[string]string{"endpointFile": endpointPath(cfg.SessionDB)})
	stop.Stdin = bytes.NewReader(append(line, '\n'))
	out, err := stop.Output()
	if err != nil || !strings.Contains(string(out), `"event":"done"`) || strings.Contains(string(out), ep.Token) {
		t.Fatalf("managed-stop: %v %s", err, out)
	}
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("service still running after shutdown")
	}
	if _, err := os.Stat(endpointPath(cfg.SessionDB)); !os.IsNotExist(err) {
		t.Fatalf("endpoint file left behind: %v", err)
	}
	// The database is free again.
	o, err := acquireDBOwner(cfg.SessionDB, true)
	if err != nil {
		t.Fatalf("after shutdown: %v", err)
	}
	o.release()

	// managed-stop on the now stale file path reports it, without a token in the message.
	stop = exec.Command(buildHelper(t), "managed-stop")
	_ = os.WriteFile(endpointPath(cfg.SessionDB), []byte(`{"version":1,"url":"http://127.0.0.1:1","token":"secret-token-xyz","pid":1}`), 0o600)
	stop.Stdin = bytes.NewReader(append(line, '\n'))
	out, _ = stop.Output()
	if !strings.Contains(string(out), "does not answer") || strings.Contains(string(out), "secret-token-xyz") {
		t.Fatalf("stale managed-stop: %s", out)
	}
}
