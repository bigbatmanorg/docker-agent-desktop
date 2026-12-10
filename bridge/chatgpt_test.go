package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func fakeJWT(claims map[string]any) string {
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`))
	p, _ := json.Marshal(claims)
	return h + "." + base64.RawURLEncoding.EncodeToString(p) + ".sig"
}

// fakeAuth is a stand-in for auth.openai.com's token endpoint.
type fakeAuth struct {
	mu   sync.Mutex
	form url.Values
	code int
}

func (f *fakeAuth) start(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/token" {
			http.NotFound(w, r)
			return
		}
		_ = r.ParseForm()
		f.mu.Lock()
		f.form = r.PostForm
		code := f.code
		f.mu.Unlock()
		if code != 0 {
			http.Error(w, `{"error":"invalid_grant","code_echo":"`+r.PostForm.Get("code")+`"}`, code)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token":  fakeJWT(map[string]any{"exp": time.Now().Add(time.Hour).Unix(), chatgptAuthClaim: map[string]any{"chatgpt_account_id": "acc-1"}}),
			"refresh_token": "refresh-secret",
			"id_token":      fakeJWT(map[string]any{"email": "user@example.com", chatgptAuthClaim: map[string]any{"chatgpt_plan_type": "plus"}}),
			"expires_in":    3600,
		})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func freeAddr(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	a := l.Addr().String()
	_ = l.Close()
	return a
}

// withChatGPTTest points the sign-in at srv and a free callback port; the "browser" follows the
// authorization URL by calling the callback with the given query.
func withChatGPTTest(t *testing.T, srv *httptest.Server, answer func(authURL string) url.Values) {
	oldBase, oldAddr, oldOpen := chatgptAuthBase, chatgptCallbackAddr, chatgptOpenBrowser
	chatgptAuthBase = srv.URL
	chatgptCallbackAddr = freeAddr(t)
	chatgptOpenBrowser = func(u string) error {
		go func() {
			au, _ := url.Parse(u)
			q := answer(u)
			resp, err := http.Get(au.Query().Get("redirect_uri") + "?" + q.Encode())
			if err == nil {
				resp.Body.Close()
			}
		}()
		return nil
	}
	t.Cleanup(func() { chatgptAuthBase, chatgptCallbackAddr, chatgptOpenBrowser = oldBase, oldAddr, oldOpen })
}

func runChatGPTLine(t *testing.T, line string) (int, []map[string]any, string) {
	t.Helper()
	var out bytes.Buffer
	code := runChatGPT(strings.NewReader(line+"\n"), newEmitter(&out))
	var evs []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		var m map[string]any
		if json.Unmarshal([]byte(l), &m) == nil {
			evs = append(evs, m)
		}
	}
	return code, evs, out.String()
}

func reqLine(action, dir string) string {
	b, _ := json.Marshal(map[string]string{"action": action, "configDir": dir})
	return string(b)
}

func TestChatGPTLoginWritesUpstreamFile(t *testing.T) {
	fa := &fakeAuth{}
	srv := fa.start(t)
	withChatGPTTest(t, srv, func(u string) url.Values {
		au, _ := url.Parse(u)
		return url.Values{"code": {"the-code"}, "state": {au.Query().Get("state")}}
	})
	dir := t.TempDir()
	code, evs, raw := runChatGPTLine(t, reqLine("login", dir))
	if code != 0 {
		t.Fatalf("login failed: %s", raw)
	}
	if evs[0]["event"] != "url" || !strings.HasPrefix(evs[0]["url"].(string), srv.URL+"/oauth/authorize?") {
		t.Fatalf("first event should be the authorization url: %v", evs[0])
	}
	au, _ := url.Parse(evs[0]["url"].(string))
	q := au.Query()
	for k, want := range map[string]string{"client_id": chatgptClientID, "code_challenge_method": "S256", "originator": "codex_cli_rs", "response_type": "code", "scope": "openid profile email offline_access"} {
		if q.Get(k) != want {
			t.Errorf("%s = %q, want %q", k, q.Get(k), want)
		}
	}
	last := evs[len(evs)-1]
	if last["event"] != "done" || last["email"] != "user@example.com" || last["plan"] != "plus" {
		t.Fatalf("done event: %v", last)
	}
	if strings.Contains(raw, "refresh-secret") || strings.Contains(raw, "the-code") {
		t.Fatal("a secret reached the output")
	}
	// The token request carried the PKCE verifier that matches the challenge.
	if pkceChallenge(fa.form.Get("code_verifier")) != q.Get("code_challenge") || fa.form.Get("code") != "the-code" {
		t.Fatalf("token request: %v", fa.form)
	}
	data, err := os.ReadFile(filepath.Join(dir, chatgptAuthFile))
	if err != nil {
		t.Fatal(err)
	}
	// Field names as upstream pkg/chatgpt Credentials (docker-agent reads this file).
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"access_token", "refresh_token", "id_token", "account_id", "email", "plan", "expires_at", "last_refresh"} {
		if _, ok := m[k]; !ok {
			t.Errorf("field %s missing in %s", k, data)
		}
	}
	if m["account_id"] != "acc-1" || m["refresh_token"] != "refresh-secret" {
		t.Errorf("file content: %s", data)
	}
	if _, err := time.Parse(time.RFC3339Nano, m["expires_at"].(string)); err != nil {
		t.Errorf("expires_at: %v", err)
	}
	if runtime.GOOS != "windows" {
		if st, _ := os.Stat(filepath.Join(dir, chatgptAuthFile)); st.Mode().Perm() != 0o600 {
			t.Errorf("mode %v", st.Mode().Perm())
		}
	}

	// status shows who is signed in, never a token.
	code, evs, raw = runChatGPTLine(t, reqLine("status", dir))
	if code != 0 || evs[0]["signedIn"] != true || evs[0]["email"] != "user@example.com" || evs[0]["expiresAt"] == nil {
		t.Fatalf("status: %s", raw)
	}
	if strings.Contains(raw, "refresh-secret") || strings.Contains(raw, "token\"") {
		t.Fatalf("status leaks: %s", raw)
	}

	// logout removes the file; a second logout is fine.
	if code, evs, _ = runChatGPTLine(t, reqLine("logout", dir)); code != 0 || evs[0]["removed"] != true {
		t.Fatalf("logout: %v", evs)
	}
	if _, err := os.Stat(filepath.Join(dir, chatgptAuthFile)); !os.IsNotExist(err) {
		t.Fatal("file still there")
	}
	if code, evs, _ = runChatGPTLine(t, reqLine("logout", dir)); code != 0 || evs[0]["removed"] != false {
		t.Fatalf("second logout: %v", evs)
	}
	if code, evs, _ = runChatGPTLine(t, reqLine("status", dir)); code != 0 || evs[0]["signedIn"] != false {
		t.Fatalf("status after logout: %v", evs)
	}
}

func TestChatGPTStrayCallbackDoesNotEndSignIn(t *testing.T) {
	fa := &fakeAuth{}
	srv := fa.start(t)
	withChatGPTTest(t, srv, func(u string) url.Values {
		au, _ := url.Parse(u)
		cb := au.Query().Get("redirect_uri")
		// A request with a wrong state first: must be refused without ending the flow.
		if resp, err := http.Get(cb + "?code=evil&state=wrong"); err == nil {
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("stray callback answered %d", resp.StatusCode)
			}
			resp.Body.Close()
		}
		return url.Values{"code": {"good"}, "state": {au.Query().Get("state")}}
	})
	dir := t.TempDir()
	if code, _, raw := runChatGPTLine(t, reqLine("login", dir)); code != 0 {
		t.Fatalf("login failed: %s", raw)
	}
	if fa.form.Get("code") != "good" {
		t.Fatalf("exchanged %q", fa.form.Get("code"))
	}
}

func TestChatGPTRefusedCodeHidesBody(t *testing.T) {
	fa := &fakeAuth{code: http.StatusBadRequest}
	srv := fa.start(t)
	withChatGPTTest(t, srv, func(u string) url.Values {
		au, _ := url.Parse(u)
		return url.Values{"code": {"secret-code"}, "state": {au.Query().Get("state")}}
	})
	dir := t.TempDir()
	code, _, raw := runChatGPTLine(t, reqLine("login", dir))
	if code != 1 || !strings.Contains(raw, "HTTP 400") || strings.Contains(raw, "secret-code") {
		t.Fatalf("got %d %s", code, raw)
	}
	if _, err := os.Stat(filepath.Join(dir, chatgptAuthFile)); !os.IsNotExist(err) {
		t.Fatal("a file was written")
	}
}

func TestChatGPTProviderError(t *testing.T) {
	srv := (&fakeAuth{}).start(t)
	withChatGPTTest(t, srv, func(u string) url.Values {
		au, _ := url.Parse(u)
		return url.Values{"error": {"access_denied"}, "state": {au.Query().Get("state")}}
	})
	code, _, raw := runChatGPTLine(t, reqLine("login", t.TempDir()))
	if code != 1 || !strings.Contains(raw, "access_denied") {
		t.Fatalf("got %d %s", code, raw)
	}
}

func TestChatGPTPortInUse(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	old := chatgptCallbackAddr
	chatgptCallbackAddr = l.Addr().String()
	t.Cleanup(func() { chatgptCallbackAddr = old })
	code, _, raw := runChatGPTLine(t, reqLine("login", t.TempDir()))
	if code != 1 || !strings.Contains(raw, "in use") {
		t.Fatalf("got %d %s", code, raw)
	}
}

func TestChatGPTTimeout(t *testing.T) {
	srv := (&fakeAuth{}).start(t)
	oldLimit, oldOpen, oldAddr, oldBase := chatgptLoginLimit, chatgptOpenBrowser, chatgptCallbackAddr, chatgptAuthBase
	chatgptLoginLimit, chatgptOpenBrowser, chatgptCallbackAddr, chatgptAuthBase = 200*time.Millisecond, func(string) error { return nil }, freeAddr(t), srv.URL
	t.Cleanup(func() {
		chatgptLoginLimit, chatgptOpenBrowser, chatgptCallbackAddr, chatgptAuthBase = oldLimit, oldOpen, oldAddr, oldBase
	})
	code, _, raw := runChatGPTLine(t, reqLine("login", t.TempDir()))
	if code != 1 || !strings.Contains(raw, "not completed") {
		t.Fatalf("got %d %s", code, raw)
	}
}

func TestChatGPTRequestChecks(t *testing.T) {
	for _, line := range []string{reqLine("status", "relative/dir"), reqLine("delete", t.TempDir()), "not json"} {
		if code, _, raw := runChatGPTLine(t, line); code != 1 {
			t.Errorf("%s: got %d %s", line, code, raw)
		}
	}
	// A damaged file is reported, not treated as signed out.
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, chatgptAuthFile), []byte("{"), 0o600)
	if code, _, raw := runChatGPTLine(t, reqLine("status", dir)); code != 1 || !strings.Contains(raw, "damaged") {
		t.Errorf("damaged: %d %s", code, raw)
	}
}

func TestChatGPTTestOverridesOnlyLoopback(t *testing.T) {
	oldBase, oldAddr := chatgptAuthBase, chatgptCallbackAddr
	t.Cleanup(func() { chatgptAuthBase, chatgptCallbackAddr = oldBase, oldAddr })
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL", "https://evil.example.com")
	if err := chatgptTestOverrides(); err == nil {
		t.Fatal("remote auth url accepted")
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL", "http://127.0.0.1:9/")
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK", "0.0.0.0:1455")
	if err := chatgptTestOverrides(); err == nil {
		t.Fatal("non-loopback callback accepted")
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK", "127.0.0.1:1")
	if err := chatgptTestOverrides(); err != nil || chatgptAuthBase != "http://127.0.0.1:9" {
		t.Fatalf("%v %s", err, chatgptAuthBase)
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL", "")
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK", "")
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_BROWSER", "fetch")
	if err := chatgptTestOverrides(); err == nil {
		t.Fatal("fetch browser accepted without a fake auth server")
	}
}

// writeSignIn stores a sign-in for account acc-1 that expires at exp.
func writeSignIn(t *testing.T, dir string, exp time.Time) string {
	t.Helper()
	token := fakeJWT(map[string]any{"exp": exp.Unix(), chatgptAuthClaim: map[string]any{"chatgpt_account_id": "acc-1"}})
	data, _ := json.Marshal(chatgptCredentials{AccessToken: token, RefreshToken: "refresh-secret", AccountID: "acc-1", ExpiresAt: exp})
	if err := os.WriteFile(filepath.Join(dir, chatgptAuthFile), data, 0o600); err != nil {
		t.Fatal(err)
	}
	return token
}

// withCodex points the model list at a fake Codex backend.
func withCodex(t *testing.T, h http.HandlerFunc) {
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	old := chatgptCodexBase
	chatgptCodexBase = srv.URL
	t.Cleanup(func() { chatgptCodexBase = old })
}

func TestChatGPTModelsListsWhatCodexShows(t *testing.T) {
	dir := t.TempDir()
	token := writeSignIn(t, dir, time.Now().Add(time.Hour))
	var seen *http.Request
	withCodex(t, func(w http.ResponseWriter, r *http.Request) {
		seen = r
		_, _ = w.Write([]byte(`{"models":[
			{"slug":"gpt-5.6-luna","display_name":"GPT-5.6 Luna","visibility":"list","priority":3},
			{"slug":"internal","display_name":"Hidden","visibility":"hide","priority":0},
			{"slug":"gpt-5.6-sol","display_name":"GPT-5.6 Sol","visibility":"list","priority":1,"extra":{"x":1}},
			{"slug":"","visibility":"list","priority":2}
		]}`))
	})
	code, evs, raw := runChatGPTLine(t, reqLine("models", dir))
	if code != 0 {
		t.Fatalf("exit %d: %s", code, raw)
	}
	if seen.URL.Path != "/models" || seen.URL.Query().Get("client_version") != chatgptClientVersion {
		t.Fatalf("request %s", seen.URL)
	}
	if seen.Header.Get("Authorization") != "Bearer "+token || seen.Header.Get("chatgpt-account-id") != "acc-1" || seen.Header.Get("originator") != "codex_cli_rs" {
		t.Fatalf("headers %v", seen.Header)
	}
	got, _ := json.Marshal(evs[len(evs)-1]["models"])
	if string(got) != `[{"id":"gpt-5.6-sol","name":"GPT-5.6 Sol"},{"id":"gpt-5.6-luna","name":"GPT-5.6 Luna"}]` {
		t.Fatalf("models %s", got)
	}
	if strings.Contains(raw, token) || strings.Contains(raw, "refresh-secret") {
		t.Fatal("a token reached the output")
	}
}

func TestChatGPTModelsWithoutListedModelsReturnsAll(t *testing.T) {
	dir := t.TempDir()
	writeSignIn(t, dir, time.Now().Add(time.Hour))
	withCodex(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"models":[{"slug":"b","priority":2},{"slug":"a","priority":1}]}`))
	})
	_, evs, raw := runChatGPTLine(t, reqLine("models", dir))
	got, _ := json.Marshal(evs[len(evs)-1]["models"])
	if string(got) != `[{"id":"a"},{"id":"b"}]` {
		t.Fatalf("models %s (%s)", got, raw)
	}
}

func TestChatGPTModelsErrors(t *testing.T) {
	dir := t.TempDir()
	// Not signed in.
	if code, _, raw := runChatGPTLine(t, reqLine("models", dir)); code == 0 || !strings.Contains(raw, "not signed in") {
		t.Fatalf("no sign-in: %d %s", code, raw)
	}
	// Expired: no request, docker-agent refreshes on the next chat request.
	writeSignIn(t, dir, time.Now().Add(2*time.Minute))
	called := false
	status := http.StatusUnauthorized
	withCodex(t, func(w http.ResponseWriter, r *http.Request) {
		called = true
		http.Error(w, `{"detail":"secret-body"}`, status)
	})
	code, evs, raw := runChatGPTLine(t, reqLine("models", dir))
	if code != 0 || evs[0]["expired"] != true || called {
		t.Fatalf("expired: %d %s called=%v", code, raw, called)
	}
	// Refused: the status is shown, the body is not.
	writeSignIn(t, dir, time.Now().Add(time.Hour))
	if code, _, raw := runChatGPTLine(t, reqLine("models", dir)); code == 0 || !strings.Contains(raw, "sign in again") || strings.Contains(raw, "secret-body") {
		t.Fatalf("401: %d %s", code, raw)
	}
	status = http.StatusForbidden
	if code, _, raw := runChatGPTLine(t, reqLine("models", dir)); code == 0 || !strings.Contains(raw, "HTTP 403") || strings.Contains(raw, "secret-body") {
		t.Fatalf("403: %d %s", code, raw)
	}
}

func TestChatGPTCodexOverrideOnlyLoopback(t *testing.T) {
	old := chatgptCodexBase
	t.Cleanup(func() { chatgptCodexBase = old })
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CODEX_URL", "https://chatgpt.example.com")
	if err := chatgptTestOverrides(); err == nil {
		t.Fatal("remote codex url accepted")
	}
	t.Setenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CODEX_URL", "http://127.0.0.1:9/")
	if err := chatgptTestOverrides(); err != nil || chatgptCodexBase != "http://127.0.0.1:9" {
		t.Fatalf("%v %s", err, chatgptCodexBase)
	}
}
