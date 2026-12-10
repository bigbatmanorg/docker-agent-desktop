package main

// A window that attaches to a running service asks whether the service runs with the configuration
// the window wants (KDE check 2026-12-09: a service started before "Use the Docker Agent CLI
// configuration" was turned on kept the old config folder).

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"docker-agent-desktop-bridge/managed"
)

func TestConfigDiffers(t *testing.T) {
	base := serveConfig{Runtime: "/r", AgentsDir: "/a", WorkingDir: "/w", SessionDB: "/p/s.db", ConfigDir: "/app/engine/config",
		DataDir: "/d", CacheDir: "/c", EnvFile: "/app/.env", LogFile: "/p/runtime.log", AllowedOrigin: "loopback", HostPid: 0,
		Env: map[string]string{"DOCKER_AGENT_DEFAULT_MODEL": "x/y", "DOCKER_AGENT_DESKTOP_MEMORY_DB": "/m"}}
	same := base
	same.AllowedOrigin, same.HostPid = "http://127.0.0.1:1", 42 // the window's own fields
	same.Env = map[string]string{"DOCKER_AGENT_DESKTOP_MEMORY_DB": "/m", "DOCKER_AGENT_DEFAULT_MODEL": "x/y"}
	if d := configDiffers(base, same); len(d) != 0 {
		t.Fatalf("same config differs: %v", d)
	}
	cli := base
	cli.ConfigDir, cli.EnvFile = "/home/u/.config/cagent", ""
	cli.Env = map[string]string{"DOCKER_AGENT_DESKTOP_MEMORY_DB": "/m"}
	if d := configDiffers(base, cli); !reflect.DeepEqual(d, []string{"configDir", "envFile", "env"}) {
		t.Fatalf("differs = %v", d)
	}
	other := base
	other.Env = map[string]string{"DOCKER_AGENT_DEFAULT_MODEL": "x/z", "DOCKER_AGENT_DESKTOP_MEMORY_DB": "/m"}
	if d := configDiffers(base, other); !reflect.DeepEqual(d, []string{"env"}) {
		t.Fatalf("changed value: %v", d)
	}
	// A service started before the update check existed is restarted to get it.
	upd := base
	upd.UpdateHome = "/app"
	if d := configDiffers(base, upd); !reflect.DeepEqual(d, []string{"updateHome"}) {
		t.Fatalf("updateHome: %v", d)
	}
}

func TestServiceConfigRoute(t *testing.T) {
	mgr, err := managed.New(t.TempDir(), "http://127.0.0.1:1", "t")
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()
	have := serveConfig{Runtime: "/r", ConfigDir: "/app/engine/config", Env: map[string]string{}}
	svc := newManagedService(mgr, have, map[string]any{})
	post := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		svc.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/desktop/v1/service/config", strings.NewReader(body)))
		return w
	}
	var res struct {
		Differs    []string `json:"differs"`
		ActiveRuns int      `json:"activeRuns"`
	}
	w := post(`{"runtime":"/r","configDir":"/home/u/.config/cagent","env":{}}`)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &res) != nil || !reflect.DeepEqual(res.Differs, []string{"configDir"}) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	w = post(`{"runtime":"/r","configDir":"/app/engine/config","env":{},"allowedOrigin":"loopback"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"differs":[]`) {
		t.Fatalf("same: %d %s", w.Code, w.Body)
	}
	if w = post(`not json`); w.Code != http.StatusBadRequest {
		t.Fatalf("bad body: %d", w.Code)
	}
	w = httptest.NewRecorder()
	svc.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/desktop/v1/service/config", nil))
	if w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d", w.Code)
	}
}

// The service marker reaches docker-agent only in serve-managed, and never the config the window
// compares, so turning it on does not make every window restart the service.
func TestEngineEnvServiceMarker(t *testing.T) {
	c := serveConfig{Env: map[string]string{"A": "1"}}
	has := func(env []string) bool {
		for _, kv := range env {
			if strings.HasPrefix(kv, serviceMarkerVar+"=") {
				return true
			}
		}
		return false
	}
	if has(engineEnv([]string{"PATH=/bin"}, &c)) {
		t.Fatal("a window's docker-agent got the service marker")
	}
	c.serviceMarker = "/h/projects/k/sessions.db"
	env := engineEnv([]string{"PATH=/bin"}, &c)
	if !has(env) || !strings.Contains(strings.Join(env, "\n")+"\n", serviceMarkerVar+"=/h/projects/k/sessions.db\n") {
		t.Fatalf("service docker-agent env lacks the marker: %v", env)
	}
	if len(c.Env) != 1 {
		t.Fatalf("the config env was changed: %v", c.Env)
	}
	if d := configDiffers(c, serveConfig{Env: map[string]string{"A": "1"}}); len(d) != 0 {
		t.Fatalf("the marker shows as a config difference: %v", d)
	}
}
