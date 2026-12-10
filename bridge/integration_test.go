package main

// Integration test against the real docker-agent binary (roadmap milestone 2, step 5).
// Skipped unless DOCKER_AGENT_DESKTOP_RUNTIME points at the pinned docker-agent.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// ---- mock model -------------------------------------------------------------------------------

type mockModel struct {
	srv       *httptest.Server
	cancelled atomic.Int32 // requests whose context ended before the stream was complete
}

var scenarioRe = regexp.MustCompile(`\[\[(\w+)\]\]`)

func startMockModel(t *testing.T) *mockModel {
	m := &mockModel{}
	m.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			http.NotFound(w, r)
			return
		}
		var body struct {
			Model    string `json:"model"`
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad json", 400)
			return
		}
		text := func(raw json.RawMessage) string {
			var s string
			if json.Unmarshal(raw, &s) == nil {
				return s
			}
			var parts []struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(raw, &parts)
			var b strings.Builder
			for _, p := range parts {
				b.WriteString(p.Text)
			}
			return b.String()
		}
		last, isTitle := "", false
		for _, msg := range body.Messages {
			c := text(msg.Content)
			if msg.Role == "user" {
				last = c
			}
			if msg.Role == "system" && strings.Contains(c, "generates concise, descriptive titles") {
				isTitle = true
			}
		}
		chunks, delay := []string{"Hello", ", ", "naïve ", "wörld ", "🚀", "!"}, 150*time.Millisecond
		if isTitle {
			chunks, delay = []string{"Mock title"}, 0
		} else if sm := scenarioRe.FindStringSubmatch(last); sm != nil && sm[1] == "slow" {
			chunks, delay = nil, 100*time.Millisecond
			for i := 0; i < 200; i++ {
				chunks = append(chunks, fmt.Sprintf("tick%d ", i))
			}
		}
		model := body.Model
		if model == "" {
			model = "mock-model"
		}
		frame := func(delta map[string]any, finish any) string {
			b, _ := json.Marshal(map[string]any{"id": "chatcmpl-mock", "object": "chat.completion.chunk", "created": 0, "model": model,
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}}})
			return "data: " + string(b) + "\n\n"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fl := w.(http.Flusher)
		send := func(s string) bool {
			if _, err := io.WriteString(w, s); err != nil {
				return false
			}
			fl.Flush()
			return true
		}
		send(frame(map[string]any{"role": "assistant", "content": ""}, nil))
		for _, c := range chunks {
			if !send(frame(map[string]any{"content": c}, nil)) {
				m.cancelled.Add(1)
				return
			}
			if delay > 0 {
				select {
				case <-r.Context().Done():
					m.cancelled.Add(1)
					return
				case <-time.After(delay):
				}
			}
		}
		send(frame(map[string]any{}, "stop"))
		send("data: [DONE]\n\n")
	}))
	t.Cleanup(m.srv.Close)
	return m
}

// ---- helper process ---------------------------------------------------------------------------

var (
	buildOnce sync.Once
	helperBin string
	buildErr  error
)

func buildHelper(t *testing.T) string {
	buildOnce.Do(func() {
		dir, err := os.MkdirTemp("", "docker-agent-desktop-bridge-test-")
		if err != nil {
			buildErr = err
			return
		}
		helperBin = filepath.Join(dir, "docker-agent-desktop-bridge")
		if runtime.GOOS == "windows" {
			helperBin += ".exe"
		}
		out, err := exec.Command("go", "build", "-o", helperBin, ".").CombinedOutput()
		if err != nil {
			buildErr = fmt.Errorf("go build: %v\n%s", err, out)
		}
	})
	if buildErr != nil {
		t.Fatal(buildErr)
	}
	return helperBin
}

type helper struct {
	cmd        *exec.Cmd
	stdin      io.WriteCloser
	port       int
	token      string
	pid        int
	runtimePid int
	done       chan struct{} // closed when the helper process has exited
	stderr     *bytes.Buffer
}

type env struct {
	model      *mockModel
	root       string
	workDir    string
	agentsDir  string
	configDir  string
	runtimeBin string
}

const integrationOrigin = "http://127.0.0.1:41234"

func newEnv(t *testing.T) *env {
	rt := os.Getenv("DOCKER_AGENT_DESKTOP_RUNTIME")
	if rt == "" {
		t.Skip("DOCKER_AGENT_DESKTOP_RUNTIME not set")
	}
	rt, _ = filepath.Abs(rt)
	e := &env{model: startMockModel(t), root: t.TempDir(), runtimeBin: rt}
	e.workDir = filepath.Join(e.root, "proj")
	e.agentsDir = filepath.Join(e.root, "agents")
	e.configDir = filepath.Join(e.root, "engine", "config")
	for _, d := range []string{e.workDir, e.agentsDir, e.configDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	agent := "agents:\n  root:\n    model: auto\n    description: Integration test agent\n    instruction: You are a test agent.\n"
	if err := os.WriteFile(filepath.Join(e.agentsDir, "mock.yaml"), []byte(agent), 0o644); err != nil {
		t.Fatal(err)
	}
	baseURL, _ := json.Marshal(e.model.srv.URL + "/v1")
	cfg := "version: v1\nproviders:\n  endpoint:\n    api_type: openai_chatcompletions\n    base_url: " + string(baseURL) + "\n"
	if err := os.WriteFile(filepath.Join(e.configDir, "config.yaml"), []byte(cfg), 0o644); err != nil {
		t.Fatal(err)
	}
	return e
}

func (e *env) startHelper(t *testing.T, name string) *helper {
	bin := buildHelper(t)
	cfg := serveConfig{
		Runtime: e.runtimeBin, AgentsDir: e.agentsDir, WorkingDir: e.workDir,
		SessionDB: filepath.Join(e.root, name+"-sessions.db"), ConfigDir: e.configDir,
		DataDir: filepath.Join(e.root, "engine", "data"), CacheDir: filepath.Join(e.root, "engine", "cache"),
		Env:           map[string]string{"DOCKER_AGENT_DEFAULT_MODEL": "endpoint/mock-model"},
		AllowedOrigin: integrationOrigin, LogFile: filepath.Join(e.root, name+"-runtime.log"), HostPid: os.Getpid(),
	}
	line, _ := json.Marshal(cfg)
	cmd := exec.Command(bin, "serve")
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	h := &helper{cmd: cmd, stdin: stdin, done: make(chan struct{}), stderr: &bytes.Buffer{}}
	cmd.Stderr = h.stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := stdin.Write(append(line, '\n')); err != nil {
		t.Fatal(err)
	}
	ready := make(chan map[string]any, 1)
	go func() {
		sc := bufio.NewScanner(stdout)
		for sc.Scan() {
			for _, c := range sc.Bytes() {
				if c >= 0x80 {
					t.Errorf("non-ASCII output line: %s", sc.Text())
				}
			}
			var ev map[string]any
			if json.Unmarshal(sc.Bytes(), &ev) == nil {
				t.Logf("%s helper: %s", name, sc.Text())
				if ev["event"] == "ready" || ev["event"] == "error" {
					ready <- ev
				}
			}
		}
	}()
	go func() { _ = cmd.Wait(); close(h.done) }()
	select {
	case ev := <-ready:
		if ev["event"] != "ready" {
			logTail, _ := os.ReadFile(cfg.LogFile)
			t.Fatalf("helper error: %v\nruntime.log:\n%s", ev["message"], logTail)
		}
		h.port = int(ev["port"].(float64))
		h.token = ev["token"].(string)
		h.pid = int(ev["pid"].(float64))
		h.runtimePid = int(ev["runtimePid"].(float64))
	case <-time.After(45 * time.Second):
		t.Fatalf("no ready line within 45 s; stderr: %s", h.stderr)
	}
	t.Cleanup(func() {
		_ = stdin.Close()
		_ = cmd.Process.Kill()
		select {
		case <-h.done:
		case <-time.After(10 * time.Second):
		}
		waitGone(h.runtimePid, 10*time.Second)
	})
	return h
}

func (h *helper) url(path string) string { return fmt.Sprintf("http://127.0.0.1:%d%s", h.port, path) }

func (h *helper) request(t *testing.T, ctx context.Context, method, path string, body any) *http.Response {
	t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequestWithContext(ctx, method, h.url(path), rd)
	req.Header.Set("Authorization", "Bearer "+h.token)
	req.Header.Set("Origin", integrationOrigin)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	return resp
}

func (h *helper) getJSON(t *testing.T, method, path string, body any, into any) {
	t.Helper()
	resp := h.request(t, context.Background(), method, path, body)
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		t.Fatalf("%s %s: HTTP %d: %s", method, path, resp.StatusCode, b)
	}
	if into != nil {
		if err := json.Unmarshal(b, into); err != nil {
			t.Fatalf("%s %s: %v: %s", method, path, err, b)
		}
	}
}

func (h *helper) createSession(t *testing.T, dir string) string {
	var s struct {
		ID string `json:"id"`
	}
	h.getJSON(t, http.MethodPost, "/api/sessions", map[string]any{"working_dir": dir}, &s)
	if s.ID == "" {
		t.Fatal("no session id")
	}
	return s.ID
}

// readEvents reads `data: <json>` events until the body ends or stop returns true.
func readEvents(r io.Reader, stop func(ev map[string]any) bool) []map[string]any {
	var evs []map[string]any
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		data, ok := strings.CutPrefix(sc.Text(), "data: ")
		if !ok {
			continue
		}
		var ev map[string]any
		if json.Unmarshal([]byte(data), &ev) != nil {
			continue
		}
		evs = append(evs, ev)
		if stop != nil && stop(ev) {
			break
		}
	}
	return evs
}

func waitGone(pid int, limit time.Duration) bool {
	deadline := time.Now().Add(limit)
	for time.Now().Before(deadline) {
		if !processAlive(pid) {
			return true
		}
		time.Sleep(100 * time.Millisecond)
	}
	return !processAlive(pid)
}

func waitExit(h *helper, limit time.Duration) bool {
	select {
	case <-h.done:
		return true
	case <-time.After(limit):
		return false
	}
}

// ---- the test ---------------------------------------------------------------------------------

func TestIntegration(t *testing.T) {
	e := newEnv(t)
	h := e.startHelper(t, "main")

	t.Run("1 agents through the helper", func(t *testing.T) {
		var agents []struct {
			Name        string `json:"name"`
			Description string `json:"description"`
		}
		h.getJSON(t, http.MethodGet, "/api/agents", nil, &agents)
		if len(agents) != 1 || agents[0].Name != "mock" || agents[0].Description != "Integration test agent" {
			t.Fatalf("agents = %+v", agents)
		}
	})

	t.Run("2 streamed run", func(t *testing.T) {
		id := h.createSession(t, e.workDir)
		resp := h.request(t, context.Background(), http.MethodPost, "/api/sessions/"+id+"/agent/mock",
			map[string]any{"messages": []any{map[string]any{"role": "user", "content": "hi"}}})
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			b, _ := io.ReadAll(resp.Body)
			t.Fatalf("run: HTTP %d %s", resp.StatusCode, b)
		}
		evs := readEvents(resp.Body, nil)
		var text strings.Builder
		for _, ev := range evs {
			if ev["type"] == "agent_choice" {
				c, _ := ev["content"].(string)
				text.WriteString(c)
			}
			if ev["type"] == "error" {
				t.Errorf("error event: %v", ev)
			}
		}
		if text.String() != "Hello, naïve wörld 🚀!" {
			t.Errorf("text = %q", text.String())
		}
		if len(evs) == 0 || evs[len(evs)-1]["type"] != "stream_stopped" {
			t.Errorf("last event = %v", evs[len(evs)-1])
		}
	})

	t.Run("3 abort a slow run", func(t *testing.T) {
		id := h.createSession(t, e.workDir)
		before := e.model.cancelled.Load()
		ctx, cancel := context.WithCancel(context.Background())
		resp := h.request(t, ctx, http.MethodPost, "/api/sessions/"+id+"/agent/mock",
			map[string]any{"messages": []any{map[string]any{"role": "user", "content": "[[slow]] go"}}})
		readEvents(resp.Body, func(ev map[string]any) bool { return ev["type"] == "agent_choice" })
		cancel()
		resp.Body.Close()
		deadline := time.Now().Add(3 * time.Second)
		streaming := true
		for time.Now().Before(deadline) {
			var st struct {
				Streaming bool `json:"streaming"`
			}
			h.getJSON(t, http.MethodGet, "/api/sessions/"+id+"/status", nil, &st)
			if !st.Streaming && e.model.cancelled.Load() > before {
				streaming = false
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		if streaming {
			t.Fatalf("within 3 s: still streaming or the mock saw no cancelled request (cancelled=%d)", e.model.cancelled.Load()-before)
		}
	})

	t.Run("4 token and origin checks", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodGet, h.url("/api/agents"), nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("no token: HTTP %d", resp.StatusCode)
		}
		req, _ = http.NewRequest(http.MethodGet, h.url("/api/agents"), nil)
		req.Header.Set("Authorization", "Bearer "+h.token)
		req.Header.Set("Origin", "http://127.0.0.1:5555")
		resp, err = http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("foreign origin: HTTP %d", resp.StatusCode)
		}
	})

	t.Run("5 closing stdin stops both", func(t *testing.T) {
		_ = h.stdin.Close()
		start := time.Now()
		if !waitExit(h, 10*time.Second) {
			t.Fatal("helper still running 10 s after stdin closed")
		}
		if !waitGone(h.runtimePid, 10*time.Second) {
			t.Fatalf("runtime pid %d still running", h.runtimePid)
		}
		t.Logf("helper %d and runtime %d gone after %v", h.pid, h.runtimePid, time.Since(start))
	})

	t.Run("6 hard kill of the helper stops the runtime", func(t *testing.T) {
		h2 := e.startHelper(t, "kill")
		if err := h2.cmd.Process.Kill(); err != nil { // SIGKILL / TerminateProcess
			t.Fatal(err)
		}
		start := time.Now()
		waitExit(h2, 10*time.Second)
		if !waitGone(h2.runtimePid, 10*time.Second) {
			t.Fatalf("runtime pid %d still running 10 s after the helper was killed", h2.runtimePid)
		}
		t.Logf("runtime %d gone %v after the helper was killed", h2.runtimePid, time.Since(start))
	})

	t.Run("7 SIGINT stops both", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("Linux only")
		}
		h3 := e.startHelper(t, "sigint")
		if err := h3.cmd.Process.Signal(syscall.SIGINT); err != nil {
			t.Fatal(err)
		}
		if !waitExit(h3, 10*time.Second) {
			t.Fatal("helper still running 10 s after SIGINT")
		}
		if !waitGone(h3.runtimePid, 10*time.Second) {
			t.Fatalf("runtime pid %d still running", h3.runtimePid)
		}
		t.Logf("helper %d and runtime %d gone after SIGINT", h3.pid, h3.runtimePid)
	})
}
