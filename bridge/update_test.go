package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

// releaseServer answers like api.github.com/repos/<repo>/releases/latest. The 200 body is a trimmed
// real reply (testdata/github/release-latest-200.json, docker/docker-agent, 2026-12-10).
func releaseServer(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	t.Setenv("DOCKER_AGENT_DESKTOP_RELEASE_API", srv.URL+"/repos/x/releases/latest")
	return srv
}

func githubFixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "github", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestFetchLatestRelease(t *testing.T) {
	ok := githubFixture(t, "release-latest-200.json")
	cases := []struct {
		name    string
		status  int
		header  map[string]string
		body    []byte
		want    string
		wantErr string
		notMod  bool
	}{
		{name: "real reply", status: 200, header: map[string]string{"ETag": `W/"abc"`}, body: ok, want: "1.170.1"},
		{name: "not modified", status: 304, notMod: true},
		{name: "no release", status: 404, body: githubFixture(t, "release-latest-404.json"), wantErr: errNoRelease.Error()},
		{name: "rate limit", status: 403, header: map[string]string{"X-RateLimit-Remaining": "0"}, body: []byte(`{"message":"API rate limit exceeded"}`), wantErr: "hourly request limit"},
		{name: "forbidden", status: 403, body: []byte(`{}`), wantErr: "HTTP 403"},
		{name: "server error", status: 502, wantErr: "HTTP 502"},
		{name: "invalid json", status: 200, body: []byte(`{`), wantErr: "invalid reply"},
		{name: "bad tag", status: 200, body: []byte(`{"tag_name":"latest"}`), wantErr: "unexpected tag"},
		{name: "draft", status: 200, body: []byte(`{"tag_name":"v1.0.0","draft":true}`), wantErr: "draft or pre-release"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var gotUA, gotETag string
			srv := releaseServer(t, func(w http.ResponseWriter, r *http.Request) {
				gotUA, gotETag = r.UserAgent(), r.Header.Get("If-None-Match")
				for k, v := range c.header {
					w.Header().Set(k, v)
				}
				w.WriteHeader(c.status)
				_, _ = w.Write(c.body)
			})
			rel, etag, notMod, err := fetchLatestRelease(context.Background(), srv.Client(), srv.URL, `W/"old"`)
			if gotUA != "docker-agent-desktop" || gotETag != `W/"old"` {
				t.Fatalf("request headers: UA %q, If-None-Match %q", gotUA, gotETag)
			}
			if c.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), c.wantErr) {
					t.Fatalf("err = %v, want %q", err, c.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if notMod != c.notMod || rel.Version != c.want {
				t.Fatalf("got %+v notModified=%v", rel, notMod)
			}
			if c.want != "" && (etag != `W/"abc"` || !strings.HasPrefix(rel.URL, "https://github.com/") || !strings.Contains(rel.Notes, "snow animation")) {
				t.Fatalf("got %+v etag %q", rel, etag)
			}
		})
	}
}

func TestFetchLatestReleaseTimesOut(t *testing.T) {
	release := make(chan struct{})
	srv := releaseServer(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, _, _, err := fetchLatestRelease(ctx, srv.Client(), srv.URL, "")
	if err == nil || !strings.Contains(err.Error(), "could not reach GitHub") {
		t.Fatalf("err = %v", err)
	}
}

func TestReleaseAPIOnlyThisRepositoryOrLoopback(t *testing.T) {
	t.Setenv("DOCKER_AGENT_DESKTOP_RELEASE_API", "")
	if v, err := releaseAPI(); err != nil || v != defaultReleaseAPI {
		t.Fatalf("default: %q %v", v, err)
	}
	for _, bad := range []string{"https://example.test/latest", "http://api.github.com/repos/" + releaseRepo + "/releases/latest", "https://api.github.com/repos/other/repo/releases/latest", "http://10.0.0.1:80/x",
		// Found in review: a user part or dot segments leave the repository or the loopback host.
		"http://127.0.0.1:1@example.test/latest", "https://api.github.com/repos/" + releaseRepo + "/../../other/repo/releases/latest",
		"https://api.github.com/repos/" + releaseRepo + "/%2e%2e/x"} {
		t.Setenv("DOCKER_AGENT_DESKTOP_RELEASE_API", bad)
		if _, err := releaseAPI(); err == nil {
			t.Fatalf("%s accepted", bad)
		}
	}
}

func TestCheckNowWritesStateKeepsReleaseOnErrorAndUsesETag(t *testing.T) {
	home := t.TempDir()
	var mode atomic.Value
	mode.Store("ok")
	releaseServer(t, func(w http.ResponseWriter, r *http.Request) {
		switch mode.Load() {
		case "ok":
			w.Header().Set("ETag", `"e1"`)
			_, _ = w.Write(githubFixture(t, "release-latest-200.json"))
		case "etag":
			if r.Header.Get("If-None-Match") != `"e1"` {
				t.Errorf("If-None-Match = %q", r.Header.Get("If-None-Match"))
			}
			w.WriteHeader(http.StatusNotModified)
		default:
			w.WriteHeader(http.StatusBadGateway)
		}
	})
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	client := httpsClient(nil)

	s := checkNow(context.Background(), client, home, "window", now)
	if s.Schema != 1 || s.Latest != "1.170.1" || s.LastError != "" || s.By != "window" || s.CheckedAt != "2026-12-10T12:00:00Z" {
		t.Fatalf("first: %+v", s)
	}
	if got := readUpdateState(home); got.Latest != "1.170.1" || got.ETag != `"e1"` || got.Schema != 1 {
		t.Fatalf("saved: %+v", got)
	}

	mode.Store("etag")
	s = checkNow(context.Background(), client, home, "service", now.Add(time.Hour))
	if s.Latest != "1.170.1" || s.LastError != "" || s.CheckedAt != "2026-12-10T13:00:00Z" {
		t.Fatalf("304: %+v", s)
	}

	mode.Store("fail")
	s = checkNow(context.Background(), client, home, "window", now.Add(2*time.Hour))
	if s.Latest != "1.170.1" || !strings.Contains(s.LastError, "HTTP 502") {
		t.Fatalf("error: %+v", s)
	}
	if got := readUpdateState(home); got.LastError == "" || got.Latest != "1.170.1" {
		t.Fatalf("saved after error: %+v", got)
	}
	if entries, _ := os.ReadDir(home); len(entries) != 1 {
		t.Fatalf("temporary files left: %v", entries)
	}
}

func TestUpdatesEnabledFromSettings(t *testing.T) {
	home := t.TempDir()
	if !updatesEnabled(home) {
		t.Fatal("no settings: should be on")
	}
	for text, want := range map[string]bool{`{}`: true, `{"updates":{}}`: true, `{"updates":{"check":true}}`: true, `{"updates":{"check":false}}`: false, `not json`: true} {
		if err := os.WriteFile(filepath.Join(home, "settings.json"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := updatesEnabled(home); got != want {
			t.Fatalf("%s: got %v", text, got)
		}
	}
}

func TestServiceChecksOncePerDayAcrossServices(t *testing.T) {
	home := t.TempDir()
	var requests atomic.Int32
	releaseServer(t, func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		time.Sleep(50 * time.Millisecond) // overlap the concurrent services
		_, _ = w.Write(githubFixture(t, "release-latest-200.json"))
	})
	client := httpsClient(nil)
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

	// Five folder services tick at the same moment: one request.
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			serviceUpdateCheck(context.Background(), client, home, now)
		}()
	}
	wg.Wait()
	if n := requests.Load(); n != 1 {
		t.Fatalf("%d requests, want 1", n)
	}
	if _, err := os.Stat(filepath.Join(home, updateLockFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("lock left behind")
	}
	// Later the same day: none. A day later: one.
	if checked, _ := serviceUpdateCheck(context.Background(), client, home, now.Add(23*time.Hour)); checked || requests.Load() != 1 {
		t.Fatal("checked again within a day")
	}
	if checked, s := serviceUpdateCheck(context.Background(), client, home, now.Add(24*time.Hour)); !checked || s.By != "service" || requests.Load() != 2 {
		t.Fatalf("no check after a day: %+v", s)
	}
	// Switched off in settings: none.
	if err := os.WriteFile(filepath.Join(home, "settings.json"), []byte(`{"updates":{"check":false}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if checked, _ := serviceUpdateCheck(context.Background(), client, home, now.Add(72*time.Hour)); checked || requests.Load() != 2 {
		t.Fatal("checked while switched off")
	}
}

func TestStaleUpdateLockIsReplaced(t *testing.T) {
	home := t.TempDir()
	lock := filepath.Join(home, updateLockFile)
	if err := os.WriteFile(lock, []byte("999999\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if _, ok := takeUpdateLock(home); ok {
		t.Fatal("fresh lock taken")
	}
	old := now.Add(-updateLockStale - time.Minute)
	if err := os.Chtimes(lock, old, old); err != nil {
		t.Fatal(err)
	}
	release, ok := takeUpdateLock(home)
	if !ok {
		t.Fatal("stale lock not replaced")
	}
	release()
	if _, err := os.Stat(lock); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("lock not released")
	}
}

// A service whose lock was taken over as stale must not remove the new owner's lock.
func TestUpdateLockReleaseKeepsAnotherOwnersLock(t *testing.T) {
	home := t.TempDir()
	lock := filepath.Join(home, updateLockFile)
	release, ok := takeUpdateLock(home)
	if !ok {
		t.Fatal("lock not taken")
	}
	if err := os.WriteFile(lock, []byte("other owner\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	release()
	if b, err := os.ReadFile(lock); err != nil || string(b) != "other owner\n" {
		t.Fatalf("other owner's lock removed or changed: %q %v", b, err)
	}
}

// A failed check is retried after an hour, a good one after a day.
func TestUpdateDueRetriesFailedChecksSooner(t *testing.T) {
	home := t.TempDir()
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	write := func(s updateState) {
		if err := writeUpdateState(home, s); err != nil {
			t.Fatal(err)
		}
	}
	twoHoursAgo := now.Add(-2 * time.Hour).Format(time.RFC3339)
	write(updateState{Schema: 1, CheckedAt: twoHoursAgo, Latest: "1.0.0"})
	if updateDue(home, now) {
		t.Fatal("good check two hours ago is due")
	}
	write(updateState{Schema: 1, CheckedAt: twoHoursAgo, Latest: "1.0.0", LastError: "offline"})
	if !updateDue(home, now) {
		t.Fatal("failed check two hours ago is not due")
	}
	write(updateState{Schema: 1, CheckedAt: now.Add(-30 * time.Minute).Format(time.RFC3339), LastError: "offline"})
	if updateDue(home, now) {
		t.Fatal("failed check 30 minutes ago is due")
	}
}

func TestReleaseNotesAreCutBetweenCharacters(t *testing.T) {
	body := strings.Repeat("é", maxReleaseNotes) // 2 bytes each
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := json.Marshal(map[string]any{"tag_name": "v1.2.3", "html_url": "https://example.test", "body": body})
		w.Write(b)
	}))
	defer srv.Close()
	rel, _, _, err := fetchLatestRelease(context.Background(), srv.Client(), srv.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	if !utf8.ValidString(rel.Notes) || !strings.HasSuffix(rel.Notes, "\n\n…") || len(rel.Notes) > maxReleaseNotes+10 {
		t.Fatalf("notes cut badly: valid=%v len=%d", utf8.ValidString(rel.Notes), len(rel.Notes))
	}
}

func TestUpdateCheckCommand(t *testing.T) {
	home := t.TempDir()
	releaseServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(githubFixture(t, "release-latest-200.json"))
	})
	var out bytes.Buffer
	if code := runUpdateCheck(strings.NewReader(`{"home":`+jsonString(home)+`}`), newEmitter(&out)); code != 0 {
		t.Fatalf("exit %d: %s", code, out.String())
	}
	var ev struct {
		Event string      `json:"event"`
		State updateState `json:"state"`
	}
	// The printed state is what the window parses: it must carry the schema like the saved file.
	if err := json.Unmarshal(out.Bytes(), &ev); err != nil || ev.Event != "done" || ev.State.Latest != "1.170.1" || ev.State.Schema != 1 {
		t.Fatalf("%v %s", err, out.String())
	}
	out.Reset()
	if code := runUpdateCheck(strings.NewReader(`{"home":"relative"}`), newEmitter(&out)); code == 0 {
		t.Fatal("relative home accepted")
	}
}

func TestUpdateStartRunsTheCopiedInstallerDetached(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows: TestUpdateStartRunsThePowerShellInstallerWithOutput")
	}
	home := t.TempDir()
	appDir := t.TempDir()
	argsFile := filepath.Join(t.TempDir(), "args")
	script := filepath.Join(appDir, "install.sh")
	if err := os.WriteFile(script, []byte("echo \"$PWD $*\" > '"+argsFile+"'\necho READY: fake\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	req := map[string]any{"home": home, "script": script, "version": "1.2.3", "waitPid": 4242}
	b, _ := json.Marshal(req)
	var out bytes.Buffer
	if code := runUpdateStart(bytes.NewReader(b), newEmitter(&out)); code != 0 {
		t.Fatalf("exit %d: %s", code, out.String())
	}
	var ev struct {
		Event string `json:"event"`
		Pid   int    `json:"pid"`
		Log   string `json:"log"`
	}
	if err := json.Unmarshal(out.Bytes(), &ev); err != nil || ev.Event != "done" || ev.Pid <= 0 || ev.Log != filepath.Join(home, "updates", "update.log") {
		t.Fatalf("%v %s", err, out.String())
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		got, err := os.ReadFile(argsFile)
		if err == nil && len(got) > 0 {
			if want := home + " --version 1.2.3 --wait-pid 4242 --relaunch\n"; string(got) != want {
				t.Fatalf("installer ran with %q, want %q", got, want)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("installer did not run")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if copied, err := os.ReadFile(filepath.Join(home, "updates", "install.sh")); err != nil || !strings.Contains(string(copied), "READY") {
		t.Fatalf("copy: %v", err)
	}
	for time.Now().Before(deadline) {
		if logText, _ := os.ReadFile(ev.Log); strings.Contains(string(logText), "READY: fake") {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("installer output not in the log")
}

func TestUpdateStartRefusesBadRequests(t *testing.T) {
	home := t.TempDir()
	good := filepath.Join(t.TempDir(), "install.sh")
	if runtime.GOOS == "windows" {
		good = filepath.Join(filepath.Dir(good), "install.ps1")
	}
	if err := os.WriteFile(good, []byte("exit 0\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, req := range map[string]map[string]any{
		"relative home": {"home": "x", "script": good, "version": "1.0.0", "waitPid": 1},
		"other script":  {"home": home, "script": filepath.Join(filepath.Dir(good), "evil.sh"), "version": "1.0.0", "waitPid": 1},
		"bad version":   {"home": home, "script": good, "version": "1.0; rm -rf /", "waitPid": 1},
		"no pid":        {"home": home, "script": good, "version": "1.0.0", "waitPid": 0},
		"missing file":  {"home": home, "script": filepath.Join(t.TempDir(), filepath.Base(good)), "version": "1.0.0", "waitPid": 1},
	} {
		b, _ := json.Marshal(req)
		var out bytes.Buffer
		if code := runUpdateStart(bytes.NewReader(b), newEmitter(&out)); code == 0 {
			t.Fatalf("%s: accepted", name)
		}
	}
}
