package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"

	_ "modernc.org/sqlite"
)

// How long `docker-agent-desktop-bridge memory` waits for docker-agent's memory lock; tests shorten it.
var memoryLockWait = 10 * time.Second

type memoryEntry struct {
	ID        string `json:"id"`
	CreatedAt string `json:"createdAt"`
	Memory    string `json:"memory"`
	Category  string `json:"category"`
}

// runMemory implements `docker-agent-desktop-bridge memory`: one JSON line {"db","op","id"} on stdin, op "list" or
// "delete". It reads and deletes entries of docker-agent's memory database (the SQLite file of
// the `memory` toolset) under docker-agent's own lock file `memory.lock` next to it, so it never
// writes while a runtime writes. Prints {"event":"memories","entries":[...]} (newest first) or
// {"event":"done"}, or an error event. A missing file is an empty list; it is never created.
func runMemory(stdin io.Reader, out *emitter) int {
	var req struct {
		DB string `json:"db"`
		Op string `json:"op"`
		ID string `json:"id"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("memory: %v", err)
	}
	if !filepath.IsAbs(req.DB) || filepath.Clean(req.DB) != req.DB || filepath.Base(req.DB) != "memory.db" {
		return out.fail("memory: db must be an absolute, clean path to a memory.db file")
	}
	switch req.Op {
	case "list":
		entries, err := memoryList(req.DB)
		if err != nil {
			return out.fail("%v", err)
		}
		out.emit(map[string]any{"event": "memories", "entries": entries})
		return 0
	case "delete":
		if req.ID == "" {
			return out.fail("memory: an id is needed")
		}
		if err := memoryDelete(req.DB, req.ID); err != nil {
			return out.fail("%v", err)
		}
		out.emit(map[string]any{"event": "done"})
		return 0
	default:
		return out.fail("memory: unknown op %q", req.Op)
	}
}

// withMemoryDB opens an existing database under docker-agent's lock. ok is false when the file
// does not exist.
func withMemoryDB(path string, fn func(*sql.DB) error) (ok bool, err error) {
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	unlock, err := lockMemory(filepath.Join(filepath.Dir(path), "memory.lock"), memoryLockWait)
	if err != nil {
		return true, err
	}
	defer unlock()
	// No journal_mode pragma: the file keeps the mode docker-agent gave it (WAL).
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		return true, err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	return true, fn(db)
}

func memoryList(path string) ([]memoryEntry, error) {
	entries := []memoryEntry{}
	ok, err := withMemoryDB(path, func(db *sql.DB) error {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		rows, err := db.QueryContext(ctx, "SELECT id, COALESCE(created_at, ''), COALESCE(memory, ''), COALESCE(category, '') FROM memories")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var e memoryEntry
			if err := rows.Scan(&e.ID, &e.CreatedAt, &e.Memory, &e.Category); err != nil {
				return err
			}
			entries = append(entries, e)
		}
		return rows.Err()
	})
	if !ok {
		return entries, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the memory file failed: %w", err)
	}
	// Newest first: created_at is RFC 3339 (docker-agent writes time.Now().Format(time.RFC3339)).
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].CreatedAt > entries[j].CreatedAt })
	return entries, nil
}

func memoryDelete(path, id string) error {
	var n int64
	ok, err := withMemoryDB(path, func(db *sql.DB) error {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		r, err := db.ExecContext(ctx, "DELETE FROM memories WHERE id = ?", id)
		if err != nil {
			return err
		}
		n, err = r.RowsAffected()
		return err
	})
	if err != nil {
		return fmt.Errorf("deleting the memory failed: %w", err)
	}
	if !ok || n == 0 {
		return fmt.Errorf("no memory with the id %q", id)
	}
	return nil
}

// lockMemory takes docker-agent's advisory lock (pkg/memory/database/lock.go: flock on Linux,
// LockFileEx on Windows, on the sentinel file memory.lock), retrying until wait has passed.
func lockMemory(lockPath string, wait time.Duration) (func(), error) {
	f, err := os.OpenFile(lockPath, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("opening the memory lock: %w", err)
	}
	deadline := time.Now().Add(wait)
	for {
		busy, err := tryLockFile(f)
		if err == nil {
			return func() { _ = unlockLockFile(f); _ = f.Close() }, nil
		}
		if !busy {
			_ = f.Close()
			return nil, fmt.Errorf("locking the memory file: %w", err)
		}
		if time.Now().After(deadline) {
			_ = f.Close()
			return nil, fmt.Errorf("the memory file is in use by a running agent; try again in a moment")
		}
		time.Sleep(20 * time.Millisecond)
	}
}
