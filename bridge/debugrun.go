package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// engineRequest is the part of a sub-command's JSON line that says how to run docker-agent once
// outside the server, with the same environment as the folder's runtime: the binary, its folders,
// DOCKER_AGENT_DESKTOP_HOME/.env (passed with --env-from-file, never read into a command line) and the variables
// Docker Agent sets (DOCKER_AGENT_DEFAULT_MODEL, DOCKER_AGENT_DESKTOP_MEMORY_DB).
type engineRequest struct {
	Runtime   string            `json:"runtime"`
	ConfigDir string            `json:"configDir"`
	DataDir   string            `json:"dataDir"`
	CacheDir  string            `json:"cacheDir"`
	EnvFile   string            `json:"envFile"`
	Env       map[string]string `json:"env"`
	// Dir is the working folder of the run (a chat's folder); empty: the runtime's folder.
	Dir string `json:"dir"`
}

func (r *engineRequest) validate() error {
	for _, p := range []string{r.Runtime, r.ConfigDir, r.DataDir, r.CacheDir} {
		if !filepath.IsAbs(p) {
			return errors.New("every path must be absolute")
		}
	}
	if r.EnvFile != "" && !filepath.IsAbs(r.EnvFile) {
		return errors.New("every path must be absolute")
	}
	if r.Dir != "" && !filepath.IsAbs(r.Dir) {
		return errors.New("every path must be absolute")
	}
	return nil
}

// engineFlags are docker-agent's global folder flags and the env file.
func (r *engineRequest) engineFlags() []string {
	f := []string{"--config-dir", r.ConfigDir, "--data-dir", r.DataDir, "--cache-dir", r.CacheDir}
	if r.EnvFile != "" {
		f = append(f, "--env-from-file", r.EnvFile)
	}
	return f
}

const engineOutputLimit = 1 << 20

// limitedBuffer keeps the first engineOutputLimit bytes and drops the rest.
type limitedBuffer struct {
	bytes.Buffer
	cut bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := engineOutputLimit - b.Len(); room < len(p) {
		if room > 0 {
			b.Buffer.Write(p[:room])
		}
		b.cut = true
		return len(p), nil
	}
	return b.Buffer.Write(p)
}

// engineResult of one docker-agent run. Both outputs are redacted and without ANSI escapes.
type engineResult struct {
	Stdout   string
	Stderr   string
	Code     int
	TimedOut bool
	Cut      bool
}

// runEngine runs docker-agent with args (no shell: values are argv elements) under a time limit.
func runEngine(req *engineRequest, args []string, limit time.Duration) (engineResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	cmd := exec.CommandContext(ctx, req.Runtime, args...)
	cmd.Env = runtimeEnv(os.Environ(), req.Env)
	cmd.Dir = req.Dir
	if cmd.Dir == "" {
		cmd.Dir = filepath.Dir(req.Runtime)
	}
	var stdout, stderr limitedBuffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	cmd.WaitDelay = 2 * time.Second
	hideWindow(cmd)
	err := cmd.Run()
	res := engineResult{Code: 0, TimedOut: errors.Is(ctx.Err(), context.DeadlineExceeded), Cut: stdout.cut || stderr.cut}
	var exitErr *exec.ExitError
	if err != nil {
		if errors.As(err, &exitErr) {
			res.Code = exitErr.ExitCode()
		} else if !res.TimedOut {
			return res, err
		} else {
			res.Code = -1
		}
	}
	secrets := envSecrets(req.EnvFile)
	res.Stdout = redact(ansiEscape.ReplaceAllString(stdout.String(), ""), secrets)
	res.Stderr = redact(ansiEscape.ReplaceAllString(stderr.String(), ""), secrets)
	return res, nil
}

// envSecrets are the values of DOCKER_AGENT_DESKTOP_HOME/.env (API keys), longest first, so that no output line of a
// docker-agent run can carry one. Short values (under 6 characters) are not treated as secrets.
func envSecrets(path string) []string {
	if path == "" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := strings.TrimPrefix(strings.TrimSpace(sc.Text()), "export ")
		eq := strings.IndexByte(line, '=')
		if eq <= 0 || strings.HasPrefix(line, "#") {
			continue
		}
		v := strings.TrimSpace(line[eq+1:])
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		if len(v) >= 6 {
			out = append(out, v)
		}
	}
	sort.Slice(out, func(i, j int) bool { return len(out[i]) > len(out[j]) })
	return out
}

func redact(s string, secrets []string) string {
	for _, v := range secrets {
		s = strings.ReplaceAll(s, v, "[redacted]")
	}
	return s
}

// shorten cuts a message to n bytes.
func shorten(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}
