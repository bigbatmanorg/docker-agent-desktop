package main

import (
	"os"
	"time"
)

// renameRetryLimit is how long a rename keeps trying while another process holds the file. On
// Windows an antivirus scanner or the indexer opens a newly written file for a moment, and a rename
// fails with a sharing violation meanwhile (Go's own cmd/go/internal/robustio retries the same way).
const renameRetryLimit = 5 * time.Second

// renameDownloaded is os.Rename for a file this process has just written; it waits out a transient
// lock held by another process (Windows only).
func renameDownloaded(from, to string) error {
	return retryRename(os.Rename, renameIsTransient, from, to, renameRetryLimit)
}

func retryRename(rename func(string, string) error, transient func(error) bool, from, to string, limit time.Duration) error {
	deadline := time.Now().Add(limit)
	wait := 10 * time.Millisecond
	for {
		err := rename(from, to)
		if err == nil || !transient(err) || time.Now().Add(wait).After(deadline) {
			return err
		}
		time.Sleep(wait)
		if wait < 500*time.Millisecond {
			wait *= 2
		}
	}
}
