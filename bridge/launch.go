package main

// `docker-agent-desktop-bridge managed-launch`: one config line, the same as `serve` reads, on stdin. It attaches to
// the managed service that already owns the session database, or starts one detached from the
// caller (Linux: its own session, and its own systemd user scope when a user manager runs, so
// closing the app or its terminal does not stop it; Windows: a detached process outside the
// caller's job). It prints one line {"event":"ready","endpointFile","pid","attached"}; the token
// stays in the endpoint file (0600), never on a command line or in output.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// launchLimit is how long managed-launch waits for a started service. A variable for tests.
var launchLimit = 60 * time.Second

type serviceInfo struct {
	PID        int    `json:"pid"`
	SessionDB  string `json:"sessionDb"`
	ActiveRuns int    `json:"activeRuns"`
}

// probeService asks a descriptor's service who it is.
func probeService(e managedEndpoint) (serviceInfo, error) {
	var info serviceInfo
	req, err := http.NewRequest(http.MethodGet, e.URL+"/desktop/v1/service", nil)
	if err != nil {
		return info, err
	}
	req.Header.Set("Authorization", "Bearer "+e.Token)
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil}}
	res, err := client.Do(req)
	if err != nil {
		return info, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return info, fmt.Errorf("the service answered %s", res.Status)
	}
	err = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&info)
	return info, err
}

// liveService returns the service named in sessionDB's endpoint file when it answers and owns
// that database.
func liveService(sessionDB string) (managedEndpoint, serviceInfo, bool) {
	e, err := readEndpoint(endpointPath(sessionDB))
	if err != nil {
		return e, serviceInfo{}, false
	}
	info, err := probeService(e)
	if err != nil || filepath.Clean(info.SessionDB) != filepath.Clean(sessionDB) {
		return e, info, false
	}
	return e, info, true
}

func runManagedLaunch(stdin io.Reader, out *emitter) int {
	line, err := bufio.NewReader(stdin).ReadString('\n')
	if err != nil && strings.TrimSpace(line) == "" {
		return out.fail("managed-launch: no config line on stdin: %v", err)
	}
	var cfg serveConfig
	if err := json.Unmarshal([]byte(line), &cfg); err != nil {
		return out.fail("managed-launch: invalid config line: %v", err)
	}
	if err := cfg.validate(); err != nil {
		return out.fail("managed-launch: %v", err)
	}
	if e, _, ok := liveService(cfg.SessionDB); ok {
		out.emit(map[string]any{"event": "ready", "attached": true, "pid": e.PID, "endpointFile": endpointPath(cfg.SessionDB)})
		return 0
	}
	self, err := os.Executable()
	if err != nil {
		return out.fail("managed-launch: %v", err)
	}
	logPath := filepath.Join(filepath.Dir(cfg.SessionDB), "managed-service.log")
	logf, err := openRuntimeLog(logPath)
	if err != nil {
		return out.fail("managed-launch: opening %s: %v", logPath, err)
	}
	defer logf.Close()
	start, _ := logf.Seek(0, io.SeekEnd)
	fmt.Fprintf(logf, "--- %s managed-launch: starting the service\n", time.Now().UTC().Format(time.RFC3339))

	cmd := detachedCommand(self, cfg.SessionDB)
	cmd.Dir = cfg.WorkingDir
	cmd.Stdout = logf
	cmd.Stderr = logf
	pr, in, err := os.Pipe()
	if err != nil {
		return out.fail("managed-launch: %v", err)
	}
	cmd.Stdin = pr
	cmd, detached, err := startDetached(cmd)
	_ = pr.Close() // the service has its own copy
	if err != nil {
		_ = in.Close()
		return out.fail("managed-launch: starting the service: %v", err)
	}
	// The service reads one line and then ignores stdin; the pipe is closed right after.
	_, werr := io.WriteString(in, strings.TrimRight(line, "\r\n")+"\n")
	_ = in.Close()
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	if werr != nil {
		return out.fail("managed-launch: passing the configuration: %v", werr)
	}
	deadline := time.Now().Add(launchLimit)
	for {
		if e, err := readEndpoint(endpointPath(cfg.SessionDB)); err == nil && e.PID == cmd.Process.Pid {
			if _, err := probeService(e); err == nil {
				out.emit(map[string]any{"event": "ready", "attached": false, "detached": detached, "pid": e.PID, "endpointFile": endpointPath(cfg.SessionDB)})
				_ = cmd.Process.Release()
				return 0
			}
		}
		select {
		case <-exited:
			return out.fail("managed-launch: the service stopped during startup: %s", serviceError(logPath, start))
		case <-time.After(100 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			return out.fail("managed-launch: the service did not become ready within %s (see %s)", launchLimit, logPath)
		}
	}
}

// serviceError is the last error the service printed (one JSON line per event) after offset.
func serviceError(logPath string, offset int64) string {
	b, err := os.ReadFile(logPath)
	if err != nil || int64(len(b)) < offset {
		return "see " + logPath
	}
	msg := ""
	for _, l := range strings.Split(string(b[offset:]), "\n") {
		var ev struct {
			Event   string `json:"event"`
			Message string `json:"message"`
		}
		if json.Unmarshal([]byte(l), &ev) == nil && ev.Event == "error" {
			msg = strings.TrimPrefix(strings.TrimPrefix(ev.Message, "serve-managed: "), "serve: ")
		}
	}
	if msg == "" {
		return "see " + logPath
	}
	return msg
}
