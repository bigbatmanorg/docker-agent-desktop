package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

// toolsetsLimit: MCP servers are started to list their tools; a slow server may take a while.
var toolsetsLimit = 90 * time.Second

// oauthLoginLimit: the user signs in in the browser.
var oauthLoginLimit = 5 * time.Minute

var oauthLimit = 30 * time.Second

// runToolsets implements `docker-agent-desktop-bridge toolsets` (roadmap 0.5 milestone 11): one JSON line with the
// engine fields (debugrun.go) and "file" (an absolute agent file). It runs `docker-agent debug
// toolsets --json <engine flags> -- <file>`, which starts the agent's toolsets (MCP servers
// included) and lists their tools, and prints {"event":"done","output":"<the JSON>","stderr":"…",
// "code":N}. Outputs are redacted as for `doctor`.
func runToolsets(stdin io.Reader, out *emitter) int {
	return runDebugList("toolsets", stdin, out)
}

// toolsetTypesLimit: listing the built-in toolset types starts nothing.
var toolsetTypesLimit = 30 * time.Second

// runToolsetTypes implements `docker-agent-desktop-bridge toolset-types` (1.2 M2): one JSON line
// with the engine fields; it runs `docker-agent toolsets --format json` with the engine's folders
// (the command takes only the global flags) and prints {"event":"done","output":"<the JSON>"}.
func runToolsetTypes(stdin io.Reader, out *emitter) int {
	var req engineRequest
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("toolset-types: %v", err)
	}
	if err := req.validate(); err != nil {
		return out.fail("toolset-types: %v", err)
	}
	args := []string{"toolsets", "--format", "json", "--config-dir", req.ConfigDir, "--data-dir", req.DataDir, "--cache-dir", req.CacheDir}
	res, err := runEngine(&req, args, toolsetTypesLimit)
	if err != nil {
		return out.fail("toolset-types: %v", err)
	}
	if res.TimedOut {
		return out.fail("docker-agent toolsets did not finish within %d s", int(toolsetTypesLimit/time.Second))
	}
	if res.Code != 0 {
		return out.fail("%s", shorten(lastLines(res.Stderr, 20), 4000))
	}
	out.emit(map[string]any{"event": "done", "output": res.Stdout})
	return 0
}

// runSkills implements `docker-agent-desktop-bridge skills` (roadmap 0.5 milestone 12) like `toolsets`: `docker-agent
// debug skills --json <engine flags> -- <file>`, run in "dir" (local skills are found from the
// working folder), lists every agent's skills with the path of each SKILL.md.
func runSkills(stdin io.Reader, out *emitter) int {
	return runDebugList("skills", stdin, out)
}

func runDebugList(what string, stdin io.Reader, out *emitter) int {
	var req struct {
		engineRequest
		File string `json:"file"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("%s: %v", what, err)
	}
	if err := req.validate(); err != nil {
		return out.fail("%s: %v", what, err)
	}
	if !filepath.IsAbs(req.File) {
		return out.fail("%s: the agent file must be an absolute path", what)
	}
	args := append(append([]string{"debug", what, "--json"}, req.engineFlags()...), "--", req.File)
	res, err := runEngine(&req.engineRequest, args, toolsetsLimit)
	if err != nil {
		return out.fail("%s: %v", what, err)
	}
	if res.TimedOut {
		// "reason" lets the window tell a time-out from a failure (1.2 M1).
		out.emit(map[string]any{"event": "error", "reason": "timeout", "message": fmt.Sprintf("docker-agent debug %s did not finish within %d s", what, int(toolsetsLimit/time.Second))})
		return 1
	}
	if res.Code != 0 {
		return out.fail("%s", shorten(lastLines(res.Stderr, 20), 4000))
	}
	out.emit(map[string]any{"event": "done", "output": res.Stdout, "stderr": shorten(res.Stderr, 64*1024), "code": res.Code})
	return 0
}

// checkResourceURL: an OAuth token is stored per MCP server address (http or https).
func checkResourceURL(raw string) error {
	if raw == "" || len(raw) > 2048 || strings.HasPrefix(raw, "-") {
		return errors.New("an http or https address is needed")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("an http or https address is needed")
	}
	return nil
}

// oauthEntry is what Docker Agent shows of a stored token: never the token itself.
type oauthEntry struct {
	ResourceURL string `json:"resource_url"`
	ExpiresAt   string `json:"expires_at,omitempty"`
	Expired     bool   `json:"expired"`
	Refresh     bool   `json:"has_refresh_token"`
	Scope       string `json:"scope,omitempty"`
}

// runOAuth implements `docker-agent-desktop-bridge oauth`: one JSON line with the engine fields and "action":
//   - "list": `debug oauth list --json`; prints {"event":"done","tokens":[…]} without any token
//     text (docker-agent prints a shortened access token; it is dropped here);
//   - "remove" with "url": `debug oauth remove -- <url>` (signs out of that server);
//   - "login" with "file" and "server": `debug oauth login -- <file> <server>`; docker-agent opens
//     the browser and waits for the sign-in (5 minutes at most).
func runOAuth(stdin io.Reader, out *emitter) int {
	var req struct {
		engineRequest
		Action string `json:"action"`
		URL    string `json:"url"`
		File   string `json:"file"`
		Server string `json:"server"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("oauth: %v", err)
	}
	if err := req.validate(); err != nil {
		return out.fail("oauth: %v", err)
	}
	var args []string
	limit := oauthLimit
	flags := req.engineFlags()
	switch req.Action {
	case "list":
		args = append([]string{"debug", "oauth", "list", "--json"}, flags...)
	case "remove":
		if err := checkResourceURL(req.URL); err != nil {
			return out.fail("oauth: %v", err)
		}
		args = append(append([]string{"debug", "oauth", "remove"}, flags...), "--", req.URL)
	case "login":
		if !filepath.IsAbs(req.File) {
			return out.fail("oauth: the agent file must be an absolute path")
		}
		if req.Server == "" || len(req.Server) > 2048 || strings.ContainsAny(req.Server, "\x00\r\n") {
			return out.fail("oauth: a server name is needed")
		}
		args = append(append([]string{"debug", "oauth", "login"}, flags...), "--", req.File, req.Server)
		limit = oauthLoginLimit
	default:
		return out.fail("oauth: unknown action %q (list, remove or login)", req.Action)
	}
	res, err := runEngine(&req.engineRequest, args, limit)
	if err != nil {
		return out.fail("oauth: %v", err)
	}
	if res.TimedOut {
		return out.fail("docker-agent debug oauth %s did not finish within %d s", req.Action, int(limit/time.Second))
	}
	if res.Code != 0 {
		return out.fail("%s", shorten(lastLines(res.Stderr+"\n"+res.Stdout, 20), 4000))
	}
	if req.Action != "list" {
		out.emit(map[string]any{"event": "done", "output": lastLines(res.Stdout, 5)})
		return 0
	}
	var raw []struct {
		ResourceURL string    `json:"resource_url"`
		Scope       string    `json:"scope"`
		ExpiresAt   time.Time `json:"expires_at"`
		Expired     bool      `json:"expired"`
		Refresh     bool      `json:"has_refresh_token"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(res.Stdout)), &raw); err != nil {
		return out.fail("oauth: unexpected output of docker-agent: %v", err)
	}
	tokens := make([]oauthEntry, 0, len(raw))
	for _, t := range raw {
		e := oauthEntry{ResourceURL: t.ResourceURL, Expired: t.Expired, Refresh: t.Refresh, Scope: t.Scope}
		if !t.ExpiresAt.IsZero() {
			e.ExpiresAt = t.ExpiresAt.UTC().Format(time.RFC3339)
		}
		tokens = append(tokens, e)
	}
	out.emit(map[string]any{"event": "done", "tokens": tokens})
	return 0
}

// lastLines keeps the last n non-empty lines of s.
func lastLines(s string, n int) string {
	var lines []string
	for _, l := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(l) != "" {
			lines = append(lines, l)
		}
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}
