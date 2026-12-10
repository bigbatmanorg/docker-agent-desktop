package main

import (
	"errors"
	"testing"
	"time"
)

// Found in the Windows check of 2026-12-10: renaming a freshly downloaded archive failed with a
// sharing violation (Windows Defender scans a new file right after it is closed), so computer use
// was missing on the first start. A transient error is retried until the deadline.
func TestRenameRetriesTransientErrors(t *testing.T) {
	busy := errors.New("busy")
	transient := func(err error) bool { return errors.Is(err, busy) }
	calls := 0
	flaky := func(a, b string) error {
		calls++
		if calls < 3 {
			return busy
		}
		return nil
	}
	if err := retryRename(flaky, transient, "a", "b", time.Second); err != nil || calls != 3 {
		t.Fatalf("flaky rename: err %v after %d calls", err, calls)
	}

	other := errors.New("no such file")
	calls = 0
	fails := func(a, b string) error { calls++; return other }
	if err := retryRename(fails, transient, "a", "b", time.Second); !errors.Is(err, other) || calls != 1 {
		t.Fatalf("a lasting error is not retried: err %v after %d calls", err, calls)
	}

	calls = 0
	start := time.Now()
	stuck := func(a, b string) error { calls++; return busy }
	if err := retryRename(stuck, transient, "a", "b", 200*time.Millisecond); !errors.Is(err, busy) || calls < 2 {
		t.Fatalf("stuck rename: err %v after %d calls", err, calls)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("stuck rename took %v, past its deadline", d)
	}
}
