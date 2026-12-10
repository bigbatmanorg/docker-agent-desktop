package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// loopbackOrigins as allowedOrigin accepts any http origin on 127.0.0.1 or localhost. The managed
// service uses it: it outlives the window that started it, and every window has its own random
// port. The bearer token still decides access; the origin check only keeps other web pages from
// reading answers.
const loopbackOrigins = "loopback"

var loopbackOrigin = regexp.MustCompile(`^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$`)

type ctxKey struct{}

// rawRunPath matches docker-agent's run endpoint (POST /api/sessions/{id}/agent/{agent}[/{name}]).
var rawRunPath = regexp.MustCompile(`^/api/sessions/[^/]+/agent/`)

// newProxy returns the handler that sits between the webview and docker-agent
// (docs/ARCHITECTURE.md, "Processes"). With managedRuns, runs may only be started
// through the service's run API (/desktop/v1/runs): a second, raw run stream on the same session
// would bypass its journal, its idempotency and its one-run-per-session rule.
func newProxy(target *url.URL, runtimeToken, bridgeToken, allowedOrigin string, extra ...http.Handler) http.Handler {
	return newProxyMode(target, runtimeToken, bridgeToken, allowedOrigin, false, extra...)
}

func newProxyMode(target *url.URL, runtimeToken, bridgeToken, allowedOrigin string, managedRuns bool, extra ...http.Handler) http.Handler {
	transport := &http.Transport{
		Proxy:                 nil, // never route loopback traffic through HTTP_PROXY
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 0, // a run request answers only when the model starts streaming
	}
	acaoOf := func(ctx context.Context) string {
		if v, ok := ctx.Value(ctxKey{}).(string); ok {
			return v
		}
		return allowedOrigin
	}
	rp := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1, // flush every write: the run response is an event stream
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			h := pr.Out.Header
			h.Del("Origin")
			h.Del("Referer")
			h.Del("Cookie")
			for k := range h {
				if strings.HasPrefix(http.CanonicalHeaderKey(k), "Sec-Fetch-") {
					h.Del(k)
				}
			}
			h.Set("Authorization", "Bearer "+runtimeToken)
		},
		ModifyResponse: func(r *http.Response) error {
			r.Header.Set("Access-Control-Allow-Origin", acaoOf(r.Request.Context()))
			r.Header.Add("Vary", "Origin")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) {
				// The client went away. Nobody reads this answer, but it must not look like a
				// successful empty response in logs or to a client that is still there.
				w.WriteHeader(499)
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", acaoOf(r.Context()))
			w.Header().Add("Vary", "Origin")
			http.Error(w, "docker-agent-desktop-bridge: runtime unavailable: "+err.Error(), http.StatusBadGateway)
		},
	}
	want := []byte("Bearer " + bridgeToken)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		allowed, acao := origin == allowedOrigin, allowedOrigin
		if allowedOrigin == loopbackOrigins {
			allowed, acao = loopbackOrigin.MatchString(origin), origin
			if !allowed {
				acao = "null"
			}
		}
		if r.Method == http.MethodOptions && allowed {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", acao)
			h.Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			h.Set("Access-Control-Allow-Headers", "authorization, content-type, accept, idempotency-key, range")
			h.Set("Access-Control-Max-Age", "600")
			h.Add("Vary", "Origin")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if origin != "" && !allowed {
			http.Error(w, "forbidden origin", http.StatusForbidden)
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			if origin != "" {
				// Let the webview read the status instead of seeing a CORS failure.
				w.Header().Set("Access-Control-Allow-Origin", acao)
				w.Header().Add("Vary", "Origin")
			}
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/desktop/v1/") {
			w.Header().Set("Access-Control-Allow-Origin", acao)
			w.Header().Add("Vary", "Origin")
			if len(extra) > 0 && extra[0] != nil {
				extra[0].ServeHTTP(w, r)
			} else {
				http.NotFound(w, r)
			}
			return
		}
		if managedRuns && r.Method == http.MethodPost && rawRunPath.MatchString(r.URL.Path) {
			w.Header().Set("Access-Control-Allow-Origin", acao)
			w.Header().Add("Vary", "Origin")
			http.Error(w, "this session database is owned by the managed service: start runs with POST /desktop/v1/runs", http.StatusConflict)
			return
		}
		rp.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, acao)))
	})
}
