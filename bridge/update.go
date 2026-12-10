package main

// Update check and update start (docs/DISTRIBUTION-PLAN.md, M5 and M6).
//
//	docker-agent-desktop-bridge update-check   one JSON line {"home"}: ask GitHub for the latest release now,
//	                                           write <home>/update-check.json, print it as the done event
//	docker-agent-desktop-bridge update-start   one JSON line {"home","script","version","waitPid"}: copy the
//	                                           installer to <home>/updates, start it detached
//	                                           (it waits for waitPid, then replaces the app), print {"pid","log"}
//
// The background service (serve-managed) runs the check once a day when settings.json has
// updates.check on (the default); update-check.lock keeps several folder services to one check.
// Nothing here installs anything by itself: the window starts the installer only when the user
// presses Update.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const releaseRepo = "bigbatmanorg/docker-agent-desktop"

// defaultReleaseAPI is GitHub's "latest release" endpoint: it never returns drafts or pre-releases.
const defaultReleaseAPI = "https://api.github.com/repos/" + releaseRepo + "/releases/latest"

const (
	updateStateFile   = "update-check.json"
	updateLockFile    = "update-check.lock"
	updateInterval    = 24 * time.Hour
	updateRetry       = time.Hour // after a failed check (offline at login, rate limit)
	updateTick        = time.Hour
	updateLockStale   = 10 * time.Minute
	updateTimeout     = 15 * time.Second
	maxReleaseBody    = 1 << 20
	maxReleaseNotes   = 20000
	updateStateSchema = 1
)

var releaseTagRe = regexp.MustCompile(`^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$`)

// updateState is <home>/update-check.json. CheckedAt is the last attempt, successful or not.
type updateState struct {
	Schema    int    `json:"schema"`
	CheckedAt string `json:"checkedAt"`
	Latest    string `json:"latest,omitempty"`
	URL       string `json:"url,omitempty"`
	Notes     string `json:"notes,omitempty"`
	ETag      string `json:"etag,omitempty"`
	LastError string `json:"lastError,omitempty"`
	// By: "window" or "service", for the About dialog and diagnostics.
	By string `json:"by,omitempty"`
}

type releaseInfo struct {
	Version string
	URL     string
	Notes   string
}

var errNoRelease = errors.New("no release has been published yet")

// releaseAPI is the endpoint; tests and the installer tests' fake server set
// DOCKER_AGENT_DESKTOP_RELEASE_API, which must be this repository on GitHub or a loopback address.
func releaseAPI() (string, error) {
	v := os.Getenv("DOCKER_AGENT_DESKTOP_RELEASE_API")
	if v == "" {
		return defaultReleaseAPI, nil
	}
	u, err := url.Parse(v)
	// No user part, dot segments, query or escapes: they could leave this repository.
	clean := err == nil && u.User == nil && !strings.ContainsAny(v, "@\\ ?#%") && !strings.Contains(v, "..")
	if clean && (strings.HasPrefix(v, "https://api.github.com/repos/"+releaseRepo+"/") ||
		(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))) {
		return v, nil
	}
	return "", fmt.Errorf("refusing release API address %q (only this repository on GitHub)", v)
}

// fetchLatestRelease asks for the latest release. notModified is true on 304 (the ETag matched).
func fetchLatestRelease(ctx context.Context, client *http.Client, api, etag string) (rel releaseInfo, newETag string, notModified bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, updateTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api, nil)
	if err != nil {
		return rel, "", false, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "docker-agent-desktop")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	res, err := client.Do(req)
	if err != nil {
		return rel, "", false, fmt.Errorf("could not reach GitHub: %w", err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxReleaseBody))
	if err != nil {
		return rel, "", false, fmt.Errorf("reading the GitHub reply: %w", err)
	}
	switch {
	case res.StatusCode == http.StatusNotModified:
		return rel, etag, true, nil
	case res.StatusCode == http.StatusNotFound:
		return rel, "", false, errNoRelease
	case res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests:
		msg := "GitHub refused the request (HTTP " + fmt.Sprint(res.StatusCode) + ")"
		if res.Header.Get("X-RateLimit-Remaining") == "0" {
			msg = "GitHub's hourly request limit for this network is used up; the next check tries again in an hour"
		}
		return rel, "", false, errors.New(msg)
	case res.StatusCode != http.StatusOK:
		return rel, "", false, fmt.Errorf("GitHub answered HTTP %d", res.StatusCode)
	}
	var r struct {
		TagName    string `json:"tag_name"`
		HTMLURL    string `json:"html_url"`
		Body       string `json:"body"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return rel, "", false, fmt.Errorf("GitHub sent an invalid reply: %w", err)
	}
	m := releaseTagRe.FindStringSubmatch(r.TagName)
	if m == nil {
		return rel, "", false, fmt.Errorf("the latest release has an unexpected tag %q", r.TagName)
	}
	if r.Draft || r.Prerelease {
		return rel, "", false, errors.New("the latest release is a draft or pre-release")
	}
	notes := r.Body
	if len(notes) > maxReleaseNotes {
		cut := maxReleaseNotes
		for cut > 0 && !utf8.RuneStart(notes[cut]) {
			cut-- // never split a character
		}
		notes = notes[:cut] + "\n\n…"
	}
	return releaseInfo{Version: m[1], URL: r.HTMLURL, Notes: notes}, res.Header.Get("ETag"), false, nil
}

func readUpdateState(home string) updateState {
	var s updateState
	b, err := os.ReadFile(filepath.Join(home, updateStateFile))
	if err != nil || json.Unmarshal(b, &s) != nil || s.Schema != updateStateSchema {
		return updateState{}
	}
	return s
}

func writeUpdateState(home string, s updateState) error {
	s.Schema = updateStateSchema
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(home, updateStateFile+".tmp-*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if err := renameDownloaded(tmp.Name(), filepath.Join(home, updateStateFile)); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return nil
}

// checkNow runs one check and writes the result. A 304 keeps the previous release.
func checkNow(ctx context.Context, client *http.Client, home, by string, now time.Time) updateState {
	prev := readUpdateState(home)
	// The same value is saved and printed: the window reads either (schema included).
	s := updateState{Schema: updateStateSchema, CheckedAt: now.UTC().Format(time.RFC3339), By: by}
	api, err := releaseAPI()
	if err == nil {
		var rel releaseInfo
		var etag string
		var notModified bool
		// The ETag is only valid together with the release it was sent with.
		prevETag := ""
		if prev.Latest != "" {
			prevETag = prev.ETag
		}
		rel, etag, notModified, err = fetchLatestRelease(ctx, client, api, prevETag)
		switch {
		case err != nil:
		case notModified:
			s.Latest, s.URL, s.Notes, s.ETag = prev.Latest, prev.URL, prev.Notes, prev.ETag
		default:
			s.Latest, s.URL, s.Notes, s.ETag = rel.Version, rel.URL, rel.Notes, etag
		}
	}
	if err != nil {
		s.LastError = err.Error()
		// Keep what is known about the latest release; only the error is new.
		s.Latest, s.URL, s.Notes, s.ETag = prev.Latest, prev.URL, prev.Notes, prev.ETag
	}
	if werr := writeUpdateState(home, s); werr != nil && s.LastError == "" {
		s.LastError = "could not save the result: " + werr.Error()
	}
	return s
}

// updatesEnabled reads updates.check from <home>/settings.json; missing or unreadable means on.
func updatesEnabled(home string) bool {
	b, err := os.ReadFile(filepath.Join(home, "settings.json"))
	if err != nil {
		return true
	}
	var s struct {
		Updates *struct {
			Check *bool `json:"check"`
		} `json:"updates"`
	}
	if json.Unmarshal(b, &s) != nil || s.Updates == nil || s.Updates.Check == nil {
		return true
	}
	return *s.Updates.Check
}

func updateDue(home string, now time.Time) bool {
	s := readUpdateState(home)
	t, err := time.Parse(time.RFC3339, s.CheckedAt)
	interval := updateInterval
	if s.LastError != "" {
		interval = updateRetry
	}
	return err != nil || now.Sub(t) >= interval || t.After(now.Add(time.Minute))
}

// takeUpdateLock creates the lock file exclusively; a lock older than updateLockStale (a crashed
// service) is replaced. ok is false when another process holds it.
func takeUpdateLock(home string) (release func(), ok bool) {
	path := filepath.Join(home, updateLockFile)
	for attempt := 0; attempt < 2; attempt++ {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err == nil {
			token := fmt.Sprintf("%d %d\n", os.Getpid(), time.Now().UnixNano())
			_, werr := f.WriteString(token)
			f.Close()
			if werr != nil {
				os.Remove(path)
				return nil, false
			}
			// Remove only our own lock: after a stale takeover the file may be another service's.
			return func() {
				if b, err := os.ReadFile(path); err == nil && string(b) == token {
					os.Remove(path)
				}
			}, true
		}
		// Staleness is wall-clock time against the file's own timestamp, never the caller's clock.
		st, serr := os.Stat(path)
		if serr != nil || time.Since(st.ModTime()) < updateLockStale {
			return nil, false
		}
		os.Remove(path)
	}
	return nil, false
}

// serviceUpdateCheck is one tick of the background service: check when switched on, due and unlocked.
func serviceUpdateCheck(ctx context.Context, client *http.Client, home string, now time.Time) (checked bool, s updateState) {
	if !updatesEnabled(home) || !updateDue(home, now) {
		return false, updateState{}
	}
	release, ok := takeUpdateLock(home)
	if !ok {
		return false, updateState{}
	}
	defer release()
	if !updateDue(home, now) { // another service finished a check meanwhile
		return false, updateState{}
	}
	return true, checkNow(ctx, client, home, "service", now)
}

// runUpdateLoop runs in serve-managed: a check at start when due, then every hour when due.
func runUpdateLoop(ctx context.Context, home string, logw io.Writer) {
	client := httpsClient(fetchClient)
	tick := time.NewTicker(updateTick)
	defer tick.Stop()
	for {
		if checked, s := serviceUpdateCheck(ctx, client, home, time.Now()); checked {
			if s.LastError != "" {
				fmt.Fprintf(logw, "update check: %s\n", s.LastError)
			} else {
				fmt.Fprintf(logw, "update check: latest release %s\n", s.Latest)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func runUpdateCheck(stdin io.Reader, out *emitter) int {
	var req struct {
		Home string `json:"home"`
	}
	if err := json.NewDecoder(stdin).Decode(&req); err != nil {
		return out.fail("update-check: invalid request: %v", err)
	}
	if req.Home == "" || !filepath.IsAbs(req.Home) {
		return out.fail("update-check: home must be an absolute path")
	}
	if err := os.MkdirAll(req.Home, 0o700); err != nil {
		return out.fail("update-check: %v", err)
	}
	s := checkNow(context.Background(), httpsClient(fetchClient), req.Home, "window", time.Now())
	out.emit(map[string]any{"event": "done", "state": s})
	return 0
}

var versionRe = regexp.MustCompile(`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$`)

// installerCommand is the command line that runs the copied installer for version, waiting for waitPid.
func installerCommand(script, version string, waitPid int, windows bool) *exec.Cmd {
	if windows {
		return exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
			"-Version", version, "-WaitPid", fmt.Sprint(waitPid), "-Relaunch")
	}
	return exec.Command("/bin/sh", script, "--version", version, "--wait-pid", fmt.Sprint(waitPid), "--relaunch")
}

func runUpdateStart(stdin io.Reader, out *emitter) int {
	var req struct {
		Home    string `json:"home"`
		Script  string `json:"script"`
		Version string `json:"version"`
		WaitPid int    `json:"waitPid"`
	}
	if err := json.NewDecoder(stdin).Decode(&req); err != nil {
		return out.fail("update-start: invalid request: %v", err)
	}
	want := "install.sh"
	if isWindows() {
		want = "install.ps1"
	}
	switch {
	case req.Home == "" || !filepath.IsAbs(req.Home):
		return out.fail("update-start: home must be an absolute path")
	case !filepath.IsAbs(req.Script) || filepath.Base(req.Script) != want:
		return out.fail("update-start: script must be the absolute path of %s", want)
	case !versionRe.MatchString(req.Version):
		return out.fail("update-start: invalid version %q", req.Version)
	case req.WaitPid <= 0:
		return out.fail("update-start: waitPid must be the app's process id")
	}
	src, err := os.ReadFile(req.Script)
	if err != nil {
		return out.fail("update-start: this install has no installer (%v); run the install command from the README instead", err)
	}
	dir := filepath.Join(req.Home, "updates")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return out.fail("update-start: %v", err)
	}
	// One installer at a time: a second one would rewrite the script and log the first is using.
	pidFile := filepath.Join(dir, "installer.pid")
	if pid := runningInstaller(pidFile, time.Now()); pid > 0 {
		return out.fail("update-start: an update is already running (installer pid %d); wait for it to finish (log %s)", pid, filepath.Join(dir, "update.log"))
	}
	// A copy outside the app folder: the installer replaces that folder while it runs.
	script := filepath.Join(dir, want)
	if err := os.WriteFile(script, src, 0o600); err != nil {
		return out.fail("update-start: %v", err)
	}
	logPath := filepath.Join(dir, "update.log")
	logf, err := os.OpenFile(logPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return out.fail("update-start: %v", err)
	}
	defer logf.Close()
	fmt.Fprintf(logf, "update to %s started %s (app pid %d)\n", req.Version, time.Now().UTC().Format(time.RFC3339), req.WaitPid)
	cmd := installerCommand(script, req.Version, req.WaitPid, isWindows())
	cmd.Dir = req.Home
	cmd.Stdout, cmd.Stderr = logf, logf
	cmd, _, err = startInstaller(cmd)
	if err != nil {
		return out.fail("update-start: could not start the installer: %v", err)
	}
	pid := cmd.Process.Pid
	_ = cmd.Process.Release()
	_ = os.WriteFile(pidFile, []byte(fmt.Sprintf("%d %d\n", pid, time.Now().Unix())), 0o600)
	out.emit(map[string]any{"event": "done", "pid": pid, "log": logPath})
	return 0
}

// installerMaxAge bounds how long a recorded installer counts as running, so a reused process id
// cannot block updates for good. An installer waits at most a few minutes for the window.
const installerMaxAge = 30 * time.Minute

// runningInstaller returns the pid recorded by the last update-start while that process still
// runs and the record is younger than installerMaxAge; otherwise 0.
func runningInstaller(pidFile string, now time.Time) int {
	b, err := os.ReadFile(pidFile)
	if err != nil {
		return 0
	}
	var pid int
	var started int64
	if n, _ := fmt.Sscanf(string(b), "%d %d", &pid, &started); n != 2 || pid <= 0 {
		return 0
	}
	if now.Sub(time.Unix(started, 0)) > installerMaxAge || !processAlive(pid) {
		return 0
	}
	return pid
}
