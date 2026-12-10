package main

// managed-launch with the fake docker-agent: it starts a detached service, a second launch
// attaches to it instead of starting another, the service outlives the launcher, refuses raw run
// streams, accepts any loopback origin (and no other), and stops only on an authenticated request.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func launch(t *testing.T, cfg serveConfig, env ...string) map[string]any {
	t.Helper()
	cmd := exec.Command(buildHelper(t), "managed-launch")
	cmd.Env = append(append(os.Environ(), "FAKE_MODE=ready", "FAKE_PIDFILE="+t.TempDir()+"/pids"), env...)
	line, _ := json.Marshal(cfg)
	cmd.Stdin = bytes.NewReader(append(line, '\n'))
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("managed-launch: %v %s", err, out)
	}
	var ev map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(out), &ev); err != nil {
		t.Fatalf("output %q", out)
	}
	return ev
}

func TestManagedLaunchDetachesAndAttaches(t *testing.T) {
	for _, mode := range []string{"setsid", "scope"} {
		t.Run(mode, func(t *testing.T) {
			env := []string{"DOCKER_AGENT_DESKTOP_MANAGED_NO_SCOPE=1"}
			if mode == "scope" {
				if !scopeAvailable() {
					t.Skip("no systemd user manager here")
				}
				env = nil
			}
			cfg := fakeConfig(t, buildFake(t), 0)
			cfg.AllowedOrigin = loopbackOrigins
			first := launch(t, cfg, env...)
			if first["event"] != "ready" || first["attached"] != false || first["detached"] != true {
				t.Fatalf("first launch: %v", first)
			}
			if _, has := first["token"]; has {
				t.Fatal("token printed")
			}
			pid := int(first["pid"].(float64))
			t.Cleanup(func() {
				if p, err := os.FindProcess(pid); err == nil {
					_ = p.Kill()
				}
			})
			// The launcher has exited; the service runs on.
			if !processAlive(pid) {
				t.Fatal("service gone with the launcher")
			}
			if mode == "setsid" {
				if sid, err := sessionOf(pid); err != nil || sid != pid {
					t.Fatalf("service not in its own session: %d %v", sid, err)
				}
			}
			second := launch(t, cfg, env...)
			if second["attached"] != true || int(second["pid"].(float64)) != pid {
				t.Fatalf("second launch did not attach: %v", second)
			}
			ep, err := readEndpoint(endpointPath(cfg.SessionDB))
			if err != nil {
				t.Fatal(err)
			}
			do := func(method, path, origin, body string) (int, http.Header) {
				req, _ := http.NewRequest(method, ep.URL+path, strings.NewReader(body))
				req.Header.Set("Authorization", "Bearer "+ep.Token)
				if origin != "" {
					req.Header.Set("Origin", origin)
				}
				res, err := http.DefaultClient.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
				return res.StatusCode, res.Header
			}
			if c, h := do("GET", "/desktop/v1/service", "http://127.0.0.1:41234", ""); c != 200 || h.Get("Access-Control-Allow-Origin") != "http://127.0.0.1:41234" {
				t.Fatalf("loopback origin: %d %v", c, h)
			}
			if c, _ := do("GET", "/desktop/v1/service", "http://localhost:9", ""); c != 200 {
				t.Fatalf("localhost origin: %d", c)
			}
			if c, _ := do("GET", "/desktop/v1/service", "https://example.test", ""); c != 403 {
				t.Fatalf("foreign origin: %d", c)
			}
			if c, _ := do("POST", "/api/sessions/x/agent/a", "", `{"messages":[]}`); c != 409 {
				t.Fatalf("raw run stream not refused: %d", c)
			}
			if c, _ := do("POST", "/desktop/v1/service/shutdown", "", ""); c != 202 {
				t.Fatalf("shutdown: %d", c)
			}
			deadline := time.Now().Add(10 * time.Second)
			for processAlive(pid) && time.Now().Before(deadline) {
				time.Sleep(50 * time.Millisecond)
			}
			if processAlive(pid) {
				t.Fatal("service still running after shutdown")
			}
			if _, err := os.Stat(endpointPath(cfg.SessionDB)); !os.IsNotExist(err) {
				t.Fatalf("endpoint file left: %v", err)
			}
		})
	}
}

func TestManagedLaunchReportsStartupError(t *testing.T) {
	cfg := fakeConfig(t, buildFake(t), 0)
	cfg.AllowedOrigin = loopbackOrigins
	// A desktop window holds the database: the service must refuse to start, and say why.
	w, err := acquireDBOwner(cfg.SessionDB, false)
	if err != nil {
		t.Fatal(err)
	}
	defer w.release()
	cmd := exec.Command(buildHelper(t), "managed-launch")
	cmd.Env = append(os.Environ(), "FAKE_MODE=ready", "DOCKER_AGENT_DESKTOP_MANAGED_NO_SCOPE=1")
	line, _ := json.Marshal(cfg)
	cmd.Stdin = bytes.NewReader(append(line, '\n'))
	out, _ := cmd.Output()
	if !strings.Contains(string(out), "already in use by a desktop window") {
		t.Fatalf("%s", out)
	}
}
