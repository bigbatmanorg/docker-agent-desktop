package managed

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fakeAgent is a docker-agent stand-in: /status answers from `streaming`, the run endpoint sends
// what the test pushes into `events` and ends when it is closed.
type fakeAgent struct {
	srv       *httptest.Server
	streaming atomic.Bool
	stuck     atomic.Bool // /status says "streaming" whatever the run endpoint did
	known     atomic.Bool
	messages  atomic.Int32
	runs      atomic.Int32
	status    int // run endpoint status (0 = 200)
	events    chan string
	closedBy  chan string // "client" when the run request's context ended first
}

func newFake(t *testing.T) *fakeAgent {
	f := &fakeAgent{events: make(chan string, 64), closedBy: make(chan string, 1)}
	f.known.Store(true)
	f.messages.Store(4)
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer token" {
			http.Error(w, "unauthorized", 401)
			return
		}
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/sessions/s/status":
			// As docker-agent v1.168.1: 404 for a session that has not run on this server yet.
			if !f.known.Load() || f.runs.Load() == 0 && !f.streaming.Load() {
				http.NotFound(w, r)
				return
			}
			fmt.Fprintf(w, `{"id":"s","streaming":%v,"num_messages":%d}`, f.streaming.Load() || f.stuck.Load(), f.messages.Load())
		case r.Method == "GET" && r.URL.Path == "/api/sessions/s":
			if !f.known.Load() {
				http.NotFound(w, r)
				return
			}
			msgs := strings.TrimSuffix(strings.Repeat(`{"message":{"role":"user"}},`, int(f.messages.Load())), ",")
			fmt.Fprintf(w, `{"id":"s","messages":[%s]}`, msgs)
		case r.Method == "POST" && r.URL.Path == "/api/sessions/s/agent/a":
			f.runs.Add(1)
			if f.status != 0 {
				http.Error(w, "nope", f.status)
				return
			}
			f.streaming.Store(true)
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			for {
				select {
				case ev, ok := <-f.events:
					if !ok {
						f.streaming.Store(false)
						f.closedBy <- "server"
						return
					}
					io.WriteString(w, "data: "+ev+"\n\n")
					w.(http.Flusher).Flush()
				case <-r.Context().Done():
					f.streaming.Store(false) // upstream: a closed stream stops the run
					f.closedBy <- "client"
					return
				}
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func fast(t *testing.T) {
	old := settleLimit
	settleLimit = 500 * time.Millisecond
	t.Cleanup(func() { settleLimit = old })
}

func waitState(t *testing.T, m *Manager, id string, state string) Record {
	t.Helper()
	until := time.Now().Add(5 * time.Second)
	for time.Now().Before(until) {
		if r, _ := m.Get(id); r.State == state {
			return r
		}
		time.Sleep(10 * time.Millisecond)
	}
	r, _ := m.Get(id)
	t.Fatalf("run did not reach %s (state %s, %s)", state, r.State, r.Error)
	return Record{}
}

var msgs = json.RawMessage(`[{"role":"user","content":"hi"}]`)

func TestCompletedOnlyAfterStopAndIdle(t *testing.T) {
	fast(t)
	f := newFake(t)
	dir := t.TempDir()
	m, e := New(dir, f.srv.URL, "token")
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	q := Request{SessionID: "s", AgentID: "a", Messages: msgs, ClientKey: "k1"}
	r, existing, e := m.Start(q)
	if e != nil || existing {
		t.Fatal(e, existing)
	}
	if r.BaseMessages != 4 {
		t.Fatalf("baseMessages %d", r.BaseMessages)
	}
	// The same key returns the same run and starts nothing.
	again, existing, e := m.Start(q)
	if e != nil || !existing || again.ID != r.ID {
		t.Fatal("idempotent submit", e, existing)
	}
	// Another submission while it runs is refused.
	if _, _, e = m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs}); e == nil {
		t.Fatal("parallel run accepted")
	}
	f.events <- `{"type":"stream_started","session_id":"s"}`
	f.events <- `{"type":"tool_call_confirmation","session_id":"s"}`
	w := waitState(t, m, r.ID, "waiting")
	if w.Waiting != "tool_call_confirmation" {
		t.Fatal(w.Waiting)
	}
	f.events <- `{"type":"tool_call_response","session_id":"s"}`
	waitState(t, m, r.ID, "running")
	f.events <- `{"type":"session_title","session_id":"s","title":"T"}`
	f.events <- `{"type":"stream_stopped","session_id":"s"}`
	close(f.events)
	done := waitState(t, m, r.ID, "completed")
	if done.Ended == nil || done.Title != "T" || done.Bytes == 0 {
		t.Fatalf("%+v", done)
	}
	if f.runs.Load() != 1 {
		t.Fatalf("docker-agent saw %d runs", f.runs.Load())
	}
	b, _ := os.ReadFile(filepath.Join(dir, r.ID+".sse"))
	if !strings.HasPrefix(string(b), "data: {\"type\":\"stream_started\"") || int64(len(b)) != done.Bytes {
		t.Fatalf("journal %q", b)
	}
	// The key survives a restart.
	m.Close()
	n, e := New(dir, f.srv.URL, "token")
	if e != nil {
		t.Fatal(e)
	}
	defer n.Close()
	if rr, ex, e := n.Start(q); e != nil || !ex || rr.ID != r.ID || rr.State != "completed" {
		t.Fatal("key after restart", e, ex, rr.State)
	}
}

func TestErrorEventFails(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	r, _, e := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	if e != nil {
		t.Fatal(e)
	}
	f.events <- `{"type":"error","error":"model down"}`
	f.events <- `{"type":"stream_stopped","session_id":"s"}`
	close(f.events)
	if got := waitState(t, m, r.ID, "failed"); got.Error != "model down" {
		t.Fatal(got.Error)
	}
}

func TestEOFWithoutStopIsInterrupted(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	f.events <- `{"type":"stream_started","session_id":"s"}`
	close(f.events)
	waitState(t, m, r.ID, "interrupted")
}

func TestStillStreamingIsInterrupted(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	f.events <- `{"type":"stream_stopped","session_id":"s"}`
	// docker-agent keeps saying "streaming" after the stream ends: never "completed". (A goroutine that
	// set the flag every 5 ms raced with the fake clearing it on close and failed under load.)
	f.stuck.Store(true)
	close(f.events)
	got := waitState(t, m, r.ID, "interrupted")
	if !strings.Contains(got.Error, "still reported") {
		t.Fatal(got.Error)
	}
}

func TestCancelVerifiedAgainstNative(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	f.events <- `{"type":"tool_call_confirmation","session_id":"s"}`
	waitState(t, m, r.ID, "waiting")
	w := httptest.NewRecorder()
	m.ServeHTTP(w, httptest.NewRequest("POST", Prefix+"/"+r.ID+"/cancel", nil))
	if w.Code != 202 {
		t.Fatal(w.Code)
	}
	if by := <-f.closedBy; by != "client" {
		t.Fatal(by)
	}
	waitState(t, m, r.ID, "cancelled")
	// Cancelling an ended run is a conflict.
	w = httptest.NewRecorder()
	m.ServeHTTP(w, httptest.NewRequest("POST", Prefix+"/"+r.ID+"/cancel", nil))
	if w.Code != 409 {
		t.Fatal(w.Code)
	}
}

func TestRefusals(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	f.known.Store(false)
	w := httptest.NewRecorder()
	m.ServeHTTP(w, httptest.NewRequest("POST", Prefix, strings.NewReader(`{"sessionId":"s","agentId":"a","messages":[{}]}`)))
	if w.Code != 409 || f.runs.Load() != 0 {
		t.Fatal("unknown session", w.Code, f.runs.Load())
	}
	f.known.Store(true)
	f.streaming.Store(true)
	w = httptest.NewRecorder()
	m.ServeHTTP(w, httptest.NewRequest("POST", Prefix, strings.NewReader(`{"sessionId":"s","agentId":"a","messages":[{}]}`)))
	if w.Code != 409 || f.runs.Load() != 0 {
		t.Fatal("busy session", w.Code)
	}
	f.streaming.Store(false)
	for _, body := range []string{`{"sessionId":"../x","agentId":"a","messages":[{}]}`, `{"sessionId":"s","agentId":"a","messages":[]}`, `{"sessionId":"s","agentId":"a","messages":[{}],"x":1}`, `{"sessionId":"s","agentId":"a","messages":[{}]}{}`} {
		w = httptest.NewRecorder()
		m.ServeHTTP(w, httptest.NewRequest("POST", Prefix, strings.NewReader(body)))
		if w.Code != 400 {
			t.Fatal(body, w.Code)
		}
	}
	f.status = 500
	r, _, e := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	if e != nil {
		t.Fatal(e)
	}
	if got := waitState(t, m, r.ID, "failed"); !strings.Contains(got.Error, "refused") {
		t.Fatal(got.Error)
	}
	bad := httptest.NewRecorder()
	m.ServeHTTP(bad, httptest.NewRequest("GET", Prefix+"/../../secret", nil))
	if bad.Code != 404 {
		t.Fatal(bad.Code)
	}
}

func TestFollowStreamsUntilEnd(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	srv := httptest.NewServer(m)
	defer srv.Close()
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	f.events <- `{"type":"stream_started","session_id":"s"}`
	waitBytes(t, m, r.ID)
	// A first client follows and goes away; the run is not affected.
	res, e := http.Get(srv.URL + Prefix + "/" + r.ID + "/events?follow=1")
	if e != nil {
		t.Fatal(e)
	}
	line, _ := bufio.NewReader(res.Body).ReadString('\n')
	res.Body.Close()
	if !strings.Contains(line, "stream_started") {
		t.Fatal(line)
	}
	// A second client follows from the start and sees everything once, live, to the end.
	res, e = http.Get(srv.URL + Prefix + "/" + r.ID + "/events?follow=1")
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	got := make(chan string, 1)
	go func() { b, _ := io.ReadAll(res.Body); got <- string(b) }()
	f.events <- `{"type":"agent_choice","content":"x"}`
	f.events <- `{"type":"stream_stopped","session_id":"s"}`
	close(f.events)
	select {
	case b := <-got:
		if strings.Count(b, "stream_started") != 1 || !strings.HasSuffix(b, "\"stream_stopped\",\"session_id\":\"s\"}\n\n") {
			t.Fatalf("%q", b)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("follow did not end with the run")
	}
	waitState(t, m, r.ID, "completed")
	// Following an ended run returns the journal and ends; an offset skips the start.
	res2, _ := http.Get(srv.URL + Prefix + "/" + r.ID + "/events?follow=1&offset=5")
	b, _ := io.ReadAll(res2.Body)
	res2.Body.Close()
	full, _ := os.ReadFile(filepath.Join(m.dir, r.ID+".sse"))
	if string(b) != string(full[5:]) {
		t.Fatal("offset")
	}
}

func waitBytes(t *testing.T, m *Manager, id string) {
	until := time.Now().Add(3 * time.Second)
	for time.Now().Before(until) {
		if r, _ := m.Get(id); r.Bytes > 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("no journal bytes")
}

func TestRestartMarksOpenRunsInterrupted(t *testing.T) {
	fast(t)
	f := newFake(t)
	d := t.TempDir()
	m, _ := New(d, f.srv.URL, "token")
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	f.events <- `{"type":"stream_started","session_id":"s"}`
	waitBytes(t, m, r.ID)
	m.Close() // service stops: the run's stream closes, never resubmitted
	got, _ := m.Get(r.ID)
	if got.State != "interrupted" {
		t.Fatal(got.State)
	}
	// A record left "running" by a crash becomes interrupted at the next start.
	got.State = "running"
	if e := m.save(got); e != nil {
		t.Fatal(e)
	}
	n, e := New(d, f.srv.URL, "token")
	if e != nil {
		t.Fatal(e)
	}
	defer n.Close()
	waitState(t, n, r.ID, "interrupted")
	if f.runs.Load() != 1 {
		t.Fatal("resubmitted")
	}
}

func TestRetention(t *testing.T) {
	d := t.TempDir()
	oldR, oldB := retainRecords, retainBytes
	retainRecords, retainBytes = 3, 250
	t.Cleanup(func() { retainRecords, retainBytes = oldR, oldB })
	now := time.Now().UTC()
	write := func(i int, state string, size int, age time.Duration) string {
		id := fmt.Sprintf("%032x", i)
		ts := now.Add(-age)
		b, _ := json.Marshal(Record{ID: id, SessionID: "s", AgentID: "a", State: state, Created: ts, Updated: ts, Bytes: int64(size)})
		os.WriteFile(filepath.Join(d, id+".json"), b, 0o600)
		os.WriteFile(filepath.Join(d, id+".sse"), make([]byte, size), 0o600)
		return id
	}
	ancient := write(1, "completed", 10, 40*24*time.Hour)
	var ids []string
	for i := 2; i <= 6; i++ {
		ids = append(ids, write(i, "completed", 100, time.Duration(10-i)*time.Hour))
	}
	m, e := New(d, "http://127.0.0.1:1", "token")
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	if _, ok := m.Get(ancient); ok || fileExists(filepath.Join(d, ancient+".sse")) {
		t.Fatal("old run kept")
	}
	// 250 bytes allow the two newest 100-byte journals.
	left := m.List("")
	if len(left) != 2 || left[0].ID != ids[4] || left[1].ID != ids[3] {
		t.Fatalf("%v", left)
	}
	if fileExists(filepath.Join(d, ids[0]+".json")) {
		t.Fatal("record file kept")
	}
}

func TestConcurrentFollowers(t *testing.T) {
	fast(t)
	f := newFake(t)
	m, _ := New(t.TempDir(), f.srv.URL, "token")
	defer m.Close()
	srv := httptest.NewServer(m)
	defer srv.Close()
	r, _, _ := m.Start(Request{SessionID: "s", AgentID: "a", Messages: msgs})
	var wg sync.WaitGroup
	out := make([]string, 4)
	for i := range out {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			res, e := http.Get(srv.URL + Prefix + "/" + r.ID + "/events?follow=1")
			if e != nil {
				return
			}
			b, _ := io.ReadAll(res.Body)
			res.Body.Close()
			out[i] = string(b)
		}(i)
	}
	for i := 0; i < 50; i++ {
		f.events <- fmt.Sprintf(`{"type":"agent_choice","content":"%d"}`, i)
	}
	f.events <- `{"type":"stream_stopped","session_id":"s"}`
	close(f.events)
	wg.Wait()
	for _, s := range out {
		if strings.Count(s, "agent_choice") != 50 {
			t.Fatalf("follower saw %d events", strings.Count(s, "agent_choice"))
		}
	}
}
