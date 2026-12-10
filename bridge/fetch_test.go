package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var payload = []byte(strings.Repeat("docker-agent-desktop-bridge fetch test payload\n", 50000))

func payloadSum() string { s := sha256.Sum256(payload); return hex.EncodeToString(s[:]) }

func tlsServer(t *testing.T) *httptest.Server {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/file":
			_, _ = w.Write(payload)
		case "/to-http":
			http.Redirect(w, r, "http://example.invalid/file", http.StatusFound)
		case "/to-file":
			http.Redirect(w, r, "/file", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestFetchCorrectHash(t *testing.T) {
	srv := tlsServer(t)
	out := filepath.Join(t.TempDir(), "bin", "tool")
	calls := 0
	err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/to-file", payloadSum(), out, 0o755,
		func(received, total int64) { calls++ })
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(out)
	if string(got) != string(payload) {
		t.Fatal("content differs")
	}
	if _, err := os.Stat(out + ".part"); !os.IsNotExist(err) {
		t.Error(".part file left behind")
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(out)
		if st.Mode().Perm() != 0o755 {
			t.Errorf("mode %o", st.Mode().Perm())
		}
	}
}

func TestFetchWrongHashLeavesNoFile(t *testing.T) {
	srv := tlsServer(t)
	dir := t.TempDir()
	out := filepath.Join(dir, "tool")
	err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/file", strings.Repeat("0", 64), out, 0, nil)
	if err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("err = %v", err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Fatalf("files left: %v", entries)
	}
}

func TestFetchRefusesHTTP(t *testing.T) {
	out := filepath.Join(t.TempDir(), "tool")
	err := fetchFile(context.Background(), httpsClient(nil), "http://127.0.0.1:1/file", payloadSum(), out, 0, nil)
	if err == nil || !strings.Contains(err.Error(), "only https") {
		t.Fatalf("err = %v", err)
	}
}

func TestFetchRefusesRedirectToHTTP(t *testing.T) {
	srv := tlsServer(t)
	dir := t.TempDir()
	err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/to-http", payloadSum(), filepath.Join(dir, "tool"), 0, nil)
	if err == nil || !strings.Contains(err.Error(), "non-https") {
		t.Fatalf("err = %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("files left: %v", entries)
	}
}

// slowServer serves payload in small pieces with a pause between them, so two downloads overlap.
func slowServer(t *testing.T, hits *atomic.Int32) *httptest.Server {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		fl := w.(http.Flusher)
		const piece = 64 * 1024
		for i := 0; i < len(payload); i += piece {
			end := min(i+piece, len(payload))
			if _, err := w.Write(payload[i:end]); err != nil {
				return
			}
			fl.Flush()
			time.Sleep(5 * time.Millisecond)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// H1: two downloads of one target at the same time must both succeed with an intact file.
func TestFetchConcurrentToOneTarget(t *testing.T) {
	var hits atomic.Int32
	srv := slowServer(t, &hits)
	dir := t.TempDir()
	out := filepath.Join(dir, "tool")
	var wg sync.WaitGroup
	errs := make([]error, 4)
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs[i] = fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/file", payloadSum(), out, 0o755, nil)
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("download %d: %v", i, err)
		}
	}
	got, _ := os.ReadFile(out)
	if s := sha256.Sum256(got); hex.EncodeToString(s[:]) != payloadSum() {
		t.Fatalf("final file is damaged (%d bytes)", len(got))
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("temporary files left: %v", entries)
	}
}

// H1: a target that is already present with the right hash is not downloaded again.
func TestFetchExistingFileIsKept(t *testing.T) {
	var hits atomic.Int32
	srv := slowServer(t, &hits)
	out := filepath.Join(t.TempDir(), "tool")
	if err := os.WriteFile(out, payload, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/file", payloadSum(), out, 0o755, nil); err != nil {
		t.Fatal(err)
	}
	if hits.Load() != 0 {
		t.Fatalf("server was asked %d times", hits.Load())
	}
}

// H5: a download that stops sending bytes fails with "stalled" and leaves no file.
func TestFetchStalledDownload(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		_, _ = w.Write(payload[:1000])
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	old := stallLimit
	stallLimit = 300 * time.Millisecond
	t.Cleanup(func() { stallLimit = old })
	dir := t.TempDir()
	start := time.Now()
	err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/file", payloadSum(), filepath.Join(dir, "tool"), 0, nil)
	if err == nil || !strings.Contains(err.Error(), "stalled") {
		t.Fatalf("err = %v", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatalf("took %v", time.Since(start))
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("files left: %v", entries)
	}
}

// H5: a server that never sends response headers also counts as stalled.
func TestFetchNoResponseHeaders(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	old := stallLimit
	stallLimit = 300 * time.Millisecond
	t.Cleanup(func() { stallLimit = old })
	err := fetchFile(context.Background(), httpsClient(srv.Client()), srv.URL+"/file", payloadSum(), filepath.Join(t.TempDir(), "tool"), 0, nil)
	if err == nil || !strings.Contains(err.Error(), "stalled") {
		t.Fatalf("err = %v", err)
	}
}

// H5: cancelling (signal or stdin end in runFetch) stops the download and removes the temporary file.
func TestFetchCancelRemovesTemporaryFile(t *testing.T) {
	var hits atomic.Int32
	srv := slowServer(t, &hits)
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(50 * time.Millisecond); cancel() }()
	err := fetchFile(ctx, httpsClient(srv.Client()), srv.URL+"/file", payloadSum(), filepath.Join(dir, "tool"), 0, nil)
	if err == nil {
		t.Fatal("no error after cancel")
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("files left: %v", entries)
	}
}

// H5: runFetch stops when its stdin ends (the app went away).
func TestRunFetchStopsOnStdinEnd(t *testing.T) {
	var hits atomic.Int32
	srv := slowServer(t, &hits)
	old := fetchClient
	fetchClient = srv.Client()
	t.Cleanup(func() { fetchClient = old })
	dir := t.TempDir()
	pr, pw := io.Pipe()
	var out bytes.Buffer
	go func() { time.Sleep(50 * time.Millisecond); pw.Close() }()
	code := runFetch([]string{"--url", srv.URL + "/file", "--sha256", payloadSum(), "--out", filepath.Join(dir, "tool")}, pr, newEmitter(&out))
	if code != 1 || !strings.Contains(out.String(), "cancelled") {
		t.Fatalf("code %d, output %s", code, out.String())
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("files left: %v", entries)
	}
}
