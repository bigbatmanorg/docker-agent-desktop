package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// gitQueries are the only fixed git command lines `docker-agent-desktop-bridge git` runs (roadmap 0.3 milestone 4;
// "ignored" for the file browser of 0.5 milestone 10). Submodules are left out: git would run
// inside them with their own configuration. "diff" (runDiff) builds its line from these flags and
// the request's paths, which only ever follow "--" with literal pathspec magic.
// status and numstat end with the pathspec "." (the folder itself): a folder inside a larger
// repository lists only its own changes; paths stay relative to the repository root.
var gitQueries = map[string][]string{
	"status":  {"status", "--porcelain", "--ignore-submodules=all", "--", "."},
	"numstat": {"diff", "--numstat", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--", "."},
	"ignored": {"ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"},
}

var diffFlags = []string{"--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=all", "-M"}

// gitOutputMax is the most output `docker-agent-desktop-bridge git` prints (1 MB).
const gitOutputMax = 1 << 20

// safeGitArgs are put before every query so that nothing configured in the repository runs
// (review B1): no fsmonitor, no hooks (an empty hooks folder), no external diff. Clean filters
// and filter processes are switched off per driver by filterOverrides.
func safeGitArgs(emptyHooks string) []string {
	return []string{
		"-c", "core.fsmonitor=false",
		"-c", "core.hooksPath=" + emptyHooks,
		"-c", "diff.external=",
		"-c", "core.untrackedCache=false",
	}
}

// filterOverrides lists the filter drivers the repository configures (reading configuration runs
// nothing) and empties their commands, so git treats each file as unfiltered.
func filterOverrides(ctx context.Context, dir string, env []string) []string {
	cmd := exec.CommandContext(ctx, "git", "config", "--null", "--name-only", "--get-regexp", `^filter\.`)
	cmd.Dir = dir
	cmd.Env = env
	hideWindow(cmd)
	out, _ := cmd.Output() // exit 1 when there are none
	seen := map[string]bool{}
	var args []string
	for _, key := range strings.Split(string(out), "\x00") {
		key = strings.TrimSpace(key)
		i := strings.LastIndex(key, ".")
		if !strings.HasPrefix(key, "filter.") || i <= len("filter.") {
			continue
		}
		name := key[len("filter."):i]
		if seen[name] {
			continue
		}
		seen[name] = true
		for _, k := range []string{"clean", "smudge", "process"} {
			args = append(args, "-c", "filter."+name+"."+k+"=")
		}
		args = append(args, "-c", "filter."+name+".required=false")
	}
	return args
}

// checkRepoPath accepts a path as git status prints it: relative to the repository root, with
// "/" (or "\\" on Windows) between names, never absolute, never with a ".." name or a NUL.
func checkRepoPath(p string) error {
	if p == "" || len(p) > 4096 {
		return errors.New("the path is empty or too long")
	}
	if strings.ContainsRune(p, 0) {
		return errors.New("the path contains a NUL")
	}
	if filepath.IsAbs(p) || strings.HasPrefix(p, "/") || strings.HasPrefix(p, "\\") || len(p) >= 2 && p[1] == ':' {
		return errors.New("the path must be relative to the repository")
	}
	for _, name := range strings.FieldsFunc(p, func(r rune) bool { return r == '/' || r == '\\' }) {
		if name == ".." {
			return errors.New("the path leaves the repository")
		}
	}
	return nil
}

type gitRunner struct {
	ctx  context.Context
	env  []string
	safe []string
}

// run runs git with the safe arguments in dir; a non-zero exit is returned as code, not as err.
func (g *gitRunner) run(dir string, args ...string) (stdout, stderr string, code int, err error) {
	cmd := exec.CommandContext(g.ctx, "git", append(append([]string{}, g.safe...), args...)...)
	cmd.Dir = dir
	cmd.Env = g.env
	var o, e bytes.Buffer
	cmd.Stdout = &o
	cmd.Stderr = &e
	hideWindow(cmd)
	err = cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return o.String(), e.String(), ee.ExitCode(), nil
	}
	return o.String(), e.String(), 0, err
}

func gitFailure(stderr string, code int) string {
	msg := strings.TrimSpace(stderr)
	if strings.Contains(strings.ToLower(msg), "not a git repository") {
		return "not a git repository"
	}
	if msg == "" {
		msg = fmt.Sprintf("git exited with %d", code)
	}
	return "git: " + msg
}

// runDiff prints the diff of one changed file against HEAD (staged and unstaged together), with a
// rename when oldPath is given, or of an untracked file against nothing. Paths are relative to the
// repository root, as `git status --porcelain` prints them.
func (g *gitRunner) runDiff(dir, path, oldPath string, untracked bool) (string, error) {
	top, stderr, code, err := g.run(dir, "rev-parse", "--show-toplevel")
	if err != nil || code != 0 {
		if err == nil {
			err = errors.New(gitFailure(stderr, code))
		}
		return "", err
	}
	top = strings.TrimRight(top, "\r\n")
	if untracked {
		// --no-index exits 1 when the files differ, which they always do here.
		o, e, c, err := g.run(top, append(append([]string{"diff", "--no-index"}, diffFlags[:3]...), "--", "/dev/null", path)...)
		if err != nil || c > 1 {
			if err == nil {
				err = errors.New(gitFailure(e, c))
			}
			return "", err
		}
		return o, nil
	}
	spec := []string{":(top,literal)" + path}
	if oldPath != "" {
		spec = append(spec, ":(top,literal)"+oldPath)
	}
	if _, _, c, err := g.run(top, "rev-parse", "--verify", "-q", "HEAD^{commit}"); err == nil && c == 0 {
		o, e, c, err := g.run(top, append(append(append([]string{"diff", "HEAD"}, diffFlags...), "--"), spec...)...)
		if err != nil || c != 0 {
			if err == nil {
				err = errors.New(gitFailure(e, c))
			}
			return "", err
		}
		return o, nil
	}
	// No commit yet: what is staged, then what changed since.
	var all strings.Builder
	for _, first := range [][]string{{"diff", "--cached"}, {"diff"}} {
		o, e, c, err := g.run(top, append(append(append(first, diffFlags...), "--"), spec...)...)
		if err != nil || c != 0 {
			if err == nil {
				err = errors.New(gitFailure(e, c))
			}
			return "", err
		}
		all.WriteString(o)
	}
	return all.String(), nil
}

// runGit implements `docker-agent-desktop-bridge git`: one JSON line {"dir": "<abs folder>", "query":
// "status"|"numstat"|"ignored"|"diff"} on stdin, nothing on the command line; "diff" also takes
// "path", optional "oldPath" and "untracked". Prints {"event":"done","output":"...","truncated":bool}
// or an error ("not a git repository" outside one).
func runGit(args []string, stdin io.Reader, out *emitter) int {
	if len(args) > 0 {
		return out.fail("git: takes no arguments; send {\"dir\",\"query\"} on stdin")
	}
	var req struct {
		Dir       string `json:"dir"`
		Query     string `json:"query"`
		Path      string `json:"path"`
		OldPath   string `json:"oldPath"`
		Untracked bool   `json:"untracked"`
	}
	line, err := readLine(stdin)
	if err != nil {
		return out.fail("git: %v", err)
	}
	dec := json.NewDecoder(strings.NewReader(line))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		return out.fail("git: invalid request: %v", err)
	}
	argv, ok := gitQueries[req.Query]
	if !ok && req.Query != "diff" {
		return out.fail("git: unknown query %q (only status, numstat, ignored and diff)", req.Query)
	}
	if req.Query == "diff" {
		if err := checkRepoPath(req.Path); err != nil {
			return out.fail("git: %v", err)
		}
		if req.OldPath != "" {
			if err := checkRepoPath(req.OldPath); err != nil {
				return out.fail("git: %v", err)
			}
		}
		if req.Untracked && req.OldPath != "" {
			return out.fail("git: an untracked file has no old path")
		}
	} else if req.Path != "" || req.OldPath != "" || req.Untracked {
		return out.fail("git: only diff takes a path")
	}
	if !filepath.IsAbs(req.Dir) {
		return out.fail("git: dir must be an absolute path")
	}
	if st, err := os.Stat(req.Dir); err != nil || !st.IsDir() {
		return out.fail("git: %s is not a folder", req.Dir)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	// No index lock that could disturb the agent's own git commands; never ask for credentials.
	env := append(os.Environ(), "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	emptyHooks, err := os.MkdirTemp("", "docker-agent-desktop-git-hooks-")
	if err != nil {
		return out.fail("git: %v", err)
	}
	defer os.RemoveAll(emptyHooks)
	g := &gitRunner{ctx: ctx, env: env, safe: append(safeGitArgs(emptyHooks), filterOverrides(ctx, req.Dir, env)...)}
	var o string
	if req.Query == "diff" {
		o, err = g.runDiff(req.Dir, req.Path, req.OldPath, req.Untracked)
		if err != nil {
			return out.fail("%v", err)
		}
	} else {
		stdout, stderr, code, err := g.run(req.Dir, argv...)
		if err != nil {
			return out.fail("git: %v", err)
		}
		if code != 0 {
			return out.fail("%s", gitFailure(stderr, code))
		}
		o = stdout
	}
	truncated := len(o) > gitOutputMax
	if truncated {
		o = o[:gitOutputMax]
	}
	out.emit(map[string]any{"event": "done", "output": o, "truncated": truncated})
	return 0
}
