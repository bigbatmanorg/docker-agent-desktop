package main

// Roadmap 0.8 milestone 23 step 3: the list APIs of Anthropic and Gemini, the one-token test
// request, the short discovery timeout, error words, and the cloud login check. No secret reaches
// the output.

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func listLine(t *testing.T, r map[string]any) string {
	t.Helper()
	b, _ := json.Marshal(r)
	return string(b) + "\n"
}

func TestListModelsAnthropicShape(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" || r.Header.Get("x-api-key") != testKey || r.Header.Get("anthropic-version") == "" || r.Header.Get("Authorization") != "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"claude-b","type":"model"},{"id":"claude-a","type":"model"}],"has_more":false}`))
	}))
	defer srv.Close()
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL, "key": testKey, "api": "anthropic"}))
	if code != 0 || !strings.Contains(out, `"ids":["claude-a","claude-b"]`) || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
}

func TestListModelsGeminiShape(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1beta/models" || r.Header.Get("x-goog-api-key") != testKey || strings.Contains(r.URL.RawQuery, testKey) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write([]byte(`{"models":[{"name":"models/gemini-x","supportedGenerationMethods":["generateContent","countTokens"]},{"name":"models/embedding-1","supportedGenerationMethods":["embedContent"]}]}`))
	}))
	defer srv.Close()
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL, "key": testKey, "api": "google"}))
	if code != 0 || !strings.Contains(out, `"ids":["gemini-x"]`) {
		t.Fatalf("code %d %s", code, out)
	}
}

func TestTestRequestEachAPI(t *testing.T) {
	type seen struct{ path, auth, body string }
	var got []seen
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = append(got, seen{r.URL.Path, r.Header.Get("Authorization") + r.Header.Get("x-api-key") + r.Header.Get("x-goog-api-key"), string(b)})
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	for _, api := range []string{"openai", "anthropic", "google"} {
		code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL + "/v1", "key": testKey, "api": api, "request": "m-1"}))
		if code != 0 || !strings.Contains(out, `"event":"answered"`) || strings.Contains(out, testKey) {
			t.Fatalf("%s: code %d %s", api, code, out)
		}
	}
	want := []string{"/v1/chat/completions", "/v1/v1/messages", "/v1/v1beta/models/m-1:generateContent"}
	for i, s := range got {
		if s.path != want[i] || !strings.Contains(s.auth, testKey) {
			t.Errorf("request %d: %+v", i, s)
		}
		if !strings.Contains(s.body, `"max_tokens":1`) && !strings.Contains(s.body, `"maxOutputTokens":1`) {
			t.Errorf("request %d asks for more than one token: %s", i, s.body)
		}
	}
	// A model name that would leave the path, and a Gemini name with "/", are refused before any request.
	for _, line := range []map[string]any{
		{"baseUrl": srv.URL, "request": "../admin"},
		{"baseUrl": srv.URL, "api": "google", "request": "a/b"},
		{"baseUrl": srv.URL, "request": "has space"},
	} {
		if code, out := runList(t, listLine(t, line)); code != 1 || !strings.Contains(out, `"error"`) {
			t.Errorf("%v: code %d %s", line, code, out)
		}
	}
	if len(got) != 3 {
		t.Errorf("refused names reached the server: %d requests", len(got))
	}
}

func TestErrorsInWordsWithoutTheKey(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"Incorrect API key provided: ` + testKey + `"}}`))
		case "/v1/chat/completions":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"message":"The model m-x does not exist"}}`))
		default:
			w.WriteHeader(http.StatusTooManyRequests)
		}
	}))
	defer srv.Close()
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL + "/v1", "key": testKey}))
	if code != 1 || !strings.Contains(out, "401 Unauthorized: the key was refused (Incorrect API key provided: [key])") || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
	_, out = runList(t, listLine(t, map[string]any{"baseUrl": srv.URL + "/v1", "key": testKey, "request": "m-x"}))
	if !strings.Contains(out, "404 Not Found: not found at this address (The model m-x does not exist)") {
		t.Fatalf("%s", out)
	}
	_, out = runList(t, listLine(t, map[string]any{"baseUrl": srv.URL + "/other"}))
	if !strings.Contains(out, "429 Too Many Requests: rate limited or out of credit") {
		t.Fatalf("%s", out)
	}
	if _, out = runList(t, listLine(t, map[string]any{"baseUrl": srv.URL, "api": "cohere"})); !strings.Contains(out, "unknown list API") {
		t.Fatalf("%s", out)
	}
}

func TestDiscoveryTimeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)
	start := time.Now()
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL + "/v1", "timeoutMs": 300}))
	if code != 1 || !strings.Contains(out, "no answer within 300 ms") || time.Since(start) > 2*time.Second {
		t.Fatalf("code %d after %s: %s", code, time.Since(start), out)
	}
	// Nothing listens: refused at once, in words.
	code, out = runList(t, listLine(t, map[string]any{"baseUrl": "http://127.0.0.1:1/v1", "timeoutMs": 500}))
	if code != 1 || !strings.Contains(out, "could not reach") {
		t.Fatalf("code %d %s", code, out)
	}
}

func TestCloudCredentials(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config")
	_ = os.WriteFile(cfg, []byte("[default]\nregion = us-east-1\n[profile work]\nsso_session = x\n"), 0o600)
	t.Setenv("AWS_CONFIG_FILE", cfg)
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", filepath.Join(dir, "missing"))
	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("AWS_PROFILE", "")
	for _, c := range []struct {
		profile string
		found   bool
		has     string
	}{{"work", true, "the profile work in"}, {"", true, "the profile default in"}, {"other", false, "no profile other"}} {
		code, out := runList(t, listLine(t, map[string]any{"credentials": "aws", "profile": c.profile}))
		if code != 0 || !strings.Contains(out, `"found":`+map[bool]string{true: "true", false: "false"}[c.found]) || !strings.Contains(out, c.has) {
			t.Errorf("%q: code %d %s", c.profile, code, out)
		}
	}
	if code, out := runList(t, listLine(t, map[string]any{"credentials": "aws", "profile": "a b"})); code != 1 || !strings.Contains(out, "invalid profile") {
		t.Errorf("code %d %s", code, out)
	}
	// The key itself is never read or shown.
	t.Setenv("AWS_ACCESS_KEY_ID", "AKIA-not-shown")
	if _, out := runList(t, listLine(t, map[string]any{"credentials": "aws"})); !strings.Contains(out, "AWS_ACCESS_KEY_ID in the environment") || strings.Contains(out, "AKIA-not-shown") {
		t.Errorf("%s", out)
	}

	gdir := filepath.Join(dir, "gcloud")
	t.Setenv("GOOGLE_APPLICATION_CREDENTIALS", "")
	t.Setenv("CLOUDSDK_CONFIG", gdir)
	if _, out := runList(t, listLine(t, map[string]any{"credentials": "gcp"})); !strings.Contains(out, `"found":false`) || !strings.Contains(out, "gcloud auth application-default login") {
		t.Errorf("%s", out)
	}
	_ = os.MkdirAll(gdir, 0o700)
	_ = os.WriteFile(filepath.Join(gdir, "application_default_credentials.json"), []byte(`{"secret":"no"}`), 0o600)
	if _, out := runList(t, listLine(t, map[string]any{"credentials": "gcp"})); !strings.Contains(out, `"found":true`) || strings.Contains(out, "secret") {
		t.Errorf("%s", out)
	}
	// Windows keeps the gcloud folder in %APPDATA%.
	t.Setenv("CLOUDSDK_CONFIG", "")
	t.Setenv("APPDATA", dir)
	old := runtimeGOOS
	runtimeGOOS = "windows"
	defer func() { runtimeGOOS = old }()
	if _, out := runList(t, listLine(t, map[string]any{"credentials": "gcp"})); !strings.Contains(out, `"found":true`) {
		t.Errorf("windows: %s", out)
	}
	if code, out := runList(t, listLine(t, map[string]any{"credentials": "azure"})); code != 1 || !strings.Contains(out, "unknown credentials kind") {
		t.Errorf("code %d %s", code, out)
	}
}

func TestKeyFromTheEnvironmentWhenNotSaved(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+testKey {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"m1"}]}`))
	}))
	defer srv.Close()
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_ENV_KEY", testKey)
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL, "keyVar": "DOCKER_AGENT_DESKTOP_TEST_ENV_KEY", "envFile": writeEnv(t)}))
	if code != 0 || !strings.Contains(out, `"m1"`) || strings.Contains(out, testKey) {
		t.Fatalf("code %d %s", code, out)
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_ENV_KEY", "")
	if code, out := runList(t, listLine(t, map[string]any{"baseUrl": srv.URL, "keyVar": "DOCKER_AGENT_DESKTOP_TEST_ENV_KEY", "envFile": ""})); code != 1 || !strings.Contains(out, "no saved key DOCKER_AGENT_DESKTOP_TEST_ENV_KEY") {
		t.Fatalf("code %d %s", code, out)
	}
}

// GUI finding (milestone 23): testing a provider with no key at all said "the key file could not be
// read"; without the file it is "no saved key NAME".
func TestNoKeyFileSaysNoSavedKey(t *testing.T) {
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_ABSENT_KEY", "")
	code, out := runList(t, listLine(t, map[string]any{"baseUrl": "http://127.0.0.1:1/v1", "keyVar": "DOCKER_AGENT_DESKTOP_TEST_ABSENT_KEY", "envFile": filepath.Join(t.TempDir(), ".env")}))
	if code != 1 || !strings.Contains(out, "no saved key DOCKER_AGENT_DESKTOP_TEST_ABSENT_KEY") {
		t.Fatalf("code %d %s", code, out)
	}
}
