package main

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// makeMemoryDB writes a memory database in docker-agent's schema (pkg/memory/database/sqlite).
func makeMemoryDB(t *testing.T, rows [][4]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "mem dir", "memory.db")
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TABLE memories (id TEXT PRIMARY KEY, created_at TEXT, memory TEXT, category TEXT DEFAULT '')"); err != nil {
		t.Fatal(err)
	}
	for _, r := range rows {
		if _, err := db.Exec("INSERT INTO memories (id, created_at, memory, category) VALUES (?, ?, ?, ?)", r[0], r[1], r[2], r[3]); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func runMem(t *testing.T, line string) (int, string) {
	t.Helper()
	var out strings.Builder
	code := runMemory(strings.NewReader(line+"\n"), newEmitter(&out))
	return code, out.String()
}

func memLine(db, op, id string) string {
	return `{"db":` + jsonString(db) + `,"op":` + jsonString(op) + `,"id":` + jsonString(id) + `}`
}

func TestMemoryListNewestFirst(t *testing.T) {
	db := makeMemoryDB(t, [][4]string{
		{"a", "2026-12-01T10:00:00Z", "favourite editor is Helix", "preference"},
		{"b", "2026-12-03T10:00:00Z", "uses Debian", "environment"},
		{"c", "2026-12-02T10:00:00Z", "name: Zoë", ""},
	})
	code, out := runMem(t, memLine(db, "list", ""))
	if code != 0 {
		t.Fatalf("code %d %s", code, out)
	}
	want := `{"entries":[{"id":"b","createdAt":"2026-12-03T10:00:00Z","memory":"uses Debian","category":"environment"},{"id":"c","createdAt":"2026-12-02T10:00:00Z","memory":"name: Zo\u00eb","category":""},{"id":"a","createdAt":"2026-12-01T10:00:00Z","memory":"favourite editor is Helix","category":"preference"}],"event":"memories"}`
	if strings.TrimSpace(out) != want {
		t.Fatalf("got  %s\nwant %s", out, want)
	}
}

func TestMemoryDelete(t *testing.T) {
	db := makeMemoryDB(t, [][4]string{{"a", "2026-12-01T10:00:00Z", "x", ""}, {"b", "2026-12-02T10:00:00Z", "y", ""}})
	if code, out := runMem(t, memLine(db, "delete", "a")); code != 0 || strings.TrimSpace(out) != `{"event":"done"}` {
		t.Fatalf("delete: %d %s", code, out)
	}
	_, out := runMem(t, memLine(db, "list", ""))
	if strings.Contains(out, `"id":"a"`) || !strings.Contains(out, `"id":"b"`) {
		t.Fatalf("after delete: %s", out)
	}
	// An id that does not exist.
	if code, out := runMem(t, memLine(db, "delete", "nope")); code != 1 || !strings.Contains(out, `no memory with the id \"nope\"`) {
		t.Fatalf("unknown id: %d %s", code, out)
	}
}

func TestMemoryMissingFileIsEmptyAndNotCreated(t *testing.T) {
	db := filepath.Join(t.TempDir(), "memory", "memory.db")
	if code, out := runMem(t, memLine(db, "list", "")); code != 0 || strings.TrimSpace(out) != `{"entries":[],"event":"memories"}` {
		t.Fatalf("list: %d %s", code, out)
	}
	if code, _ := runMem(t, memLine(db, "delete", "x")); code != 1 {
		t.Fatalf("delete in a missing file succeeded")
	}
	if _, err := os.Stat(filepath.Dir(db)); !os.IsNotExist(err) {
		t.Fatalf("the folder was created: %v", err)
	}
}

func TestMemoryLockedFileWaitsThenFails(t *testing.T) {
	old := memoryLockWait
	memoryLockWait = 300 * time.Millisecond
	defer func() { memoryLockWait = old }()
	db := makeMemoryDB(t, [][4]string{{"a", "2026-12-01T10:00:00Z", "x", ""}})
	unlock, err := lockMemory(filepath.Join(filepath.Dir(db), "memory.lock"), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	code, out := runMem(t, memLine(db, "delete", "a"))
	if code != 1 || !strings.Contains(out, "in use by a running agent") || time.Since(start) < 250*time.Millisecond {
		t.Fatalf("locked: %d %s after %v", code, out, time.Since(start))
	}
	// Released: it works, and the entry was not deleted while locked.
	unlock()
	if code, out := runMem(t, memLine(db, "delete", "a")); code != 0 {
		t.Fatalf("after unlock: %d %s", code, out)
	}
}

func TestMemoryRefusesBadInput(t *testing.T) {
	dir := t.TempDir()
	for _, line := range []string{
		memLine("relative/memory.db", "list", ""),
		memLine(filepath.Join(dir, "other.db"), "list", ""),
		memLine(dir+string(filepath.Separator)+"x"+string(filepath.Separator)+".."+string(filepath.Separator)+"memory.db", "list", ""),
		memLine(filepath.Join(dir, "memory.db"), "drop", ""),
		memLine(filepath.Join(dir, "memory.db"), "delete", ""),
		"not json",
	} {
		if code, out := runMem(t, line); code != 1 || !strings.Contains(out, `"error"`) {
			t.Errorf("%s: %d %s", line, code, out)
		}
	}
}
