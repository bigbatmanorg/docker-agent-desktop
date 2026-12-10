package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestWritePrivate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "home", ".env")
	if err := writePrivate(path, []byte("OLD=1\n")); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	code := runWritePrivate([]string{"--out", path}, strings.NewReader("KEY=välue\n"), newEmitter(&out))
	if code != 0 {
		t.Fatalf("code %d: %s", code, out.String())
	}
	got, _ := os.ReadFile(path)
	if string(got) != "KEY=välue\n" {
		t.Fatalf("content %q", got)
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(path)
		if st.Mode().Perm() != 0o600 {
			t.Fatalf("mode %o", st.Mode().Perm())
		}
	}
	entries, _ := os.ReadDir(filepath.Dir(path))
	if len(entries) != 1 {
		t.Fatalf("temp files left: %v", entries)
	}
}

func TestWritePrivateNeedsAbsolutePath(t *testing.T) {
	var out bytes.Buffer
	if code := runWritePrivate([]string{"--out", "rel/.env"}, strings.NewReader("x"), newEmitter(&out)); code != 1 {
		t.Fatalf("code %d", code)
	}
}

func TestAsciiJSON(t *testing.T) {
	b := asciiJSON(map[string]string{"m": "naïve wörld 🚀 <x>"})
	for _, c := range b {
		if c >= 0x80 {
			t.Fatalf("non-ASCII byte in %s", b)
		}
	}
	var back map[string]string
	if err := json.Unmarshal(b, &back); err != nil || back["m"] != "naïve wörld 🚀 <x>" {
		t.Fatalf("round trip: %v %q", err, back["m"])
	}
}

func TestRuntimeEnv(t *testing.T) {
	base := []string{"PATH=/bin", "DOCKER_AGENT_AUTO_UPDATE=1", "TELEMETRY_ENABLED=true", "=C:=C:\\x", "KEEP=1"}
	env := runtimeEnv(base, map[string]string{"DOCKER_AGENT_DEFAULT_MODEL": "endpoint/m"})
	joined := "\n" + strings.Join(env, "\n") + "\n"
	for _, want := range []string{"\nPATH=/bin\n", "\nKEEP=1\n", "\n=C:=C:\\x\n", "\nTELEMETRY_ENABLED=false\n",
		"\nDOCKER_AGENT_HIDE_TELEMETRY_BANNER=1\n", "\nDOCKER_AGENT_DEFAULT_MODEL=endpoint/m\n"} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing %q in %v", want, env)
		}
	}
	if strings.Contains(joined, "AUTO_UPDATE") || strings.Contains(joined, "TELEMETRY_ENABLED=true") {
		t.Errorf("unexpected entries: %v", env)
	}
}

func TestRuntimeArgs(t *testing.T) {
	c := &serveConfig{AgentsDir: "/a", WorkingDir: "/w", SessionDB: "/s.db", ConfigDir: "/c", DataDir: "/d", CacheDir: "/k"}
	got := strings.Join(runtimeArgs(c, "tok"), " ")
	want := "serve api /a --listen 127.0.0.1:0 --auth-token tok --working-dir /w --session-db /s.db --config-dir /c --data-dir /d --cache-dir /k"
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
	c.EnvFile = "/e/.env"
	if !strings.HasSuffix(strings.Join(runtimeArgs(c, "tok"), " "), " --env-from-file /e/.env") {
		t.Fatal("env file flag missing")
	}
}

// H6: DOCKER_AGENT_AUTO_UPDATE given in the config env is dropped too (any case on Windows).
func TestRuntimeEnvDropsAutoUpdateFromConfig(t *testing.T) {
	extra := map[string]string{"DOCKER_AGENT_AUTO_UPDATE": "1", "X": "y"}
	if runtime.GOOS == "windows" {
		extra["docker_agent_auto_update"] = "true"
	}
	env := runtimeEnv([]string{"PATH=/bin"}, extra)
	for _, kv := range env {
		if strings.Contains(strings.ToUpper(kv), "DOCKER_AGENT_AUTO_UPDATE") {
			t.Fatalf("auto-update variable kept: %v", env)
		}
	}
}

// H8: stale temporary key files from a killed run are removed; fresh ones (another writer) stay.
func TestWritePrivateRemovesStaleTemporaryFiles(t *testing.T) {
	dir := t.TempDir()
	stale := filepath.Join(dir, ".desktop-private-111")
	fresh := filepath.Join(dir, ".desktop-private-222")
	for _, p := range []string{stale, fresh} {
		if err := os.WriteFile(p, []byte("KEY=secret\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-2 * time.Minute)
	_ = os.Chtimes(stale, old, old)
	if err := writePrivate(filepath.Join(dir, ".env"), []byte("A=1\n")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Error("stale temporary file not removed")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Error("fresh temporary file removed")
	}
}

// H8: a rename that fails a few times (Windows: target briefly open) is retried.
func TestWritePrivateRetriesRename(t *testing.T) {
	calls := 0
	old := renameFile
	renameFile = func(from, to string) error {
		calls++
		if calls < 3 {
			return errors.New("sharing violation")
		}
		return os.Rename(from, to)
	}
	t.Cleanup(func() { renameFile = old })
	path := filepath.Join(t.TempDir(), ".env")
	if err := writePrivate(path, []byte("A=1\n")); err != nil {
		t.Fatal(err)
	}
	if calls != 3 {
		t.Fatalf("rename called %d times", calls)
	}
	if entries, _ := os.ReadDir(filepath.Dir(path)); len(entries) != 1 {
		t.Fatalf("temporary files left: %v", entries)
	}
}

// H7: runtime.log is created 0600 (existing files too) in a 0700 folder.
func TestRuntimeLogIsPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("modes are not used on Windows")
	}
	dir := filepath.Join(t.TempDir(), "projects", "p")
	path := filepath.Join(dir, "runtime.log")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := openRuntimeLog(path)
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	if st, _ := os.Stat(path); st.Mode().Perm() != 0o600 {
		t.Errorf("file mode %o", st.Mode().Perm())
	}
	if st, _ := os.Stat(dir); st.Mode().Perm() != 0o700 {
		t.Errorf("folder mode %o", st.Mode().Perm())
	}
}

// H7: past the limit, the log keeps only its last part, and appending writers continue at its end.
func TestRotateRuntimeLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "runtime.log")
	f, err := openRuntimeLog(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	line := strings.Repeat("x", 99) + "\n"
	for i := 0; i < 600; i++ { // 60,000 bytes
		_, _ = f.WriteString(line)
	}
	rotateRuntimeLog(path, 50_000, 10_000)
	st, _ := os.Stat(path)
	if st.Size() > 10_000 {
		t.Fatalf("size after rotation %d", st.Size())
	}
	_, _ = f.WriteString("tail\n")
	b, _ := os.ReadFile(path)
	if !strings.HasSuffix(string(b), line+"tail\n") || strings.Contains(string(b), "\x00") {
		t.Fatalf("unexpected content end %q", b[max(0, len(b)-120):])
	}
	rotateRuntimeLog(path, 50_000, 10_000) // below the limit: unchanged
	if b2, _ := os.ReadFile(path); len(b2) != len(b) {
		t.Fatal("rotated below the limit")
	}
}
