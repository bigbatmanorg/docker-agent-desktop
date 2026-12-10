package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// stallLimit: a download that receives no bytes (or no response headers) for this long is cancelled.
var stallLimit = 30 * time.Second

// fetchClient may carry a test transport; nil means the default.
var fetchClient *http.Client

var errStalled = errors.New("the download stalled: no data for 30 s")

// runFetch implements `docker-agent-desktop-bridge fetch --url <https url> --sha256 <hex> --out <abs path> [--mode 755]
// [--extract <name>]`. It stops when stdin ends (the app went away) or on a stop signal.
func runFetch(args []string, stdin io.Reader, out *emitter) int {
	fs := flag.NewFlagSet("fetch", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	u := fs.String("url", "", "https URL")
	sum := fs.String("sha256", "", "expected SHA-256, hex")
	dest := fs.String("out", "", "absolute output path")
	mode := fs.String("mode", "", "octal file mode, e.g. 755 (ignored on Windows)")
	extract := fs.String("extract", "", "after the check, write these files (comma-separated) of the .tar.gz or .zip archive next to it and delete the archive")
	if err := fs.Parse(args); err != nil {
		return out.fail("fetch: %v", err)
	}
	var perm os.FileMode
	if *mode != "" {
		m, err := strconv.ParseUint(*mode, 8, 32)
		if err != nil {
			return out.fail("fetch: invalid --mode %q", *mode)
		}
		perm = os.FileMode(m)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), stopSignals()...)
	defer cancel()
	ctx, cancelCause := context.WithCancelCause(ctx)
	defer cancelCause(nil)
	go func() {
		_, _ = io.Copy(io.Discard, stdin)
		cancelCause(errors.New("cancelled: stdin closed"))
	}()
	err := fetchFile(ctx, httpsClient(fetchClient), *u, *sum, *dest, perm, func(received, total int64) {
		out.emit(map[string]any{"event": "progress", "received": received, "total": total})
	})
	if err != nil {
		if ctx.Err() != nil && !errors.Is(err, errStalled) {
			if c := context.Cause(ctx); c != nil && c != context.Canceled {
				err = c
			} else {
				err = errors.New("cancelled")
			}
		}
		return out.fail("fetch: %v", err)
	}
	if *extract != "" {
		if err := extractMembers(*dest, strings.Split(*extract, ","), perm); err != nil {
			return out.fail("fetch: %v", err)
		}
	}
	out.emit(map[string]any{"event": "done"})
	return 0
}

// httpsClient returns a client that follows only https redirects. base may carry a test transport.
func httpsClient(base *http.Client) *http.Client {
	c := &http.Client{}
	if base != nil {
		*c = *base
	}
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" {
			return fmt.Errorf("refusing redirect to non-https URL %s", req.URL.Redacted())
		}
		if len(via) >= 10 {
			return errors.New("too many redirects")
		}
		return nil
	}
	return c
}

// fetchFile downloads rawURL into a unique temporary file next to dest, syncs it, hashes the file
// on disk, sets the mode and renames it to dest. When dest already has the expected hash nothing
// is downloaded, so several processes fetching one target all succeed. progress is called at most
// 5 times per second. On failure the temporary file is removed.
func fetchFile(ctx context.Context, client *http.Client, rawURL, wantSum, dest string, perm os.FileMode,
	progress func(received, total int64)) (err error) {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return fmt.Errorf("only https URLs are allowed: %q", rawURL)
	}
	wantSum = strings.ToLower(strings.TrimSpace(wantSum))
	if len(wantSum) != 64 {
		return errors.New("--sha256 must be 64 hex characters")
	}
	if !filepath.IsAbs(dest) {
		return errors.New("--out must be an absolute path")
	}
	if hashFile(dest) == wantSum {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(dest), filepath.Base(dest)+".part-*")
	if err != nil {
		return err
	}
	part := f.Name()
	defer func() {
		_ = f.Close() // a no-op error when already closed
		if err != nil {
			_ = os.Remove(part)
		}
	}()

	// One watchdog covers both the wait for response headers and the gaps between body reads.
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(stallLimit, func() { cancel(errStalled) })
	defer watchdog.Stop()
	stalled := func(e error) error {
		if errors.Is(context.Cause(ctx), errStalled) {
			return errStalled
		}
		return e
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return stalled(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d from %s", resp.StatusCode, parsed.Host)
	}
	total := resp.ContentLength
	if total < 0 {
		total = 0
	}

	var received int64
	last := time.Time{}
	buf := make([]byte, 256*1024)
	for {
		watchdog.Reset(stallLimit)
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				return werr
			}
			received += int64(n)
			if progress != nil && time.Since(last) >= 200*time.Millisecond {
				last = time.Now()
				progress(received, total)
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return stalled(rerr)
		}
	}
	watchdog.Stop()
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if total > 0 && received != total {
		return fmt.Errorf("incomplete download: %d of %d bytes", received, total)
	}
	if got := hashFile(part); got != wantSum {
		return fmt.Errorf("checksum mismatch: expected %s, got %s", wantSum, got)
	}
	if perm != 0 && !isWindows() {
		if err := os.Chmod(part, perm); err != nil {
			return err
		}
	}
	if rerr := renameDownloaded(part, dest); rerr != nil {
		// Windows cannot replace a file another process is running. If a concurrent download
		// already put the right file in place, that is success.
		if hashFile(dest) == wantSum {
			_ = os.Remove(part)
			return nil
		}
		return rerr
	}
	return nil
}

// hashFile returns the hex SHA-256 of the file at path, or "" when it cannot be read.
func hashFile(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}
