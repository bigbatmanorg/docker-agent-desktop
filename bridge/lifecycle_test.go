package main

// Lifecycle tests of `docker-agent-desktop-bridge serve` with a fake docker-agent (testdata/fakeruntime): stopping
// during start-up, the host process disappearing, signals, the start-up timeout, and docker-agent
// exiting after ready while a grandchild still holds its output.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

var (
	fakeOnce sync.Once
	fakeBin  string
	fakeErr  error
)

func buildFake(t *testing.T) string {
	fakeOnce.Do(func() {
		dir, err := os.MkdirTemp("", "docker-agent-desktop-fake-runtime-")
		if err != nil {
			fakeErr = err
			return
		}
		fakeBin = filepath.Join(dir, "fake-runtime")
		if runtime.GOOS == "windows" {
			fakeBin += ".exe"
		}
		if out, err := exec.Command("go", "build", "-o", fakeBin, "./testdata/fakeruntime").CombinedOutput(); err != nil {
			fakeErr = fmt.Errorf("go build fake: %v\n%s", err, out)
		}
	})
	if fakeErr != nil {
		t.Fatal(fakeErr)
	}
	return fakeBin
}

type served struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	events  chan map[string]any
	done    chan struct{}
	pidfile string
}

func fakeConfig(t *testing.T, fake string, hostPid int) serveConfig {
	root := t.TempDir()
	return serveConfig{
		Runtime: fake, AgentsDir: root, WorkingDir: root, SessionDB: filepath.Join(root, "s.db"),
		ConfigDir: root, DataDir: root, CacheDir: root, AllowedOrigin: integrationOrigin,
		LogFile: filepath.Join(root, "runtime.log"), HostPid: hostPid,
	}
}

func startServed(t *testing.T, mode string, hostPid int) *served {
	bin := buildHelper(t)
	cfg := fakeConfig(t, buildFake(t), hostPid)
	s := &served{events: make(chan map[string]any, 16), done: make(chan struct{}), pidfile: filepath.Join(t.TempDir(), "pids")}
	s.cmd = exec.Command(bin, "serve")
	s.cmd.Env = append(os.Environ(), "FAKE_MODE="+mode, "FAKE_PIDFILE="+s.pidfile)
	s.stdin, _ = s.cmd.StdinPipe()
	stdout, _ := s.cmd.StdoutPipe()
	if err := s.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	line, _ := json.Marshal(cfg)
	_, _ = s.stdin.Write(append(line, '\n'))
	go func() {
		sc := bufio.NewScanner(stdout)
		for sc.Scan() {
			var ev map[string]any
			if json.Unmarshal(sc.Bytes(), &ev) == nil {
				s.events <- ev
			}
		}
	}()
	go func() { _ = s.cmd.Wait(); close(s.done) }()
	t.Cleanup(func() {
		_ = s.stdin.Close()
		_ = s.cmd.Process.Kill()
		<-s.done
		for _, pid := range s.pids() {
			if p, err := os.FindProcess(pid); err == nil {
				_ = p.Kill()
			}
		}
	})
	return s
}

// pids: the fake runtime processes that started (from the pid file).
func (s *served) pids() []int {
	b, _ := os.ReadFile(s.pidfile)
	var out []int
	for _, f := range strings.Fields(string(b)) {
		if n, err := strconv.Atoi(f); err == nil {
			out = append(out, n)
		}
	}
	return out
}

func (s *served) waitEvent(t *testing.T, name string, limit time.Duration) map[string]any {
	t.Helper()
	deadline := time.After(limit)
	for {
		select {
		case ev := <-s.events:
			if ev["event"] == name {
				return ev
			}
		case <-deadline:
			t.Fatalf("no %q event within %v", name, limit)
		}
	}
}

func (s *served) waitPids(t *testing.T, n int) []int {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if p := s.pids(); len(p) >= n {
			return p
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("fewer than %d fake processes started", n)
	return nil
}

func (s *served) expectStopped(t *testing.T, limit time.Duration) {
	t.Helper()
	select {
	case <-s.done:
	case <-time.After(limit):
		t.Fatalf("helper still running after %v", limit)
	}
	for _, pid := range s.pids() {
		if !waitGone(pid, 3*time.Second) {
			t.Errorf("fake process %d still running", pid)
		}
	}
}

// H4: closing stdin while docker-agent is still starting stops both.
func TestStopDuringStartup(t *testing.T) {
	s := startServed(t, "slow", 0)
	s.waitPids(t, 1)
	_ = s.stdin.Close()
	s.expectStopped(t, 2*time.Second)
}

// H4: the host process disappearing during start-up stops both.
func TestHostGoneDuringStartup(t *testing.T) {
	host := exec.Command(buildFake(t))
	host.Env = append(os.Environ(), "FAKE_MODE=hold")
	if err := host.Start(); err != nil {
		t.Fatal(err)
	}
	s := startServed(t, "slow", host.Process.Pid)
	s.waitPids(t, 1)
	_ = host.Process.Kill()
	_ = host.Wait()
	s.expectStopped(t, 2*time.Second+hostCheckEvery)
}

// The host process disappearing after ready stops both.
func TestHostGoneAfterReady(t *testing.T) {
	host := exec.Command(buildFake(t))
	host.Env = append(os.Environ(), "FAKE_MODE=hold")
	if err := host.Start(); err != nil {
		t.Fatal(err)
	}
	s := startServed(t, "ready", host.Process.Pid)
	s.waitEvent(t, "ready", 10*time.Second)
	_ = host.Process.Kill()
	_ = host.Wait()
	s.expectStopped(t, 3*time.Second+hostCheckEvery)
}

// SIGTERM and SIGHUP stop the helper and docker-agent like SIGINT does.
func TestStopSignals(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Linux only")
	}
	for _, sig := range []syscall.Signal{syscall.SIGTERM, syscall.SIGHUP} {
		t.Run(sig.String(), func(t *testing.T) {
			s := startServed(t, "ready", 0)
			s.waitEvent(t, "ready", 10*time.Second)
			_ = s.cmd.Process.Signal(sig)
			s.expectStopped(t, 3*time.Second)
		})
	}
}

// H2: docker-agent exiting after ready is reported even while a grandchild still holds the
// inherited stdout and stderr; the grandchild is stopped too.
func TestRuntimeExitAfterReadyWithGrandchild(t *testing.T) {
	s := startServed(t, "exit-after-ready", 0)
	s.waitEvent(t, "ready", 10*time.Second)
	ev := s.waitEvent(t, "runtime-exit", 5*time.Second)
	if ev["code"] != float64(3) {
		t.Errorf("code %v", ev["code"])
	}
	s.waitPids(t, 2)
	if runtime.GOOS == "windows" {
		s.expectStopped(t, 5*time.Second) // the Job Object ends the grandchild with the helper
	} else {
		s.expectStopped(t, 8*time.Second)
	}
}

// The start-up limit: a docker-agent that never prints "Listening on" fails with a clear message
// and is stopped. Run in-process with a short limit.
func TestStartupTimeout(t *testing.T) {
	old := startupLimit
	startupLimit = 500 * time.Millisecond
	t.Cleanup(func() { startupLimit = old })
	cfg := fakeConfig(t, buildFake(t), 0)
	pidfile := filepath.Join(t.TempDir(), "pids")
	t.Setenv("FAKE_MODE", "silent")
	t.Setenv("FAKE_PIDFILE", pidfile)
	line, _ := json.Marshal(cfg)
	pr, pw := io.Pipe()
	go func() { _, _ = pw.Write(append(line, '\n')) }()
	t.Cleanup(func() { pw.Close() })
	var out strings.Builder
	code := runServe(pr, newEmitter(&out))
	if code != 1 || !strings.Contains(out.String(), "did not start listening within 30 s") {
		t.Fatalf("code %d output %s", code, out.String())
	}
	b, _ := os.ReadFile(pidfile)
	pid, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	if pid == 0 || !waitGone(pid, 3*time.Second) {
		t.Fatalf("fake runtime %d still running", pid)
	}
}
