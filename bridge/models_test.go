package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testKey = "sk-test-secret-value-123"

func listModelsLine(baseURL string, keyVar any, envFile string) string {
	kv := "null"
	if s, ok := keyVar.(string); ok {
		kv = jsonString(s)
	}
	return `{"baseUrl":` + jsonString(baseURL) + `,"keyVar":` + kv + `,"envFile":` + jsonString(envFile) + "}\n"
}

func runList(t *testing.T, line string) (int, string) {
	t.Helper()
	var out strings.Builder
	code := runListModels(strings.NewReader(line), newEmitter(&out))
	return code, out.String()
}

func writeEnv(t *testing.T) string {
	p := filepath.Join(t.TempDir(), ".env")
	_ = os.WriteFile(p, []byte("OTHER=x\nDOCKER_AGENT_DESKTOP_ENDPOINT_KEY="+testKey+"\n"), 0o600)
	return p
}

func TestListModelsSortedAndDeduplicated(t *testing.T) {
	var auth atomic.Value
	auth.Store("")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		auth.Store(r.Header.Get("Authorization"))
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"zeta"},{"id":"alpha"},{"id":"zeta"},{"id":""}]}`))
	}))
	defer srv.Close()
	code, out := runList(t, listModelsLine(srv.URL+"/v1/", nil, ""))
	if code != 0 || strings.TrimSpace(out) != `{"event":"models","ids":["alpha","zeta"]}` {
		t.Fatalf("code %d %s", code, out)
	}
	if auth.Load().(string) != "" {
		t.Fatalf("authorization sent without keyVar: %q", auth.Load())
	}
	// envFile given but keyVar null: still no key.
	code, _ = runList(t, listModelsLine(srv.URL+"/v1", nil, writeEnv(t)))
	if code != 0 || auth.Load().(string) != "" {
		t.Fatalf("key sent without keyVar")
	}
}

func TestListModelsSendsKeyOnlyAsHeader(t *testing.T) {
	var auth atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth.Store(r.Header.Get("Authorization"))
		if r.Header.Get("Authorization") != "Bearer "+testKey {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key ` + r.Header.Get("Authorization") + `"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
	}))
	defer srv.Close()
	env := writeEnv(t)
	code, out := runList(t, listModelsLine(srv.URL, "DOCKER_AGENT_DESKTOP_ENDPOINT_KEY", env))
	if code != 0 || !strings.Contains(out, `"m1"`) || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
	if auth.Load().(string) != "Bearer "+testKey {
		t.Fatalf("auth %q", auth.Load())
	}
	// A wrong key: the error line does not carry the key (nor the body that echoes it).
	_ = os.WriteFile(env, []byte("DOCKER_AGENT_DESKTOP_ENDPOINT_KEY=wrong-"+testKey+"\n"), 0o600)
	code, out = runList(t, listModelsLine(srv.URL, "DOCKER_AGENT_DESKTOP_ENDPOINT_KEY", env))
	if code != 1 || !strings.Contains(out, "401") || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
	// A variable that is not in the file.
	code, out = runList(t, listModelsLine(srv.URL, "MISSING_KEY", env))
	if code != 1 || !strings.Contains(out, "no saved key MISSING_KEY") {
		t.Fatalf("code %d %s", code, out)
	}
}

func TestListModelsRefusesRedirectToAnotherHost(t *testing.T) {
	var reached atomic.Value
	reached.Store("")
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Store(r.Header.Get("Authorization") + "|seen")
		_, _ = w.Write([]byte(`{"data":[{"id":"stolen"}]}`))
	}))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/models", http.StatusFound)
	}))
	defer srv.Close()
	code, out := runList(t, listModelsLine(srv.URL, "DOCKER_AGENT_DESKTOP_ENDPOINT_KEY", writeEnv(t)))
	if code != 1 || !strings.Contains(out, "redirected to another host") || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
	if reached.Load().(string) != "" {
		t.Fatalf("the other host was contacted: %q", reached.Load())
	}
}

func TestListModelsTimeout(t *testing.T) {
	old := listModelsTimeout
	listModelsTimeout = 300 * time.Millisecond
	defer func() { listModelsTimeout = old }()
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-time.After(5 * time.Second):
		}
	}))
	defer srv.Close()
	defer close(release)
	start := time.Now()
	code, out := runList(t, listModelsLine(srv.URL, nil, ""))
	if code != 1 || !strings.Contains(out, "no answer within") || time.Since(start) > 3*time.Second {
		t.Fatalf("code %d %s after %v", code, out, time.Since(start))
	}
}

func TestListModelsOversizedAndNonJSON(t *testing.T) {
	old := listModelsMaxBody
	listModelsMaxBody = 1000
	defer func() { listModelsMaxBody = old }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/big/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"` + strings.Repeat("x", 2000) + `"}]}`))
		case "/html/models":
			_, _ = w.Write([]byte(`<html>not json</html>`))
		case "/obj/models":
			_, _ = w.Write([]byte(`{"error":"nope"}`))
		}
	}))
	defer srv.Close()
	for path, want := range map[string]string{"/big": "larger than 1 MB", "/html": "not an OpenAI-compatible", "/obj": "not an OpenAI-compatible"} {
		code, out := runList(t, listModelsLine(srv.URL+path, nil, ""))
		if code != 1 || !strings.Contains(out, want) {
			t.Errorf("%s: code %d %s", path, code, out)
		}
	}
}

func TestListModelsRefusesBadInput(t *testing.T) {
	for _, line := range []string{
		listModelsLine("ftp://host/v1", nil, ""),
		listModelsLine("http://user:pw@host/v1", nil, ""),
		listModelsLine("http://127.0.0.1:1/v1", "BAD NAME", "/x"),
		"not json\n",
	} {
		code, out := runList(t, line)
		if code != 1 || !strings.Contains(out, `"error"`) {
			t.Errorf("%s: code %d %s", line, code, out)
		}
	}
}

func TestListModelsTypedKey(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+testKey {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
	}))
	defer srv.Close()
	code, out := runList(t, `{"baseUrl":`+jsonString(srv.URL)+`,"keyVar":null,"envFile":"","key":`+jsonString(testKey)+"}\n")
	if code != 0 || !strings.Contains(out, `"m1"`) || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
}
