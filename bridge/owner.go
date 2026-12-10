package main

// One runtime owner per session database (COMPLETION P1): `serve` (a desktop window, shared) and
// `serve-managed` (the independent service, exclusive) both lock <session db>.owner.lock
// before docker-agent starts, so a window and the service never open the same database. Released
// by the operating system when the process ends, also after a crash: a stale lock cannot block.
//
// The managed service publishes where it listens in managed-endpoint.json beside the database
// (0600, written atomically, removed on a clean stop). A descriptor found while the lock is free was
// left by a process that died: it is stale and is replaced.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"docker-agent-desktop-bridge/managed"
)

const endpointFileName = "managed-endpoint.json"

// dbOwner is the held lock of one session database.
type dbOwner struct{ f *os.File }

// acquireDBOwner takes the owner lock of sessionDB without waiting. Desktop windows (serve) share
// it: two windows on one folder are a supported case and docker-agent's SQLite handles them. The
// managed service (exclusive) never runs beside a window or another service on the same database.
func acquireDBOwner(sessionDB string, exclusive bool) (*dbOwner, error) {
	path := sessionDB + ".owner.lock"
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("opening %s: %v", path, err)
	}
	lock := tryLockFileShared
	if exclusive {
		lock = tryLockFile
	}
	busy, err := lock(f)
	if busy {
		f.Close()
		if exclusive {
			return nil, fmt.Errorf("%s is already in use by a desktop window or another managed service; close the window (or stop that service) first", sessionDB)
		}
		return nil, fmt.Errorf("the managed service already uses %s; stop it first (docker-agent-desktop-bridge managed-stop)", sessionDB)
	}
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("locking %s: %v", path, err)
	}
	if exclusive {
		// For diagnostics only: who holds it. The lock, not this text, decides ownership.
		_ = f.Truncate(0)
		_, _ = f.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0)
	}
	return &dbOwner{f: f}, nil
}

func (o *dbOwner) release() {
	if o == nil || o.f == nil {
		return
	}
	_ = unlockLockFile(o.f)
	_ = o.f.Close()
	o.f = nil
}

// managedEndpoint is the content of managed-endpoint.json.
type managedEndpoint struct {
	Version    int       `json:"version"`
	URL        string    `json:"url"`
	Token      string    `json:"token"`
	PID        int       `json:"pid"`
	RuntimePID int       `json:"runtimePid"`
	SessionDB  string    `json:"sessionDb"`
	Started    time.Time `json:"started"`
}

func endpointPath(sessionDB string) string {
	return filepath.Join(filepath.Dir(sessionDB), endpointFileName)
}

// writeEndpoint replaces the descriptor atomically with a private (0600) file. It returns whether a
// stale descriptor (from a process that died) was replaced.
func writeEndpoint(sessionDB string, e managedEndpoint) (stale bool, err error) {
	path := endpointPath(sessionDB)
	if _, err := os.Stat(path); err == nil {
		stale = true // the owner lock is ours, so whoever wrote it is gone
	}
	b, err := json.MarshalIndent(e, "", "  ")
	if err != nil {
		return stale, err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".endpoint-") // created 0600
	if err != nil {
		return stale, err
	}
	defer os.Remove(f.Name())
	if err := f.Chmod(0o600); err != nil && !isWindows() {
		f.Close()
		return stale, err
	}
	if _, err = f.Write(append(b, '\n')); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return stale, err
	}
	return stale, os.Rename(f.Name(), path)
}

// removeEndpoint deletes the descriptor if it still names this process.
func removeEndpoint(sessionDB string, pid int) {
	path := endpointPath(sessionDB)
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var e managedEndpoint
	if json.Unmarshal(b, &e) == nil && e.PID == pid {
		_ = os.Remove(path)
	}
}

// readEndpoint reads a descriptor for clients (`managed-stop`).
func readEndpoint(path string) (managedEndpoint, error) {
	var e managedEndpoint
	b, err := os.ReadFile(path)
	if err != nil {
		return e, err
	}
	if err := json.Unmarshal(b, &e); err != nil || e.Version != 1 || e.URL == "" || e.Token == "" {
		return e, errors.New("not a managed-endpoint.json of this version")
	}
	return e, nil
}

// managedService adds the service's own routes in front of the run ledger:
//
//	GET  /desktop/v1/service           pid, runtime pid, start time, version, folder, open runs
//	POST /desktop/v1/service/config    {"differs": [...]}: the fields of the posted configuration that
//	                                   differ from the one the service runs with (a window attaching
//	                                   after a settings change restarts a service that has no runs)
//	POST /desktop/v1/service/shutdown  stops the service. Refused (409) while runs are open unless
//	                                   the body is {"force":true}: open runs then become
//	                                   interrupted (docker-agent stops them), never replayed.
//
// The proxy has already checked the bearer token and the origin.
type managedService struct {
	runs    *managed.Manager
	cfg     serveConfig
	info    map[string]any
	stop    chan struct{}
	stopped sync.Once
}

func newManagedService(runs *managed.Manager, cfg serveConfig, info map[string]any) *managedService {
	return &managedService{runs: runs, cfg: cfg, info: info, stop: make(chan struct{})}
}

// configDiffers names the fields of want that differ from the configuration the service runs with.
// The window's own fields (allowed origin, host process) are not compared: they never reach
// docker-agent.
func configDiffers(have, want serveConfig) []string {
	var out []string
	pairs := []struct{ name, a, b string }{
		{"runtime", have.Runtime, want.Runtime}, {"agentsDir", have.AgentsDir, want.AgentsDir},
		{"workingDir", have.WorkingDir, want.WorkingDir}, {"sessionDb", have.SessionDB, want.SessionDB},
		{"configDir", have.ConfigDir, want.ConfigDir}, {"dataDir", have.DataDir, want.DataDir},
		{"cacheDir", have.CacheDir, want.CacheDir}, {"envFile", have.EnvFile, want.EnvFile},
		{"logFile", have.LogFile, want.LogFile},
		// A service started before 1.0.0 has no updateHome and would never run the daily check.
		{"updateHome", have.UpdateHome, want.UpdateHome},
	}
	for _, p := range pairs {
		if p.a != p.b {
			out = append(out, p.name)
		}
	}
	if len(have.Env) != len(want.Env) {
		return append(out, "env")
	}
	for k, v := range want.Env {
		if hv, ok := have.Env[k]; !ok || hv != v {
			return append(out, "env")
		}
	}
	return out
}

func (s *managedService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/desktop/v1/service":
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		info := map[string]any{"activeRuns": s.runs.ActiveCount()}
		for k, v := range s.info {
			info[k] = v
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(info)
	case "/desktop/v1/service/config":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var want serveConfig
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&want); err != nil {
			http.Error(w, "config: "+err.Error(), http.StatusBadRequest)
			return
		}
		differs := configDiffers(s.cfg, want)
		if differs == nil {
			differs = []string{}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"differs": differs, "activeRuns": s.runs.ActiveCount()})
	case "/desktop/v1/service/shutdown":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Force bool `json:"force"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		if n := s.runs.ActiveCount(); n > 0 && !body.Force {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"state": "running", "activeRuns": n, "message": fmt.Sprintf("%d run(s) are still open; stopping the service stops them", n)})
			return
		}
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"state":"stopping"}`+"\n")
		s.stopped.Do(func() { close(s.stop) })
	default:
		s.runs.ServeHTTP(w, r)
	}
}

// runManagedStop implements `docker-agent-desktop-bridge managed-stop`: one JSON line {"endpointFile": "<abs path>"};
// sends the authenticated shutdown request to the service named there. The token stays in the
// file and in the request header, never on a command line or in the output.
func runManagedStop(stdin io.Reader, out *emitter) int {
	var req struct {
		EndpointFile string `json:"endpointFile"`
		Force        bool   `json:"force"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("managed-stop: %v", err)
	}
	if !filepath.IsAbs(req.EndpointFile) {
		return out.fail("managed-stop: endpointFile must be an absolute path")
	}
	e, err := readEndpoint(req.EndpointFile)
	if err != nil {
		return out.fail("managed-stop: %v", err)
	}
	body := "{}"
	if req.Force {
		body = `{"force":true}`
	}
	hreq, err := http.NewRequest(http.MethodPost, e.URL+"/desktop/v1/service/shutdown", strings.NewReader(body))
	if err != nil {
		return out.fail("managed-stop: %v", err)
	}
	hreq.Header.Set("Authorization", "Bearer "+e.Token)
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: nil}}
	res, err := client.Do(hreq)
	if err != nil {
		return out.fail("managed-stop: the service at %s does not answer (stale endpoint file?): %v", e.URL, err)
	}
	msg, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	res.Body.Close()
	if res.StatusCode == http.StatusConflict {
		return out.fail("managed-stop: %s", strings.TrimSpace(string(msg)))
	}
	if res.StatusCode != http.StatusAccepted {
		return out.fail("managed-stop: the service answered %s", res.Status)
	}
	out.emit(map[string]any{"event": "done", "pid": e.PID})
	return 0
}
