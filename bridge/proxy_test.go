package main

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

const (
	testOrigin   = "http://127.0.0.1:41234"
	runtimeTok   = "runtime-token"
	bridgeTok    = "bridge-token"
	bridgeBearer = "Bearer " + bridgeTok
)

// setup starts a fake upstream with handler h and the proxy in front of it.
func setup(t *testing.T, h http.HandlerFunc) (*httptest.Server, *httptest.Server) {
	t.Helper()
	up := httptest.NewServer(h)
	t.Cleanup(up.Close)
	target, _ := url.Parse(up.URL)
	px := httptest.NewServer(newProxy(target, runtimeTok, bridgeTok, testOrigin))
	t.Cleanup(px.Close)
	return up, px
}

func do(t *testing.T, method, u string, hdr map[string]string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, u, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func TestPreflightFromAllowedOriginNeedsNoToken(t *testing.T) {
	called := false
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) { called = true })
	resp := do(t, http.MethodOptions, px.URL+"/api/agents", map[string]string{"Origin": testOrigin})
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("status %d", resp.StatusCode)
	}
	want := map[string]string{
		"Access-Control-Allow-Origin":  testOrigin,
		"Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
		"Access-Control-Allow-Headers": "authorization, content-type, accept, idempotency-key, range",
		"Access-Control-Max-Age":       "600",
	}
	for k, v := range want {
		if got := resp.Header.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if called {
		t.Error("preflight reached the upstream")
	}
}

func TestForeignOriginIsForbidden(t *testing.T) {
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) { t.Error("upstream called") })
	for _, m := range []string{http.MethodGet, http.MethodOptions, http.MethodPost} {
		resp := do(t, m, px.URL+"/api/agents", map[string]string{"Origin": "http://127.0.0.1:5555", "Authorization": bridgeBearer})
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("%s: status %d, want 403", m, resp.StatusCode)
		}
	}
}

func TestMissingOrWrongTokenIsUnauthorized(t *testing.T) {
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) { t.Error("upstream called") })
	for _, auth := range []string{"", "Bearer nope", "Bearer " + runtimeTok, bridgeTok} {
		hdr := map[string]string{"Origin": testOrigin}
		if auth != "" {
			hdr["Authorization"] = auth
		}
		resp := do(t, http.MethodGet, px.URL+"/api/agents", hdr)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("auth %q: status %d, want 401", auth, resp.StatusCode)
		}
	}
}

func TestForwardRewritesHeaders(t *testing.T) {
	got := make(chan http.Header, 1)
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) {
		got <- r.Header.Clone()
		if r.URL.Path != "/api/sessions" || r.URL.RawQuery != "a=1" {
			t.Errorf("path %s?%s", r.URL.Path, r.URL.RawQuery)
		}
		w.WriteHeader(http.StatusTeapot)
	})
	resp := do(t, http.MethodGet, px.URL+"/api/sessions?a=1", map[string]string{
		"Origin": testOrigin, "Authorization": bridgeBearer, "Referer": "http://127.0.0.1:41234/",
		"Cookie": "a=b", "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors", "Accept": "application/json",
	})
	if resp.StatusCode != http.StatusTeapot {
		t.Fatalf("status %d", resp.StatusCode)
	}
	h := <-got
	for _, k := range []string{"Origin", "Referer", "Cookie", "Sec-Fetch-Site", "Sec-Fetch-Mode"} {
		if h.Get(k) != "" {
			t.Errorf("%s was forwarded: %q", k, h.Get(k))
		}
	}
	if h.Get("Authorization") != "Bearer "+runtimeTok {
		t.Errorf("Authorization = %q", h.Get("Authorization"))
	}
	if h.Get("Accept") != "application/json" {
		t.Errorf("Accept = %q", h.Get("Accept"))
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != testOrigin {
		t.Errorf("ACAO = %q", resp.Header.Get("Access-Control-Allow-Origin"))
	}
	if !strings.Contains(strings.Join(resp.Header.Values("Vary"), ","), "Origin") {
		t.Errorf("Vary = %q", resp.Header.Values("Vary"))
	}
}

func TestForwardWithoutOriginWorks(t *testing.T) {
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "ok") })
	resp := do(t, http.MethodGet, px.URL+"/api/agents", map[string]string{"Authorization": bridgeBearer})
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || string(b) != "ok" {
		t.Fatalf("status %d body %q", resp.StatusCode, b)
	}
}

func TestStreamArrivesChunkByChunk(t *testing.T) {
	release := make(chan struct{})
	finished := make(chan struct{})
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) {
		defer close(finished)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, "data: second\n\n")
	})
	resp := do(t, http.MethodPost, px.URL+"/api/sessions/x/agent/a", map[string]string{"Authorization": bridgeBearer})
	rd := bufio.NewReader(resp.Body)
	lineCh := make(chan string, 1)
	go func() { l, _ := rd.ReadString('\n'); lineCh <- l }()
	select {
	case l := <-lineCh:
		if l != "data: first\n" {
			t.Fatalf("first line %q", l)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("first chunk did not arrive before the upstream finished")
	}
	select {
	case <-finished:
		t.Fatal("upstream finished before release")
	default:
	}
	close(release)
	rest, _ := io.ReadAll(rd)
	if !strings.Contains(string(rest), "data: second") {
		t.Fatalf("rest %q", rest)
	}
}

func TestClientDisconnectCancelsUpstream(t *testing.T) {
	cancelled := make(chan struct{})
	_, px := setup(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(cancelled)
		case <-time.After(10 * time.Second):
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, px.URL+"/run", nil)
	req.Header.Set("Authorization", bridgeBearer)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = bufio.NewReader(resp.Body).ReadString('\n')
	cancel()
	resp.Body.Close()
	select {
	case <-cancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream request context was not cancelled")
	}
}

func TestUpstreamDownGives502WithCORS(t *testing.T) {
	target, _ := url.Parse("http://127.0.0.1:1")
	px := httptest.NewServer(newProxy(target, runtimeTok, bridgeTok, testOrigin))
	defer px.Close()
	resp := do(t, http.MethodGet, px.URL+"/api/agents", map[string]string{"Origin": testOrigin, "Authorization": bridgeBearer})
	if resp.StatusCode != http.StatusBadGateway || resp.Header.Get("Access-Control-Allow-Origin") != testOrigin {
		t.Fatalf("status %d acao %q", resp.StatusCode, resp.Header.Get("Access-Control-Allow-Origin"))
	}
}

// H9: a request whose client went away before the upstream answered gets status 499, not an
// implicit 200 with an empty body.
func TestCancelledRequestGets499(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer up.Close()
	target, _ := url.Parse(up.URL)
	h := newProxy(target, runtimeTok, bridgeTok, testOrigin)
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodPost, "/run", nil).WithContext(ctx)
	req.Header.Set("Authorization", bridgeBearer)
	rec := httptest.NewRecorder()
	go func() { time.Sleep(100 * time.Millisecond); cancel() }()
	h.ServeHTTP(rec, req)
	if rec.Code != 499 {
		t.Fatalf("status %d", rec.Code)
	}
}
