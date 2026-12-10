package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"docker-agent-desktop-bridge/managed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

// serveConfig is the one JSON line `docker-agent-desktop-bridge serve` reads from stdin.
type serveConfig struct {
	Runtime       string            `json:"runtime"`
	AgentsDir     string            `json:"agentsDir"`
	WorkingDir    string            `json:"workingDir"`
	SessionDB     string            `json:"sessionDb"`
	ConfigDir     string            `json:"configDir"`
	DataDir       string            `json:"dataDir"`
	CacheDir      string            `json:"cacheDir"`
	EnvFile       string            `json:"envFile"`
	Env           map[string]string `json:"env"`
	AllowedOrigin string            `json:"allowedOrigin"`
	LogFile       string            `json:"logFile"`
	HostPid       int               `json:"hostPid"`
	// UpdateHome is DOCKER_AGENT_DESKTOP_HOME: the background service checks for updates there once a day.
	UpdateHome string `json:"updateHome,omitempty"`
	// serviceMarker is set by serve-managed only: docker-agent and everything it starts get
	// serviceMarkerVar=<session database>, so a later service can find what a crashed one left.
	// Not part of the config line, so the window's config comparison never sees it.
	serviceMarker string
}

// serviceMarkerVar names the session database of the background service a process belongs to.
const serviceMarkerVar = "DOCKER_AGENT_DESKTOP_SERVICE_DB"

const (
	maxRuntimeLog  = 5 * 1024 * 1024
	keepRuntimeLog = 1024 * 1024
	logCheckEvery  = 10 * time.Second
	hostCheckEvery = 2 * time.Second
)

func isWindows() bool { return runtime.GOOS == "windows" }

func (c *serveConfig) validate() error {
	paths := map[string]string{
		"runtime": c.Runtime, "agentsDir": c.AgentsDir, "workingDir": c.WorkingDir, "sessionDb": c.SessionDB,
		"configDir": c.ConfigDir, "dataDir": c.DataDir, "cacheDir": c.CacheDir, "logFile": c.LogFile,
	}
	for name, p := range paths {
		if p == "" || !filepath.IsAbs(p) {
			return fmt.Errorf("config: %s must be an absolute path", name)
		}
	}
	if c.UpdateHome != "" && !filepath.IsAbs(c.UpdateHome) {
		return errors.New("config: updateHome must be an absolute path or empty")
	}
	if c.EnvFile != "" && !filepath.IsAbs(c.EnvFile) {
		return errors.New("config: envFile must be an absolute path or empty")
	}
	if c.AllowedOrigin == "" {
		return errors.New("config: allowedOrigin is required")
	}
	return nil
}

func randomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// runtimeArgs is the docker-agent command line (docs/ARCHITECTURE.md).
func runtimeArgs(c *serveConfig, token string) []string {
	args := []string{"serve", "api", c.AgentsDir,
		"--listen", "127.0.0.1:0",
		"--auth-token", token,
		"--working-dir", c.WorkingDir,
		"--session-db", c.SessionDB,
		"--config-dir", c.ConfigDir,
		"--data-dir", c.DataDir,
		"--cache-dir", c.CacheDir,
	}
	if c.EnvFile != "" {
		args = append(args, "--env-from-file", c.EnvFile)
	}
	return args
}

// engineEnv is docker-agent's environment: runtimeEnv of the config's env, plus the service marker
// when serve-managed runs it. c.Env itself is not changed.
func engineEnv(base []string, c *serveConfig) []string {
	extra := c.Env
	if c.serviceMarker != "" {
		extra = make(map[string]string, len(c.Env)+1)
		for k, v := range c.Env {
			extra[k] = v
		}
		extra[serviceMarkerVar] = c.serviceMarker
	}
	return runtimeEnv(base, extra)
}

// runtimeEnv: own environment + config env + telemetry off, minus DOCKER_AGENT_AUTO_UPDATE.
func runtimeEnv(base []string, extra map[string]string) []string {
	norm := func(k string) string {
		if isWindows() {
			return strings.ToUpper(k)
		}
		return k
	}
	autoUpdate := norm("DOCKER_AGENT_AUTO_UPDATE")
	set := map[string]string{}
	for k, v := range extra {
		if norm(k) != autoUpdate {
			set[k] = v
		}
	}
	set["TELEMETRY_ENABLED"] = "false"
	set["DOCKER_AGENT_HIDE_TELEMETRY_BANNER"] = "1"
	drop := map[string]bool{autoUpdate: true}
	for k := range set {
		drop[norm(k)] = true
	}
	var env []string
	for _, kv := range base {
		k, _, _ := strings.Cut(kv, "=") // k is "" for Windows' hidden "=C:=C:\..." entries: keep them
		if k != "" && drop[norm(k)] {
			continue
		}
		env = append(env, kv)
	}
	for k, v := range set {
		env = append(env, k+"="+v)
	}
	// DOCKER_AGENT_DESKTOP_MCP_DIR: folders (separated like PATH) with docker-agent-desktop-mcp and the pinned MCP tools.
	if dirs := extra["DOCKER_AGENT_DESKTOP_MCP_DIR"]; dirs != "" {
		list := filepath.SplitList(dirs)
		for i := len(list) - 1; i >= 0; i-- {
			if filepath.IsAbs(list[i]) {
				env = prependPath(env, list[i])
			}
		}
	}
	return env
}

// prependPath puts dir first on PATH (Path on Windows, any case), so that agent files can start
// Docker Agent's MCP servers as `command: docker-agent-desktop-mcp` (docker-agent does not expand ${env.…} in a command).
func prependPath(env []string, dir string) []string {
	for i, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		if k == "PATH" || (isWindows() && strings.EqualFold(k, "PATH")) {
			if v == "" {
				env[i] = k + "=" + dir
			} else {
				env[i] = k + "=" + dir + string(os.PathListSeparator) + v
			}
			return env
		}
	}
	return append(env, "PATH="+dir)
}

// lockedWriter serialises writes from the stdout scanner and the stderr copier.
type lockedWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func (l *lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}

// openRuntimeLog opens runtime.log for appending. It holds prompts and paths, so the file is 0600
// and its folder 0700 (modes are not used on Windows).
func openRuntimeLog(path string) (*os.File, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if !isWindows() {
		_ = os.Chmod(dir, 0o700)
	}
	rotateRuntimeLog(path, maxRuntimeLog, keepRuntimeLog)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	if !isWindows() {
		_ = f.Chmod(0o600)
	}
	return f, nil
}

// rotateRuntimeLog keeps only the last keep bytes (from a line start) once the file is larger than
// limit. Writers append (docker-agent writes its stderr straight into the file), so they continue
// at the new end. Lines written during the rotation itself may be lost; that is accepted.
func rotateRuntimeLog(path string, limit, keep int64) {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.Size() <= limit {
		return
	}
	tail := make([]byte, keep)
	n, err := f.ReadAt(tail, st.Size()-keep)
	if err != nil && err != io.EOF {
		return
	}
	tail = tail[:n]
	if i := bytes.IndexByte(tail, '\n'); i >= 0 && i < len(tail)-1 {
		tail = tail[i+1:]
	}
	if f.Truncate(0) != nil {
		return
	}
	_, _ = f.WriteAt(tail, 0)
}

// runtimeProc is a started docker-agent.
type runtimeProc struct {
	cmd    *exec.Cmd
	addr   chan string   // receives the address from "Listening on <addr>"
	exited chan struct{} // closed when the process has exited
	code   int
}

// startRuntime starts docker-agent with real files as stdout and stderr: stderr goes straight into
// the log file, stdout through a pipe that only the child holds open. Wait runs at once, so the
// exit is noticed even while a grandchild (a shell command) still holds an inherited handle.
func startRuntime(c *serveConfig, token string, logFile *os.File, logw io.Writer) (*runtimeProc, error) {
	cmd := exec.Command(c.Runtime, runtimeArgs(c, token)...)
	cmd.Env = engineEnv(os.Environ(), c)
	cmd.Dir = c.WorkingDir
	cmd.Stderr = logFile
	cmd.Stdin = nil
	pr, pw, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.Stdout = pw
	p := &runtimeProc{cmd: cmd, addr: make(chan string, 1), exited: make(chan struct{})}
	started := make(chan error, 1)
	// startChild runs fn on a goroutine locked to its OS thread for the life of the child
	// (Linux: Pdeathsig belongs to the thread that started the child).
	go startChild(cmd, started, func() {
		err := cmd.Wait()
		p.code = 0
		if cmd.ProcessState != nil {
			p.code = cmd.ProcessState.ExitCode()
		} else if err != nil {
			p.code = -1
		}
		close(p.exited)
	})
	err = <-started
	_ = pw.Close() // the child has its own copy
	if err != nil {
		_ = pr.Close()
		return nil, err
	}
	go func() {
		defer pr.Close()
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		sent := false
		for sc.Scan() {
			line := sc.Text()
			_, _ = io.WriteString(logw, line+"\n")
			if !sent {
				if rest, ok := strings.CutPrefix(strings.TrimSpace(line), "Listening on "); ok {
					p.addr <- strings.TrimSpace(rest)
					sent = true
				}
			}
		}
		_, _ = io.Copy(logw, pr)
	}()
	return p, nil
}

func (p *runtimeProc) pid() int { return p.cmd.Process.Pid }

// waitReady waits for "Listening on" and then for GET /health to answer 200.
func (p *runtimeProc) waitReady(deadline time.Time) (string, error) {
	var addr string
	select {
	case addr = <-p.addr:
	case <-p.exited:
		return "", fmt.Errorf("docker-agent exited during startup with code %d (see runtime.log)", p.code)
	case <-time.After(time.Until(deadline)):
		return "", errors.New("docker-agent did not start listening within 30 s (see runtime.log)")
	}
	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{Proxy: nil}}
	for {
		resp, err := client.Get("http://" + addr + "/health")
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return addr, nil
			}
		}
		select {
		case <-p.exited:
			return "", fmt.Errorf("docker-agent exited during startup with code %d (see runtime.log)", p.code)
		case <-time.After(100 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			return "", errors.New("docker-agent did not become healthy within 30 s (see runtime.log)")
		}
	}
}

// startupLimit is a variable so tests can shorten it.
var startupLimit = 30 * time.Second

// runServe implements `docker-agent-desktop-bridge serve`.
func runServe(stdin io.Reader, out *emitter) int { return runServeMode(stdin, out, false) }
func runServeMode(stdin io.Reader, out *emitter, detached bool) int {
	br := bufio.NewReader(stdin)
	line, err := br.ReadString('\n')
	if err != nil && strings.TrimSpace(line) == "" {
		return out.fail("serve: no config line on stdin: %v", err)
	}
	var cfg serveConfig
	if err := json.Unmarshal([]byte(line), &cfg); err != nil {
		return out.fail("serve: invalid config line: %v", err)
	}
	if err := cfg.validate(); err != nil {
		return out.fail("serve: %v", err)
	}
	if err := prepareProcessTree(); err != nil {
		return out.fail("serve: %v", err)
	}
	// A window and the managed service never share a session database (windows may share one).
	owner, err := acquireDBOwner(cfg.SessionDB, detached)
	if err != nil {
		return out.fail("serve: %v", err)
	}
	defer owner.release()
	runtimeToken, err := randomToken()
	if err != nil {
		return out.fail("serve: %v", err)
	}
	bridgeToken, err := randomToken()
	if err != nil {
		return out.fail("serve: %v", err)
	}

	logFile, err := openRuntimeLog(cfg.LogFile)
	if err != nil {
		return out.fail("serve: opening runtime log: %v", err)
	}
	defer logFile.Close()
	logw := &lockedWriter{w: logFile}
	if detached {
		cfg.serviceMarker = cfg.SessionDB
		// A service that was killed (SIGKILL, out of memory) cannot stop the shell commands its
		// docker-agent started; they would go on changing files after the run was marked
		// interrupted. Stop them before this service starts its own docker-agent.
		if old, err := readEndpoint(endpointPath(cfg.SessionDB)); err == nil && old.PID > 0 && old.PID != os.Getpid() {
			if n := sweepServiceLeftovers(old.PID, cfg.SessionDB); n > 0 {
				fmt.Fprintf(logw, "serve-managed: stopped %d process(es) left running by the previous service (pid %d)\n", n, old.PID)
			}
		}
	}

	// Every reason to stop is watched before docker-agent starts, so closing the window during
	// the start-up also ends it.
	sigs := make(chan os.Signal, 1)
	stopOn := stopSignals()
	if detached {
		// The service outlives the terminal that started it: closing that terminal (SIGHUP) does
		// not stop it; SIGINT, SIGTERM and POST /desktop/v1/service/shutdown do.
		signal.Ignore(syscall.SIGHUP)
		kept := stopOn[:0]
		for _, s := range stopOn {
			if s != syscall.SIGHUP {
				kept = append(kept, s)
			}
		}
		stopOn = kept
	}
	signal.Notify(sigs, stopOn...)
	ignoreBrokenPipe()
	stdinEOF := make(chan struct{})
	if !detached {
		go func() {
			_, _ = io.Copy(io.Discard, br) // stdin is the lifeline: EOF means stop
			close(stdinEOF)
		}()
	}
	hostGone := make(chan struct{})
	if !detached && cfg.HostPid > 0 {
		go func() {
			for {
				if !processAlive(cfg.HostPid) {
					close(hostGone)
					return
				}
				time.Sleep(hostCheckEvery)
			}
		}()
	}

	rt, err := startRuntime(&cfg, runtimeToken, logFile, logw)
	if err != nil {
		return out.fail("serve: starting docker-agent: %v", err)
	}
	type readyResult struct {
		addr string
		err  error
	}
	readyCh := make(chan readyResult, 1)
	go func() {
		a, e := rt.waitReady(time.Now().Add(startupLimit))
		readyCh <- readyResult{a, e}
	}()
	var addr string
	select {
	case r := <-readyCh:
		if r.err != nil {
			stopTree(rt)
			return out.fail("serve: %v", r.err)
		}
		addr = r.addr
	case s := <-sigs:
		stopTree(rt)
		return out.fail("serve: stopped by %v during startup", s)
	case <-stdinEOF:
		stopTree(rt)
		return out.fail("serve: stdin closed during startup")
	case <-hostGone:
		stopTree(rt)
		return out.fail("serve: the app exited during startup")
	}

	target, err := url.Parse("http://" + addr)
	if err != nil {
		stopTree(rt)
		return out.fail("serve: bad runtime address %q", addr)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		stopTree(rt)
		return out.fail("serve: listen: %v", err)
	}
	var mgr *managed.Manager
	var extra http.Handler
	var svcStop chan struct{} // nil (never ready) for a window's helper
	started := time.Now().UTC()
	if detached && cfg.UpdateHome != "" {
		// The daily update check (update.go); it only writes update-check.json for the window.
		updates, stopUpdates := context.WithCancel(context.Background())
		defer stopUpdates()
		go runUpdateLoop(updates, cfg.UpdateHome, logw)
	}
	if detached {
		mgr, err = managed.New(filepath.Join(filepath.Dir(cfg.SessionDB), "managed-runs"), target.String(), runtimeToken)
		if err != nil {
			ln.Close()
			stopTree(rt)
			return out.fail("serve-managed: %v", err)
		}
		svc := newManagedService(mgr, cfg, map[string]any{"pid": os.Getpid(), "runtimePid": rt.pid(), "started": started, "version": version, "sessionDb": cfg.SessionDB, "workingDir": cfg.WorkingDir, "agentsDir": cfg.AgentsDir})
		svcStop = svc.stop
		extra = svc
	}
	srv := &http.Server{
		Handler:           newProxyMode(target, runtimeToken, bridgeToken, cfg.AllowedOrigin, detached, extra),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() { _ = srv.Serve(ln) }()

	port := ln.Addr().(*net.TCPAddr).Port
	if detached {
		// The token goes only into the private endpoint file, never to stdout (a service's
		// stdout usually ends up in a log such as the systemd journal).
		stale, err := writeEndpoint(cfg.SessionDB, managedEndpoint{
			Version: 1, URL: fmt.Sprintf("http://127.0.0.1:%d", port), Token: bridgeToken,
			PID: os.Getpid(), RuntimePID: rt.pid(), SessionDB: cfg.SessionDB, Started: started,
		})
		if err != nil {
			_ = srv.Close()
			mgr.Close()
			stopTree(rt)
			return out.fail("serve-managed: writing %s: %v", endpointPath(cfg.SessionDB), err)
		}
		defer removeEndpoint(cfg.SessionDB, os.Getpid())
		out.emit(map[string]any{"event": "ready", "port": port, "pid": os.Getpid(), "runtimePid": rt.pid(), "endpointFile": endpointPath(cfg.SessionDB), "replacedStale": stale})
	} else {
		out.emit(map[string]any{
			"event":      "ready",
			"port":       port,
			"token":      bridgeToken,
			"pid":        os.Getpid(),
			"runtimePid": rt.pid(),
		})
	}

	housekeeping := time.NewTicker(logCheckEvery)
	defer housekeeping.Stop()
	code := 0
loop:
	for {
		select {
		case <-stdinEOF:
			break loop
		case <-hostGone:
			break loop
		case <-sigs:
			break loop
		case <-svcStop:
			break loop
		case <-rt.exited:
			out.emit(map[string]any{"event": "runtime-exit", "code": rt.code})
			code = 1
			break loop
		case <-housekeeping.C:
			rotateRuntimeLog(cfg.LogFile, maxRuntimeLog, keepRuntimeLog)
			reapOrphans(rt.pid())
		}
	}
	_ = srv.Close()
	if mgr != nil {
		mgr.Close()
	}
	stopTree(rt)
	closeBrowserSession(cfg.Env)
	return code
}
