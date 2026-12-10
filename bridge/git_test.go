package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGitStatusAndNumstat(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	run("init", "-q")
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	run("add", "a.txt")
	run("commit", "-q", "-m", "first")
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\nTWO\nthree\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "new file.txt"), []byte("x\n"), 0o644)
	var out strings.Builder
	if code := runGit(nil, strings.NewReader(`{"dir":`+jsonString(dir)+`,"query":"status"}`+"\n"), newEmitter(&out)); code != 0 {
		t.Fatalf("status: %d %s", code, out.String())
	}
	if !strings.Contains(out.String(), ` M a.txt`) || !strings.Contains(out.String(), `?? \"new file.txt\"`) && !strings.Contains(out.String(), `?? new file.txt`) {
		t.Fatalf("status output %s", out.String())
	}
	out.Reset()
	if code := runGit(nil, strings.NewReader(`{"dir":`+jsonString(dir)+`,"query":"numstat"}`+"\n"), newEmitter(&out)); code != 0 || !strings.Contains(out.String(), `2\t1\ta.txt`) {
		t.Fatalf("numstat: %d %s", code, out.String())
	}
}

func TestGitRefusesAnythingElse(t *testing.T) {
	dir := t.TempDir()
	for _, tc := range []struct {
		args []string
		line string
	}{
		{nil, `{"dir":` + jsonString(dir) + `,"query":"log"}`},
		{nil, `{"dir":` + jsonString(dir) + `,"query":"status","extra":"--exec=x"}`},
		{nil, `{"dir":"relative","query":"status"}`},
		{[]string{"--", "log"}, `{"dir":` + jsonString(dir) + `,"query":"status"}`},
	} {
		var out strings.Builder
		if code := runGit(tc.args, strings.NewReader(tc.line+"\n"), newEmitter(&out)); code != 1 || !strings.Contains(out.String(), "error") {
			t.Errorf("%v %s: code %d %s", tc.args, tc.line, code, out.String())
		}
	}
}

func TestGitOutsideARepository(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	t.Setenv("GIT_CEILING_DIRECTORIES", filepath.Dir(t.TempDir()))
	dir := t.TempDir()
	var out strings.Builder
	if code := runGit(nil, strings.NewReader(`{"dir":`+jsonString(dir)+`,"query":"status"}`+"\n"), newEmitter(&out)); code != 1 || !strings.Contains(out.String(), "not a git repository") {
		t.Fatalf("code %d %s", code, out.String())
	}
}

// B1: a repository's own configuration must not run anything when Docker Agent reads its status:
// fsmonitor, hooks, an external diff, a textconv driver and a clean filter all write a marker.
func TestGitRunsNothingFromTheRepository(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	marks := t.TempDir()
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	run("init", "-q")
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "b.dat"), []byte("one\n"), 0o644)
	run("add", "a.txt", "b.dat")
	run("commit", "-q", "-m", "first")
	// Planted after the commit, so setting them up does not trigger them.
	mark := func(name string) string { return "echo x > '" + filepath.ToSlash(filepath.Join(marks, name)) + "'" }
	hooks := filepath.Join(dir, ".git", "hooks")
	_ = os.MkdirAll(hooks, 0o755)
	for _, h := range []string{"post-index-change", "pre-commit", "post-checkout"} {
		_ = os.WriteFile(filepath.Join(hooks, h), []byte("#!/bin/sh\n"+mark("hook-"+h)+"\n"), 0o755)
	}
	run("config", "core.fsmonitor", mark("fsmonitor"))
	run("config", "diff.external", mark("external"))
	run("config", "diff.evil.textconv", mark("textconv")+"; cat")
	run("config", "diff.evil.command", mark("diffcommand"))
	run("config", "filter.evil.clean", mark("clean")+"; cat")
	run("config", "filter.evil.process", mark("process"))
	run("config", "filter.evil.required", "true")
	_ = os.WriteFile(filepath.Join(dir, ".gitattributes"), []byte("*.dat diff=evil filter=evil\n*.txt diff=evil filter=evil\n"), 0o644)
	// Modify both files with a different size so git must look at their contents.
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "b.dat"), []byte("one\ntwo\n"), 0o644)
	// Touch the index so its stat data is racy and git re-reads files.
	old := time.Now().Add(-time.Hour)
	_ = os.Chtimes(filepath.Join(dir, ".git", "index"), old, old)
	for _, q := range []string{"status", "numstat"} {
		var out strings.Builder
		if code := runGit(nil, strings.NewReader(`{"dir":`+jsonString(dir)+`,"query":"`+q+`"}`+"\n"), newEmitter(&out)); code != 0 {
			t.Fatalf("%s: %d %s", q, code, out.String())
		}
		if q == "numstat" && !strings.Contains(out.String(), `1\t0\ta.txt`) {
			t.Errorf("numstat output %s", out.String())
		}
	}
	entries, _ := os.ReadDir(marks)
	for _, e := range entries {
		t.Errorf("repository configuration ran: %s", e.Name())
	}
}

func gitRepo(t *testing.T) (string, func(args ...string)) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	run("init", "-q")
	run("config", "core.autocrlf", "false")
	return dir, run
}

func gitQuery(t *testing.T, line string) (int, string) {
	t.Helper()
	var out strings.Builder
	code := runGit(nil, strings.NewReader(line+"\n"), newEmitter(&out))
	return code, out.String()
}

func diffLine(dir string, extra string) string {
	return `{"dir":` + jsonString(dir) + `,"query":"diff"` + extra + `}`
}

func TestGitDiff(t *testing.T) {
	dir, run := gitRepo(t)
	_ = os.WriteFile(filepath.Join(dir, "a b.txt"), []byte("one\r\ntwo\r\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "old.txt"), []byte("keep\nthese\nlines\nhere\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "pic.bin"), []byte{0, 1, 2, 3}, 0o644)
	run("add", ".")
	run("commit", "-q", "-m", "first")
	_ = os.WriteFile(filepath.Join(dir, "a b.txt"), []byte("one\r\nTWO\r\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "pic.bin"), []byte{0, 9, 9, 9, 9}, 0o644)
	run("mv", "old.txt", "new.txt")
	_ = os.WriteFile(filepath.Join(dir, "fresh.txt"), []byte("hello\n"), 0o644)

	// Staged and unstaged together, CRLF kept, a name with a space.
	code, out := gitQuery(t, diffLine(dir, `,"path":"a b.txt"`))
	if code != 0 || !strings.Contains(out, `-two\r\n+TWO\r\n`) {
		t.Fatalf("diff: %d %s", code, out)
	}
	// A binary file: git says so, nothing else.
	code, out = gitQuery(t, diffLine(dir, `,"path":"pic.bin"`))
	if code != 0 || !strings.Contains(out, "Binary files a/pic.bin and b/pic.bin differ") {
		t.Fatalf("binary: %d %s", code, out)
	}
	// A rename with both paths.
	code, out = gitQuery(t, diffLine(dir, `,"path":"new.txt","oldPath":"old.txt"`))
	if code != 0 || !strings.Contains(out, "rename from old.txt") || !strings.Contains(out, "rename to new.txt") {
		t.Fatalf("rename: %d %s", code, out)
	}
	// An untracked file against nothing.
	code, out = gitQuery(t, diffLine(dir, `,"path":"fresh.txt","untracked":true`))
	if code != 0 || !strings.Contains(out, `+hello`) || !strings.Contains(out, "new file mode") {
		t.Fatalf("untracked: %d %s", code, out)
	}
	// A glob is a name, not a pattern.
	code, out = gitQuery(t, diffLine(dir, `,"path":"*.txt"`))
	if code != 0 || strings.Contains(out, "a b.txt") {
		t.Fatalf("glob: %d %s", code, out)
	}
	// From a subfolder: paths stay relative to the repository root.
	_ = os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	code, out = gitQuery(t, diffLine(filepath.Join(dir, "sub"), `,"path":"a b.txt"`))
	if code != 0 || !strings.Contains(out, "+TWO") {
		t.Fatalf("subfolder: %d %s", code, out)
	}
}

func TestGitDiffRefusesPathsOutside(t *testing.T) {
	dir, _ := gitRepo(t)
	for _, extra := range []string{
		`,"path":"../outside.txt"`,
		`,"path":"sub/../../x"`,
		`,"path":"sub\\..\\..\\x"`,
		`,"path":"/etc/passwd"`,
		`,"path":"C:/Windows/win.ini"`,
		`,"path":""`,
		`,"path":"a","oldPath":"../b"`,
		`,"path":"a","oldPath":"b","untracked":true`,
	} {
		if code, out := gitQuery(t, diffLine(dir, extra)); code != 1 || !strings.Contains(out, `"error"`) {
			t.Errorf("%s: code %d %s", extra, code, out)
		}
	}
	if code, out := gitQuery(t, `{"dir":`+jsonString(dir)+`,"query":"status","path":"a"}`); code != 1 {
		t.Errorf("status with a path: %d %s", code, out)
	}
}

// The diff of a file with a filter and a textconv driver runs neither (B1 for the new query).
func TestGitDiffRunsNothingFromTheRepository(t *testing.T) {
	dir, run := gitRepo(t)
	marks := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "a.dat"), []byte("one\n"), 0o644)
	run("add", "a.dat")
	run("commit", "-q", "-m", "first")
	mark := func(name string) string { return "echo x > '" + filepath.ToSlash(filepath.Join(marks, name)) + "'" }
	run("config", "core.fsmonitor", mark("fsmonitor"))
	run("config", "diff.external", mark("external"))
	run("config", "diff.evil.textconv", mark("textconv")+"; cat")
	run("config", "diff.evil.command", mark("diffcommand"))
	run("config", "filter.evil.clean", mark("clean")+"; cat")
	run("config", "filter.evil.process", mark("process"))
	run("config", "filter.evil.required", "true")
	_ = os.WriteFile(filepath.Join(dir, ".gitattributes"), []byte("*.dat diff=evil filter=evil\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "a.dat"), []byte("one\ntwo\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "b.dat"), []byte("new\n"), 0o644)
	old := time.Now().Add(-time.Hour)
	_ = os.Chtimes(filepath.Join(dir, ".git", "index"), old, old)
	if code, out := gitQuery(t, diffLine(dir, `,"path":"a.dat"`)); code != 0 || !strings.Contains(out, "+two") {
		t.Fatalf("diff: %d %s", code, out)
	}
	if code, out := gitQuery(t, diffLine(dir, `,"path":"b.dat","untracked":true`)); code != 0 || !strings.Contains(out, "+new") {
		t.Fatalf("untracked: %d %s", code, out)
	}
	entries, _ := os.ReadDir(marks)
	for _, e := range entries {
		t.Errorf("repository configuration ran: %s", e.Name())
	}
}

func TestGitDiffWithoutACommit(t *testing.T) {
	dir, run := gitRepo(t)
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o644)
	run("add", "a.txt")
	_ = os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o644)
	if code, out := gitQuery(t, diffLine(dir, `,"path":"a.txt"`)); code != 0 || !strings.Contains(out, "+one") || !strings.Contains(out, "+two") {
		t.Fatalf("diff: %d %s", code, out)
	}
}

func TestGitIgnored(t *testing.T) {
	dir, _ := gitRepo(t)
	_ = os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("node_modules/\n*.log\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, "node_modules", "x"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "node_modules", "x", "i.js"), []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "run.log"), []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "keep.txt"), []byte("x"), 0o644)
	code, out := gitQuery(t, `{"dir":`+jsonString(dir)+`,"query":"ignored"}`)
	if code != 0 || !strings.Contains(out, `node_modules/\u0000`) || !strings.Contains(out, `run.log\u0000`) || strings.Contains(out, "keep.txt") {
		t.Fatalf("ignored: %d %s", code, out)
	}
}

func TestGitDiffIsLimited(t *testing.T) {
	dir, run := gitRepo(t)
	_ = os.WriteFile(filepath.Join(dir, "big.txt"), []byte("x\n"), 0o644)
	run("add", "big.txt")
	run("commit", "-q", "-m", "first")
	_ = os.WriteFile(filepath.Join(dir, "big.txt"), []byte(strings.Repeat("a line of text\n", 100000)), 0o644)
	code, out := gitQuery(t, diffLine(dir, `,"path":"big.txt"`))
	if code != 0 || !strings.Contains(out, `"truncated":true`) || len(out) > 3<<20 {
		t.Fatalf("limit: %d len %d", code, len(out))
	}
}

// Found in the GUI check of 2026-12-10: a folder inside a larger repository showed every change
// of that repository as "changes in this folder". status and numstat cover the folder only; paths
// stay relative to the repository root, as the diff query expects.
func TestGitStatusOfASubfolder(t *testing.T) {
	dir, run := gitRepo(t)
	if err := os.MkdirAll(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"top.txt", "sub/in.txt"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("a\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	run("add", "top.txt", "sub/in.txt")
	run("commit", "-qm", "init")
	for _, f := range []string{"top.txt", "sub/in.txt"} {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("a\nb\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	sub := filepath.Join(dir, "sub")
	for _, q := range []string{"status", "numstat"} {
		code, out := gitQuery(t, `{"dir":`+jsonString(sub)+`,"query":"`+q+`"}`)
		if code != 0 || !strings.Contains(out, "sub/in.txt") || strings.Contains(out, "top.txt") {
			t.Fatalf("%s of the subfolder: code %d, %s", q, code, out)
		}
		code, out = gitQuery(t, `{"dir":`+jsonString(dir)+`,"query":"`+q+`"}`)
		if code != 0 || !strings.Contains(out, "sub/in.txt") || !strings.Contains(out, "top.txt") {
			t.Fatalf("%s of the root: code %d, %s", q, code, out)
		}
	}
}
