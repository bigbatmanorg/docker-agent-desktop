package main

// `docker-agent-desktop-bridge chatgpt`: "Sign in with ChatGPT" for docker-agent's `chatgpt` provider (roadmap
// milestone 15, docs/ARCHITECTURE.md).
//
// docker-agent reads the login from <config dir>/chatgpt-auth.json and refreshes it by itself
// (pkg/environment/chatgpt.go), but only its interactive `setup` wizard can create the file, and
// that wizard refuses to run without a terminal. This file ports the sign-in of
// docker/docker-agent v1.168.1 pkg/chatgpt (login.go, the claims part of token.go and the file
// layout of chatgpt.go), Copyright Docker, Inc., Apache License 2.0, to the standard library, so
// the file it writes is the one docker-agent expects. Like upstream it uses OpenAI's public Codex
// CLI client and its fixed callback on port 1455.
//
// No token is ever printed, logged or returned: only email, plan and expiry leave this process.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	chatgptAuthFile     = "chatgpt-auth.json"
	chatgptClientID     = "app_EMoamEEZ73f0CkXaXp7hrann" // OpenAI's public Codex CLI client (not a secret)
	chatgptOriginator   = "codex_cli_rs"
	chatgptCallbackPath = "/auth/callback"
	chatgptAuthClaim    = "https://api.openai.com/auth"
	// chatgptClientVersion is sent as Codex CLI sends its own version when it lists models; the
	// backend may leave out models that need a newer client. Codex CLI 0.174.0, 2026-12-04.
	chatgptClientVersion = "0.174.0"
)

var (
	chatgptAuthBase     = "https://auth.openai.com"
	chatgptCallbackAddr = "127.0.0.1:1455"
	chatgptCodexBase    = "https://chatgpt.com/backend-api/codex"
	chatgptLoginLimit   = 10 * time.Minute
	chatgptOpenBrowser  = func(u string) error { return openWithSystem(u) }
)

// chatgptCredentials has the field names and JSON layout of upstream pkg/chatgpt Credentials.
type chatgptCredentials struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token,omitempty"`
	IDToken      string    `json:"id_token,omitempty"`
	AccountID    string    `json:"account_id,omitempty"`
	Email        string    `json:"email,omitempty"`
	Plan         string    `json:"plan,omitempty"`
	ExpiresAt    time.Time `json:"expires_at,omitzero"`
	LastRefresh  time.Time `json:"last_refresh,omitzero"`
}

// chatgptTestOverrides lets the integration tests point the sign-in at a fake server. Only
// loopback addresses are accepted, so the variables cannot send a sign-in anywhere else.
func chatgptTestOverrides() error {
	if v := os.Getenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL"); v != "" {
		u, err := url.Parse(v)
		if err != nil || u.Scheme != "http" || !isLoopbackHost(u.Hostname()) {
			return errors.New("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL must be an http address on 127.0.0.1")
		}
		chatgptAuthBase = strings.TrimRight(v, "/")
	}
	if v := os.Getenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CODEX_URL"); v != "" {
		u, err := url.Parse(v)
		if err != nil || u.Scheme != "http" || !isLoopbackHost(u.Hostname()) {
			return errors.New("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CODEX_URL must be an http address on 127.0.0.1")
		}
		chatgptCodexBase = strings.TrimRight(v, "/")
	}
	if v := os.Getenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK"); v != "" {
		host, _, err := net.SplitHostPort(v)
		if err != nil || !isLoopbackHost(host) {
			return errors.New("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_CALLBACK must be 127.0.0.1:<port>")
		}
		chatgptCallbackAddr = v
	}
	// The "browser" of the tests follows the sign-in address itself: the fake server answers with
	// a redirect to the callback. Only together with a fake (loopback) auth server.
	if os.Getenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_BROWSER") == "fetch" {
		if os.Getenv("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL") == "" {
			return errors.New("DOCKER_AGENT_DESKTOP_TEST_CHATGPT_BROWSER needs DOCKER_AGENT_DESKTOP_TEST_CHATGPT_AUTH_URL")
		}
		chatgptOpenBrowser = func(u string) error {
			go func() {
				if resp, err := http.Get(u); err == nil {
					resp.Body.Close()
				}
			}()
			return nil
		}
	}
	return nil
}

func isLoopbackHost(h string) bool {
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// runChatGPT implements `docker-agent-desktop-bridge chatgpt`: one JSON line {"action","configDir"}.
//   - "status": {"event":"done","signedIn":bool,"email","plan","expiresAt"};
//   - "login": prints {"event":"url","url":…} (the browser is opened too), waits for the sign-in
//     (10 minutes at most), writes the file, then {"event":"done","email","plan"};
//   - "logout": deletes the file, {"event":"done","removed":bool};
//   - "models": the models the Codex backend offers this account, as Codex CLI lists them:
//     {"event":"done","models":[{"id","name"}]} in Codex's order, or {"event":"done","expired":true}
//     when the access token has expired (docker-agent refreshes it on the next chat request; the
//     bridge does not, so two processes never spend the same refresh token).
func runChatGPT(stdin io.Reader, out *emitter) int {
	var req struct {
		Action    string `json:"action"`
		ConfigDir string `json:"configDir"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("chatgpt: %v", err)
	}
	if !filepath.IsAbs(req.ConfigDir) {
		return out.fail("chatgpt: configDir must be an absolute path")
	}
	if err := chatgptTestOverrides(); err != nil {
		return out.fail("chatgpt: %v", err)
	}
	path := filepath.Join(req.ConfigDir, chatgptAuthFile)
	switch req.Action {
	case "status":
		creds, err := loadChatGPT(path)
		if err != nil {
			return out.fail("chatgpt: %v", err)
		}
		ev := map[string]any{"event": "done", "signedIn": creds != nil}
		if creds != nil {
			ev["email"], ev["plan"] = creds.Email, creds.Plan
			if !creds.ExpiresAt.IsZero() {
				ev["expiresAt"] = creds.ExpiresAt.UTC().Format(time.RFC3339)
			}
		}
		out.emit(ev)
		return 0
	case "models":
		creds, err := loadChatGPT(path)
		if err != nil {
			return out.fail("chatgpt: %v", err)
		}
		if creds == nil {
			return out.fail("chatgpt: not signed in with a ChatGPT account")
		}
		if !creds.ExpiresAt.IsZero() && time.Now().Add(5*time.Minute).After(creds.ExpiresAt) {
			out.emit(map[string]any{"event": "done", "expired": true})
			return 0
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		models, err := chatgptModels(ctx, creds)
		if err != nil {
			return out.fail("chatgpt: %v", err)
		}
		out.emit(map[string]any{"event": "done", "models": models})
		return 0
	case "logout":
		err := os.Remove(path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return out.fail("chatgpt: removing the sign-in: %v", err)
		}
		out.emit(map[string]any{"event": "done", "removed": err == nil})
		return 0
	case "login":
		ctx, cancel := context.WithTimeout(context.Background(), chatgptLoginLimit)
		defer cancel()
		creds, err := chatgptLogin(ctx, func(u string) {
			out.emit(map[string]any{"event": "url", "url": u})
		})
		if err != nil {
			return out.fail("chatgpt: %v", err)
		}
		data, err := json.MarshalIndent(creds, "", "  ")
		if err != nil {
			return out.fail("chatgpt: %v", err)
		}
		if err := writePrivate(path, data); err != nil {
			return out.fail("chatgpt: saving the sign-in: %v", err)
		}
		out.emit(map[string]any{"event": "done", "email": creds.Email, "plan": creds.Plan})
		return 0
	default:
		return out.fail("chatgpt: unknown action %q (status, login, logout or models)", req.Action)
	}
}

type chatgptModel struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// chatgptModels asks the Codex backend which models this account may use: GET <base>/models with
// the headers docker-agent sends on a chat request (openai/codex codex-api endpoint/models.rs,
// docker-agent pkg/model/provider/openai/chatgpt.go). Models Codex CLI shows in its picker
// (visibility "list") come first, ordered by priority as Codex orders them; if the backend marks
// none, every model is returned. The response body is never shown: it is not needed for an error.
func chatgptModels(ctx context.Context, creds *chatgptCredentials) ([]chatgptModel, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, chatgptCodexBase+"/models?client_version="+url.QueryEscape(chatgptClientVersion), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+creds.AccessToken)
	account := jwtClaims(creds.AccessToken).accountID
	if account == "" {
		account = creds.AccountID
	}
	if account != "" {
		req.Header.Set("chatgpt-account-id", account)
	}
	req.Header.Set("originator", chatgptOriginator)
	req.Header.Set("Accept", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("listing the models: %v", errors.Unwrap(err))
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return nil, errors.New("ChatGPT did not accept the sign-in (HTTP 401); sign in again")
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("ChatGPT refused the model list (HTTP %d)", resp.StatusCode)
	}
	var body struct {
		Models []struct {
			Slug        string `json:"slug"`
			DisplayName string `json:"display_name"`
			Visibility  string `json:"visibility"`
			Priority    int    `json:"priority"`
		} `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&body); err != nil {
		return nil, errors.New("the model list from ChatGPT could not be read")
	}
	all := body.Models[:0:0]
	for _, m := range body.Models {
		if m.Slug != "" {
			all = append(all, m)
		}
	}
	shown := all[:0:0]
	for _, m := range all {
		if m.Visibility == "list" {
			shown = append(shown, m)
		}
	}
	if len(shown) == 0 {
		shown = all
	}
	sort.SliceStable(shown, func(i, j int) bool { return shown[i].Priority < shown[j].Priority })
	out := make([]chatgptModel, 0, len(shown))
	for _, m := range shown {
		out = append(out, chatgptModel{ID: m.Slug, Name: m.DisplayName})
	}
	return out, nil
}

// loadChatGPT returns the stored sign-in, nil when there is none (as upstream: no file or no
// access token).
func loadChatGPT(path string) (*chatgptCredentials, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the sign-in: %v", err)
	}
	var c chatgptCredentials
	if err := json.Unmarshal(data, &c); err != nil {
		return nil, errors.New("the stored ChatGPT sign-in is damaged; sign in again")
	}
	if c.AccessToken == "" {
		return nil, nil
	}
	return &c, nil
}

// chatgptLogin runs the authorization-code + PKCE flow and returns the credentials.
func chatgptLogin(ctx context.Context, showURL func(string)) (*chatgptCredentials, error) {
	verifier, err := randomHex(32)
	if err != nil {
		return nil, err
	}
	state, err := randomHex(32)
	if err != nil {
		return nil, err
	}
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", chatgptCallbackAddr)
	if err != nil {
		return nil, fmt.Errorf("port %s is in use: another ChatGPT sign-in (Docker Agent, Codex CLI or docker-agent) is running; finish or close it and try again", strings.TrimPrefix(chatgptCallbackAddr, "127.0.0.1:"))
	}
	redirectURI := "http://localhost:1455" + chatgptCallbackPath
	if chatgptCallbackAddr != "127.0.0.1:1455" {
		redirectURI = "http://" + listener.Addr().String() + chatgptCallbackPath
	}

	type outcome struct {
		creds *chatgptCredentials
		err   error
	}
	done := make(chan outcome, 1)
	report := func(c *chatgptCredentials, err error) bool {
		select {
		case done <- outcome{c, err}:
			return true
		default:
			return false
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc(chatgptCallbackPath, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if subtle.ConstantTimeCompare([]byte(q.Get("state")), []byte(state)) != 1 {
			// Not our sign-in: answer without ending the flow, so a stray request cannot cancel it.
			callbackPage(w, http.StatusBadRequest, "Sign-in failed", "This sign-in link does not belong to the running sign-in.")
			return
		}
		if e := q.Get("error"); e != "" {
			callbackPage(w, http.StatusBadRequest, "Sign-in failed", e)
			report(nil, fmt.Errorf("ChatGPT refused the sign-in: %s", shorten(e+" "+q.Get("error_description"), 300)))
			return
		}
		code := q.Get("code")
		if code == "" {
			callbackPage(w, http.StatusBadRequest, "Sign-in failed", "No authorization code was received.")
			report(nil, errors.New("no authorization code in the callback"))
			return
		}
		creds, err := chatgptExchange(r.Context(), code, verifier, redirectURI)
		if err != nil {
			callbackPage(w, http.StatusInternalServerError, "Sign-in failed", "Return to Docker Agent and try again.")
			report(nil, err)
			return
		}
		callbackPage(w, http.StatusOK, "Signed in to ChatGPT", "You can close this tab and return to Docker Agent.")
		report(creds, nil)
	})
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			report(nil, fmt.Errorf("callback server failed: %v", err))
		}
	}()
	defer func() {
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(sctx)
	}()

	authURL := chatgptAuthorizeURL(redirectURI, state, pkceChallenge(verifier))
	showURL(authURL)
	_ = chatgptOpenBrowser(authURL) // the window shows the address too
	select {
	case o := <-done:
		return o.creds, o.err
	case <-ctx.Done():
		return nil, fmt.Errorf("the sign-in was not completed within %d minutes", int(chatgptLoginLimit/time.Minute))
	}
}

func chatgptAuthorizeURL(redirectURI, state, challenge string) string {
	q := url.Values{
		"response_type":              {"code"},
		"client_id":                  {chatgptClientID},
		"redirect_uri":               {redirectURI},
		"scope":                      {"openid profile email offline_access"},
		"code_challenge":             {challenge},
		"code_challenge_method":      {"S256"},
		"state":                      {state},
		"id_token_add_organizations": {"true"},
		"codex_cli_simplified_flow":  {"true"},
		"originator":                 {chatgptOriginator},
	}
	return chatgptAuthBase + "/oauth/authorize?" + q.Encode()
}

func chatgptExchange(ctx context.Context, code, verifier, redirectURI string) (*chatgptCredentials, error) {
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {redirectURI},
		"client_id":     {chatgptClientID},
		"code_verifier": {verifier},
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, chatgptAuthBase+"/oauth/token", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach the ChatGPT sign-in service: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		// The body is not shown: it could echo the code.
		return nil, fmt.Errorf("the ChatGPT sign-in service refused the code (HTTP %d)", resp.StatusCode)
	}
	var tok struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		IDToken      string `json:"id_token"`
		ExpiresIn    int64  `json:"expires_in"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&tok); err != nil {
		return nil, errors.New("unexpected answer from the ChatGPT sign-in service")
	}
	if tok.AccessToken == "" {
		return nil, errors.New("the ChatGPT sign-in service sent no access token")
	}
	c := &chatgptCredentials{AccessToken: tok.AccessToken, RefreshToken: tok.RefreshToken, IDToken: tok.IDToken, LastRefresh: time.Now()}
	if tok.ExpiresIn > 0 {
		c.ExpiresAt = time.Now().Add(time.Duration(tok.ExpiresIn) * time.Second)
	} else if exp := jwtClaims(tok.AccessToken).exp; !exp.IsZero() {
		c.ExpiresAt = exp
	}
	// As upstream applyClaims: the id token wins over the access token.
	for _, t := range []string{c.AccessToken, c.IDToken} {
		cl := jwtClaims(t)
		if cl.accountID != "" {
			c.AccountID = cl.accountID
		}
		if cl.email != "" {
			c.Email = cl.email
		}
		if cl.plan != "" {
			c.Plan = cl.plan
		}
	}
	return c, nil
}

type chatgptClaims struct {
	email, accountID, plan string
	exp                    time.Time
}

// jwtClaims reads the payload of a JWT without checking its signature: it came over TLS from the
// issuer and is only used for display and the file's account fields, as upstream does.
func jwtClaims(token string) chatgptClaims {
	var out chatgptClaims
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return out
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return out
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return out
	}
	if s, ok := m["email"].(string); ok {
		out.email = s
	}
	if f, ok := m["exp"].(float64); ok && f > 0 {
		out.exp = time.Unix(int64(f), 0)
	}
	if a, ok := m[chatgptAuthClaim].(map[string]any); ok {
		if s, ok := a["chatgpt_account_id"].(string); ok {
			out.accountID = s
		}
		if s, ok := a["chatgpt_plan_type"].(string); ok {
			out.plan = s
		}
	}
	return out
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func callbackPage(w http.ResponseWriter, status int, title, detail string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	w.WriteHeader(status)
	fmt.Fprintf(w, `<!DOCTYPE html><html><head><title>%[1]s</title></head>
<body style="font-family: system-ui, sans-serif; text-align: center; padding-top: 4rem;">
<h1>%[1]s</h1><p>%[2]s</p></body></html>`, html.EscapeString(title), html.EscapeString(detail))
}
