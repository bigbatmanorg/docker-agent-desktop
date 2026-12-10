// Package managed owns run requests independently of the initiating HTTP client.
//
// A run is one POST to docker-agent's native session/agent endpoint, made by the service. Its
// event stream is copied byte for byte into a journal (<id>.sse) that any number of desktop
// windows can read and follow; closing a window never closes the run. The record (<id>.json)
// says what is known about the run, conservatively:
//
//	running, waiting      the stream is open (waiting: an approval, question or step limit is pending)
//	cancelling            cancel was asked for; the stream is being closed
//	completed             the root stream_stopped arrived without an error event, and docker-agent
//	                      then reported the session idle
//	failed                as completed, but the stream carried an error event; or docker-agent refused
//	cancelled             cancel was asked for and docker-agent then reported the session idle
//	interrupted           anything else: the stream ended without stream_stopped, the journal limit
//	                      was reached, the service restarted, docker-agent did not go idle
//
// EOF is never treated as success. Nothing is ever replayed automatically: an interrupted run
// stays interrupted until the user decides.
package managed

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const Prefix = "/desktop/v1/runs"

// Limits. Variables so tests can shorten them.
var (
	journalLimit  int64 = 64 << 20  // one run's journal
	retainBytes   int64 = 512 << 20 // all finished journals together
	retainRecords       = 200       // finished records kept
	retainAge           = 30 * 24 * time.Hour
	runLimit            = 12 * time.Hour   // one run's execution
	settleLimit         = 30 * time.Second // waiting for docker-agent to report idle after the stream
	settlePoll          = 200 * time.Millisecond
)

var safeID = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,256}$`)
var runID = regexp.MustCompile(`^[a-f0-9]{32}$`)

type Request struct {
	SessionID string          `json:"sessionId"`
	AgentID   string          `json:"agentId"`
	AgentName string          `json:"agentName,omitempty"`
	Messages  json.RawMessage `json:"messages"`
	Model     string          `json:"model,omitempty"`
	// ClientKey makes a submission idempotent: a second POST with the same key returns the run
	// the first one created and starts nothing (a client that lost the answer may ask again).
	ClientKey string `json:"clientKey,omitempty"`
}

type Record struct {
	ID        string     `json:"id"`
	SessionID string     `json:"sessionId"`
	AgentID   string     `json:"agentId"`
	AgentName string     `json:"agentName,omitempty"`
	ClientKey string     `json:"clientKey,omitempty"`
	State     string     `json:"state"`
	Created   time.Time  `json:"created"`
	Updated   time.Time  `json:"updated"`
	Ended     *time.Time `json:"ended,omitempty"`
	Error     string     `json:"error,omitempty"`
	// BaseMessages is the session's message count before this run (docker-agent's num_messages):
	// a client that attaches shows the stored history up to here and the journal after it.
	BaseMessages int `json:"baseMessages"`
	// Bytes is the journal size.
	Bytes int64 `json:"bytes"`
	// Waiting names what the run waits for while State is "waiting": the event type.
	Waiting string `json:"waiting,omitempty"`
	// Title is the session title the stream reported, if any.
	Title string `json:"title,omitempty"`
}

// Active reports whether the run's stream is still open (or being closed).
func (r Record) Active() bool {
	return r.State == "running" || r.State == "waiting" || r.State == "cancelling"
}

type live struct {
	cancel    context.CancelFunc
	cancelled bool
	changed   chan struct{} // closed and replaced on every journal write and state change
}

type Manager struct {
	mu                 sync.Mutex
	dir, target, token string
	client             *http.Client
	runs               map[string]Record
	live               map[string]*live
	wg                 sync.WaitGroup
	closed             bool
}

func New(dir, target, token string) (*Manager, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	m := &Manager{dir: dir, target: strings.TrimRight(target, "/"), token: token,
		client: &http.Client{Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		runs:   map[string]Record{}, live: map[string]*live{}}
	files, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		id := strings.TrimSuffix(f.Name(), ".json")
		if !strings.HasSuffix(f.Name(), ".json") || !runID.MatchString(id) {
			continue
		}
		b, e := os.ReadFile(filepath.Join(dir, f.Name()))
		if e != nil {
			return nil, e
		}
		var r Record
		if e = json.Unmarshal(b, &r); e != nil || r.ID != id {
			return nil, errors.New("invalid managed run record: " + id)
		}
		// Records of earlier versions: running/cancelling as now, stream-ended and cancel-requested
		// were never verified against docker-agent.
		if r.Active() || r.State == "stream-ended" || r.State == "cancel-requested" {
			now := time.Now().UTC()
			r.State = "interrupted"
			r.Waiting = ""
			r.Error = "The service stopped while this run was open; the stored session history is what docker-agent kept. Nothing was resubmitted."
			r.Updated = now
			r.Ended = &now
			if e = m.save(r); e != nil {
				return nil, e
			}
		}
		m.runs[id] = r
	}
	// Temporary record files of a write that was cut off.
	if tmp, _ := filepath.Glob(filepath.Join(dir, ".record-*")); len(tmp) > 0 {
		for _, t := range tmp {
			_ = os.Remove(t)
		}
	}
	m.mu.Lock()
	m.prune(time.Now())
	m.mu.Unlock()
	return m, nil
}

func (m *Manager) save(r Record) error {
	b, e := json.Marshal(r)
	if e != nil {
		return e
	}
	f, e := os.CreateTemp(m.dir, ".record-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if _, e = f.Write(b); e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), filepath.Join(m.dir, r.ID+".json"))
}

// update changes a record under the lock, persists it and wakes followers. Persistence errors are
// kept in the record's Error so they are visible.
func (m *Manager) update(id string, fn func(*Record)) Record {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.runs[id]
	fn(&r)
	r.Updated = time.Now().UTC()
	if e := m.save(r); e != nil {
		r.Error = strings.TrimPrefix(r.Error+"; ", "; ") + "run record persistence failed: " + e.Error()
	}
	m.runs[id] = r
	m.wakeLocked(id)
	return r
}

func (m *Manager) wakeLocked(id string) {
	if l := m.live[id]; l != nil {
		close(l.changed)
		l.changed = make(chan struct{})
	}
}

// prune deletes finished runs beyond the retention limits, oldest first. Active runs are never
// touched. Called with the lock held.
func (m *Manager) prune(now time.Time) {
	var done []Record
	var total int64
	for _, r := range m.runs {
		if !r.Active() {
			done = append(done, r)
			total += r.Bytes
		}
	}
	sort.Slice(done, func(i, j int) bool { return done[i].Updated.Before(done[j].Updated) })
	for i, r := range done {
		left := len(done) - i
		if left <= retainRecords && total <= retainBytes && now.Sub(r.Updated) <= retainAge {
			break
		}
		if os.Remove(filepath.Join(m.dir, r.ID+".json")) != nil && fileExists(filepath.Join(m.dir, r.ID+".json")) {
			continue // keep the ledger consistent with the disk
		}
		_ = os.Remove(filepath.Join(m.dir, r.ID+".sse"))
		total -= r.Bytes
		delete(m.runs, r.ID)
	}
}

func fileExists(p string) bool { _, e := os.Stat(p); return e == nil }

// get asks docker-agent for a JSON document; found is false on 404.
func (m *Manager) get(ctx context.Context, path string, limit int64, v any) (found bool, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.target+path, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+m.token)
	res, err := m.client.Do(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return false, nil
	}
	if res.StatusCode != http.StatusOK {
		return false, fmt.Errorf("docker-agent answered %s to GET %s", res.Status, path)
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, limit)).Decode(v); err != nil {
		return false, fmt.Errorf("invalid answer to GET %s: %v", path, err)
	}
	return true, nil
}

// nativeStreaming asks docker-agent whether a session runs a turn: GET /api/sessions/{id}/status.
// docker-agent answers 404 for a session that has not run on this server yet: not streaming.
func (m *Manager) nativeStreaming(ctx context.Context, sessionID string) (bool, error) {
	var st struct {
		Streaming bool `json:"streaming"`
	}
	found, err := m.get(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/status", 1<<20, &st)
	return found && st.Streaming, err
}

// nativeMessages is the stored message count of a session (GET /api/sessions/{id}, the list the
// desktop shows as history); found is false when docker-agent has no such session.
func (m *Manager) nativeMessages(ctx context.Context, sessionID string) (count int, found bool, err error) {
	var s struct {
		Messages []json.RawMessage `json:"messages"`
	}
	found, err = m.get(ctx, "/api/sessions/"+url.PathEscape(sessionID), 512<<20, &s)
	return len(s.Messages), found, err
}

// ErrConflict marks a refusal because of the state of the session or the service (HTTP 409).
var ErrConflict = errors.New("conflict")

func conflict(msg string) error { return fmt.Errorf("%w: %s", ErrConflict, msg) }

// Start submits a run. existing is true when ClientKey named a run that already exists: nothing
// new was started.
func (m *Manager) Start(q Request) (rec Record, existing bool, err error) {
	var msgs []json.RawMessage
	bad := func(s string) bool { return !safeID.MatchString(s) || s == "." || s == ".." }
	if bad(q.SessionID) || bad(q.AgentID) || (q.AgentName != "" && bad(q.AgentName)) || (q.ClientKey != "" && (bad(q.ClientKey) || len(q.ClientKey) > 128)) || json.Unmarshal(q.Messages, &msgs) != nil || len(msgs) == 0 {
		return Record{}, false, errors.New("invalid session, agent, client key or messages")
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Record{}, false, conflict("the service is stopping")
	}
	if q.ClientKey != "" {
		for _, r := range m.runs {
			if r.ClientKey == q.ClientKey {
				m.mu.Unlock()
				if r.SessionID != q.SessionID {
					return Record{}, false, conflict("this client key belongs to another session")
				}
				return r, true, nil
			}
		}
	}
	for _, r := range m.runs {
		if r.SessionID == q.SessionID && r.Active() {
			m.mu.Unlock()
			return Record{}, false, conflict("this session already has a running managed run")
		}
	}
	// Reserve the session while docker-agent is asked about it.
	var b [16]byte
	if _, e := rand.Read(b[:]); e != nil {
		m.mu.Unlock()
		return Record{}, false, e
	}
	id := hex.EncodeToString(b[:])
	now := time.Now().UTC()
	r := Record{ID: id, SessionID: q.SessionID, AgentID: q.AgentID, AgentName: q.AgentName, ClientKey: q.ClientKey, State: "running", Created: now, Updated: now}
	m.runs[id] = r
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	base, found, e := m.nativeMessages(ctx, q.SessionID)
	streaming := false
	if e == nil && found {
		streaming, e = m.nativeStreaming(ctx, q.SessionID)
	}
	cancel()
	refuse := func(err error) (Record, bool, error) {
		m.mu.Lock()
		delete(m.runs, id)
		m.mu.Unlock()
		return Record{}, false, err
	}
	switch {
	case e != nil:
		return refuse(fmt.Errorf("could not check the session with docker-agent: %v", e))
	case !found:
		return refuse(conflict("docker-agent has no session " + q.SessionID))
	case streaming:
		return refuse(conflict("docker-agent is already running a turn in this session"))
	}
	r.BaseMessages = base

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		delete(m.runs, id)
		return Record{}, false, conflict("the service is stopping")
	}
	if e := m.save(r); e != nil {
		delete(m.runs, id)
		return Record{}, false, e
	}
	runCtx, runCancel := context.WithTimeout(context.Background(), runLimit)
	m.runs[id] = r
	m.live[id] = &live{cancel: runCancel, changed: make(chan struct{})}
	m.wg.Add(1)
	go m.execute(runCtx, q, r)
	return r, false, nil
}

// streamFacts is what the service learns from the events it journals.
type streamFacts struct {
	sawStop  bool
	errorMsg string
	waiting  string
	title    string
}

// eventParser splits SSE text into events and keeps the facts the record needs.
type eventParser struct {
	root    string
	buf     []byte
	data    []byte
	facts   streamFacts
	changed bool
}

func (p *eventParser) feed(chunk []byte) {
	p.buf = append(p.buf, chunk...)
	for {
		i := bytes.IndexByte(p.buf, '\n')
		if i < 0 {
			if len(p.buf) > 8<<20 { // a single line this long is not a status event: drop it
				p.buf = p.buf[:0]
			}
			return
		}
		line := bytes.TrimRight(p.buf[:i], "\r")
		p.buf = p.buf[i+1:]
		if len(line) == 0 {
			p.dispatch()
			continue
		}
		if rest, ok := bytes.CutPrefix(line, []byte("data:")); ok {
			if len(p.data) > 0 {
				p.data = append(p.data, '\n')
			}
			p.data = append(p.data, bytes.TrimPrefix(rest, []byte(" "))...)
		}
	}
}

func (p *eventParser) dispatch() {
	if len(p.data) == 0 {
		return
	}
	var ev struct {
		Type      string `json:"type"`
		SessionID string `json:"session_id"`
		Error     string `json:"error"`
		Title     string `json:"title"`
	}
	data := p.data
	p.data = nil
	if json.Unmarshal(data, &ev) != nil || ev.Type == "" {
		return
	}
	f := &p.facts
	before := *f
	switch ev.Type {
	case "tool_call_confirmation", "elicitation_request", "max_iterations_reached":
		f.waiting = ev.Type
	case "stream_stopped":
		if ev.SessionID == "" || ev.SessionID == p.root {
			f.sawStop = true
			f.waiting = ""
		}
	case "error":
		f.errorMsg = ev.Error
		if f.errorMsg == "" {
			f.errorMsg = "docker-agent reported an error"
		}
	case "session_title":
		if ev.Title != "" && (ev.SessionID == "" || ev.SessionID == p.root) {
			f.title = ev.Title
		}
	case "token_usage", "warning", "budget_usage", "shell":
		// bookkeeping events: they do not answer a pending question
	default:
		f.waiting = ""
	}
	if *f != before {
		p.changed = true
	}
}

func (m *Manager) execute(ctx context.Context, q Request, r Record) {
	defer m.wg.Done()
	p := &eventParser{root: q.SessionID}
	var detail string
	failed := false // docker-agent refused the run
	defer func() {
		m.finish(r.ID, q.SessionID, p.facts, detail, failed)
	}()
	f, e := os.OpenFile(filepath.Join(m.dir, r.ID+".sse"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if e != nil {
		detail = "could not create the journal: " + e.Error()
		return
	}
	defer f.Close()
	body, _ := json.Marshal(struct {
		Messages json.RawMessage `json:"messages"`
		Model    string          `json:"model,omitempty"`
	}{q.Messages, q.Model})
	u := m.target + "/api/sessions/" + url.PathEscape(q.SessionID) + "/agent/" + url.PathEscape(q.AgentID)
	if q.AgentName != "" {
		u += "/" + url.PathEscape(q.AgentName)
	}
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if e != nil {
		detail = e.Error()
		return
	}
	req.Header.Set("Authorization", "Bearer "+m.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	res, e := m.client.Do(req)
	if e != nil {
		detail = "the request to docker-agent failed: " + e.Error()
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		failed = true
		detail = "docker-agent refused the run: " + res.Status
		if s := strings.TrimSpace(string(msg)); s != "" {
			detail += ": " + s
		}
		return
	}
	if !strings.Contains(res.Header.Get("Content-Type"), "text/event-stream") {
		detail = "docker-agent answered with " + res.Header.Get("Content-Type") + " instead of an event stream"
		return
	}
	var n int64
	buf := make([]byte, 32<<10)
	for {
		k, re := res.Body.Read(buf)
		if k > 0 {
			if n+int64(k) > journalLimit {
				detail = fmt.Sprintf("the journal reached its limit of %d MiB; the run was disconnected (docker-agent stops a run whose stream closes)", journalLimit>>20)
				return
			}
			if _, we := f.Write(buf[:k]); we != nil {
				detail = "writing the journal failed: " + we.Error()
				return
			}
			n += int64(k)
			p.feed(buf[:k])
			facts, changed := p.facts, p.changed
			p.changed = false
			m.mu.Lock()
			rec := m.runs[r.ID]
			rec.Bytes = n
			if changed {
				rec.Title = facts.title
				rec.Waiting = facts.waiting
				if rec.State != "cancelling" {
					rec.State = "running"
					if facts.waiting != "" {
						rec.State = "waiting"
					}
				}
				rec.Updated = time.Now().UTC()
				_ = m.save(rec) // the journal is the source; the record is a summary
			}
			m.runs[r.ID] = rec
			m.wakeLocked(r.ID)
			m.mu.Unlock()
		}
		if re == io.EOF {
			break
		}
		if re != nil {
			detail = "the event stream broke: " + re.Error()
			return
		}
	}
	if e = f.Sync(); e != nil {
		detail = "syncing the journal failed: " + e.Error()
	}
}

// finish settles the record once the stream has ended: docker-agent is asked until it reports
// the session idle, and only then is the run called completed, failed or cancelled.
func (m *Manager) finish(id, sessionID string, facts streamFacts, detail string, refused bool) {
	m.mu.Lock()
	l := m.live[id]
	cancelled := l != nil && l.cancelled
	closing := m.closed
	m.mu.Unlock()

	state, msg := "interrupted", detail
	switch {
	case refused:
		state = "failed"
	case closing && !facts.sawStop:
		msg = "The service stopped while this run was open; docker-agent stops a run whose stream closes. Nothing was resubmitted."
	default:
		idle, why := m.waitIdle(sessionID)
		switch {
		case !idle:
			msg = strings.TrimPrefix(detail+"; ", "; ") + why
		case cancelled:
			state, msg = "cancelled", "Stopped on request; docker-agent reports the session idle."
		case facts.sawStop && facts.errorMsg != "":
			state, msg = "failed", facts.errorMsg
		case facts.sawStop:
			state, msg = "completed", ""
		case msg == "":
			msg = "The stream ended without stream_stopped; the stored session history is authoritative."
		}
	}
	now := time.Now().UTC()
	m.update(id, func(r *Record) {
		r.State, r.Error, r.Waiting, r.Ended = state, msg, "", &now
		if facts.title != "" {
			r.Title = facts.title
		}
	})
	m.mu.Lock()
	if l := m.live[id]; l != nil {
		l.cancel()
		close(l.changed)
		delete(m.live, id)
	}
	m.prune(now)
	m.mu.Unlock()
}

func (m *Manager) waitIdle(sessionID string) (bool, string) {
	deadline := time.Now().Add(settleLimit)
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		streaming, err := m.nativeStreaming(ctx, sessionID)
		cancel()
		switch {
		case err == nil && !streaming:
			return true, ""
		case time.Now().After(deadline) && err != nil:
			return false, "docker-agent could not be asked whether the run ended: " + err.Error()
		case time.Now().After(deadline):
			return false, "docker-agent still reported the session as running " + settleLimit.String() + " after the stream ended."
		}
		m.mu.Lock()
		closed := m.closed
		m.mu.Unlock()
		if closed {
			return false, "the service stopped before docker-agent reported the session idle"
		}
		time.Sleep(settlePoll)
	}
}

// Cancel asks for a run to stop: its stream to docker-agent is closed, which makes docker-agent
// stop the run; the record becomes "cancelled" once docker-agent reports the session idle.
func (m *Manager) Cancel(id string) (Record, error) {
	m.mu.Lock()
	l := m.live[id]
	if l == nil {
		r := m.runs[id]
		m.mu.Unlock()
		return r, conflict("the run is not running")
	}
	l.cancelled = true
	m.mu.Unlock()
	r := m.update(id, func(r *Record) {
		if r.Active() {
			r.State = "cancelling"
			r.Waiting = ""
		}
	})
	l.cancel()
	return r, nil
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	for _, l := range m.live {
		l.cancel()
	}
	m.mu.Unlock()
	m.wg.Wait()
	m.client.CloseIdleConnections()
}

// Get returns a record.
func (m *Manager) Get(id string) (Record, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.runs[id]
	return r, ok
}

// List returns the records, newest first, optionally of one session.
func (m *Manager) List(session string) []Record {
	m.mu.Lock()
	out := make([]Record, 0, len(m.runs))
	for _, r := range m.runs {
		if session == "" || r.SessionID == session {
			out = append(out, r)
		}
	}
	m.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Created.After(out[j].Created) })
	return out
}

// ActiveCount is the number of open runs (the service refuses a plain shutdown while it is not 0).
func (m *Manager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, r := range m.runs {
		if r.Active() {
			n++
		}
	}
	return n
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// follow streams the journal from offset and keeps streaming what is appended until the run has
// ended (then the response ends) or the client goes away. The run is not affected either way.
func (m *Manager) follow(w http.ResponseWriter, r *http.Request, id string, offset int64) {
	f, e := os.Open(filepath.Join(m.dir, id+".sse"))
	if e != nil {
		// The run was refused before its journal existed, or the journal was pruned.
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		return
	}
	defer f.Close()
	if _, e = f.Seek(offset, io.SeekStart); e != nil {
		http.Error(w, "bad offset", http.StatusRequestedRangeNotSatisfiable)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Journal-Offset", strconv.FormatInt(offset, 10))
	w.WriteHeader(http.StatusOK)
	fl, _ := w.(http.Flusher)
	buf := make([]byte, 64<<10)
	for {
		// Take the wake-up channel before reading, so an append between the read and the wait
		// is not missed.
		m.mu.Lock()
		l := m.live[id]
		var changed chan struct{}
		if l != nil {
			changed = l.changed
		}
		m.mu.Unlock()
		for {
			k, re := f.Read(buf)
			if k > 0 {
				if _, we := w.Write(buf[:k]); we != nil {
					return
				}
			}
			if re != nil {
				break
			}
		}
		if fl != nil {
			fl.Flush()
		}
		if changed == nil {
			// Ended: one last read picked up everything written before the end.
			for {
				k, re := f.Read(buf)
				if k > 0 {
					_, _ = w.Write(buf[:k])
				}
				if re != nil {
					break
				}
			}
			if fl != nil {
				fl.Flush()
			}
			return
		}
		select {
		case <-changed:
		case <-r.Context().Done():
			return
		}
	}
}

func (m *Manager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == Prefix {
		switch r.Method {
		case http.MethodGet:
			reply(w, http.StatusOK, m.List(r.URL.Query().Get("session")))
		case http.MethodPost:
			var q Request
			d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
			d.DisallowUnknownFields()
			if d.Decode(&q) != nil {
				http.Error(w, "invalid request", http.StatusBadRequest)
				return
			}
			var extra any
			if d.Decode(&extra) != io.EOF {
				http.Error(w, "invalid trailing JSON", http.StatusBadRequest)
				return
			}
			if q.ClientKey == "" {
				q.ClientKey = r.Header.Get("Idempotency-Key")
			}
			rec, existing, e := m.Start(q)
			switch {
			case errors.Is(e, ErrConflict):
				http.Error(w, strings.TrimPrefix(e.Error(), "conflict: "), http.StatusConflict)
			case e != nil && strings.HasPrefix(e.Error(), "invalid"):
				http.Error(w, e.Error(), http.StatusBadRequest)
			case e != nil:
				http.Error(w, e.Error(), http.StatusBadGateway)
			case existing:
				reply(w, http.StatusOK, rec)
			default:
				reply(w, http.StatusAccepted, rec)
			}
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, Prefix+"/"), "/")
	if !strings.HasPrefix(r.URL.Path, Prefix+"/") || len(parts) < 1 || len(parts) > 2 || !runID.MatchString(parts[0]) {
		http.NotFound(w, r)
		return
	}
	id := parts[0]
	rec, ok := m.Get(id)
	if !ok {
		http.NotFound(w, r)
		return
	}
	switch {
	case len(parts) == 1 && r.Method == http.MethodGet:
		reply(w, http.StatusOK, rec)
	case len(parts) == 2 && parts[1] == "events" && r.Method == http.MethodGet:
		qs := r.URL.Query()
		if qs.Get("follow") == "1" {
			var off int64
			if s := qs.Get("offset"); s != "" {
				var e error
				if off, e = strconv.ParseInt(s, 10, 64); e != nil || off < 0 {
					http.Error(w, "bad offset", http.StatusBadRequest)
					return
				}
			}
			m.follow(w, r, id, off)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		f, e := os.Open(filepath.Join(m.dir, id+".sse"))
		if e != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		st, e := f.Stat()
		if e != nil {
			http.Error(w, "journal unavailable", http.StatusInternalServerError)
			return
		}
		http.ServeContent(w, r, id+".sse", st.ModTime(), io.NewSectionReader(f, 0, st.Size()))
	case len(parts) == 2 && parts[1] == "cancel" && r.Method == http.MethodPost:
		rec, e := m.Cancel(id)
		if e != nil {
			reply(w, http.StatusConflict, rec)
			return
		}
		reply(w, http.StatusAccepted, rec)
	default:
		http.NotFound(w, r)
	}
}
