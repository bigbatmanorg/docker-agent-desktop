// docker-agent-desktop-bridge: the helper process between the Docker Agent window and docker-agent.
// Overview: docs/ARCHITECTURE.md, "The helper".
//
//	docker-agent-desktop-bridge serve                       one JSON config line on stdin, then proxy until stopped
//	docker-agent-desktop-bridge fetch --url --sha256 --out  download and verify a file
//	docker-agent-desktop-bridge write-private --out <path>  write stdin to a file with mode 0600
//	docker-agent-desktop-bridge open                        one JSON line {"path"} or {"url"} on stdin: open with the system
//	docker-agent-desktop-bridge git                         one JSON line {"dir","query"} on stdin: git status or diff --numstat
//	docker-agent-desktop-bridge check-agent                 one JSON line on stdin: validate an agent file with docker-agent
//	docker-agent-desktop-bridge memory                      one JSON line {"db","op","id"}: list or delete memory entries
//	docker-agent-desktop-bridge list-models                 one JSON line {"baseUrl","keyVar","envFile","api","timeoutMs","request","credentials"}: models, a test request or the cloud login
//	docker-agent-desktop-bridge chatgpt                     one JSON line {"action","configDir"}: ChatGPT sign-in (status, login, logout, models)
//	docker-agent-desktop-bridge copy-self --out <path>      copy this binary to path (the docker-agent-desktop-mcp command), mode 0755
//	docker-agent-desktop-bridge browser-install --bin <agent-browser> --home <dir>   install Chrome for Testing under dir
//	docker-agent-desktop-bridge agent-tools                 MCP server of the builder agent (stdio; config in DOCKER_AGENT_DESKTOP_BUILDER_CONFIG)
//	docker-agent-desktop-bridge web-search                  MCP server: web_search through DOCKER_AGENT_DESKTOP_SEARCH_URL (stdio)
//	docker-agent-desktop-bridge instructions                turn_start hook: the instruction files DOCKER_AGENT_DESKTOP_INSTRUCTIONS lists
//	docker-agent-desktop-bridge instruction-tools           MCP server: stage_instruction alone (config in DOCKER_AGENT_DESKTOP_BUILDER_CONFIG)
//	docker-agent-desktop-bridge search-test                 one SearXNG query for the Settings Test button
//	docker-agent-desktop-bridge serve-managed               as serve, as an independent service (see owner.go, managed/)
//	docker-agent-desktop-bridge managed-launch              one config line: attach to or start the detached service
//	docker-agent-desktop-bridge managed-stop                one JSON line {"endpointFile","force"}: stop that service
//	docker-agent-desktop-bridge update-check                one JSON line {"home"}: ask GitHub for the latest release (update.go)
//	docker-agent-desktop-bridge update-start                one JSON line {"home","script","version","waitPid"}: start the installer detached
//	docker-agent-desktop-bridge version                     print {"version":"..."}
//
// docker-agent starts the two MCP servers through a copy of this binary named docker-agent-desktop-mcp on its PATH.
//
// Every line printed on stdout is one ASCII-only JSON object.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
	"unicode/utf16"
)

// version is set at build time: -ldflags "-X main.version=<package.json version>".
var version = "dev"

func main() {
	out := newEmitter(os.Stdout)
	if len(os.Args) < 2 {
		out.emit(map[string]any{"event": "error", "message": "usage: docker-agent-desktop-bridge serve|serve-managed|managed-launch|managed-stop|fetch|write-private|open|git|check-agent|list-models|memory|title|doctor|aliases|toolsets|skills|oauth|chatgpt|copy-self|browser-install|agent-tools|web-search|search-test|instructions|instruction-tools|update-check|update-start|version"})
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve-managed":
		os.Exit(runServeMode(os.Stdin, out, true))
	case "serve":
		os.Exit(runServe(os.Stdin, out))
	case "fetch":
		os.Exit(runFetch(os.Args[2:], os.Stdin, out))
	case "write-private":
		os.Exit(runWritePrivate(os.Args[2:], os.Stdin, out))
	case "open":
		os.Exit(runOpen(os.Stdin, out))
	case "git":
		os.Exit(runGit(os.Args[2:], os.Stdin, out))
	case "check-agent":
		os.Exit(runCheckAgent(os.Stdin, out))
	case "list-models":
		os.Exit(runListModels(os.Stdin, out))
	case "memory":
		os.Exit(runMemory(os.Stdin, out))
	case "title":
		os.Exit(runTitle(os.Stdin, out))
	case "doctor":
		os.Exit(runDoctor(os.Stdin, out))
	case "managed-stop":
		os.Exit(runManagedStop(os.Stdin, out))
	case "managed-launch":
		os.Exit(runManagedLaunch(os.Stdin, out))
	case "aliases":
		os.Exit(runAliases(os.Stdin, out))
	case "toolsets":
		os.Exit(runToolsets(os.Stdin, out))
	case "toolset-types":
		os.Exit(runToolsetTypes(os.Stdin, out))
	case "plans":
		os.Exit(runPlans(os.Stdin, out))
	case "skills":
		os.Exit(runSkills(os.Stdin, out))
	case "oauth":
		os.Exit(runOAuth(os.Stdin, out))
	case "chatgpt":
		os.Exit(runChatGPT(os.Stdin, out))
	case "copy-self":
		os.Exit(runCopySelf(os.Args[2:], out))
	case "browser-install":
		os.Exit(runBrowserInstall(os.Args[2:], out))
	case "agent-tools":
		os.Exit(runAgentTools(os.Stdin, os.Stdout))
	case "web-search":
		os.Exit(runWebSearch(os.Stdin, os.Stdout))
	case "instructions":
		os.Exit(runInstructionsHook(os.Stdin, os.Stdout))
	case "instruction-tools":
		os.Exit(runInstructionTools(os.Stdin, os.Stdout))
	case "search-test":
		os.Exit(runSearchTest(os.Stdin, out))
	case "update-check":
		os.Exit(runUpdateCheck(os.Stdin, out))
	case "update-start":
		os.Exit(runUpdateStart(os.Stdin, out))
	case "version":
		out.emit(map[string]any{"version": version})
	default:
		out.emit(map[string]any{"event": "error", "message": "unknown command " + os.Args[1]})
		os.Exit(2)
	}
}

// emitter writes one JSON object per line. Writes are serialised.
type emitter struct {
	mu sync.Mutex
	w  io.Writer
}

func newEmitter(w io.Writer) *emitter { return &emitter{w: w} }

func (e *emitter) emit(v any) {
	b := asciiJSON(v)
	e.mu.Lock()
	defer e.mu.Unlock()
	_, _ = e.w.Write(append(b, '\n'))
}

func (e *emitter) fail(format string, args ...any) int {
	e.emit(map[string]any{"event": "error", "message": fmt.Sprintf(format, args...)})
	return 1
}

// asciiJSON marshals v and escapes every non-ASCII character as \uXXXX (surrogate pairs above
// U+FFFF). Neutralino corrupts multi-byte characters that are split across output chunks.
func asciiJSON(v any) []byte {
	raw, err := json.Marshal(v)
	if err != nil {
		raw, _ = json.Marshal(map[string]string{"event": "error", "message": "internal: " + err.Error()})
	}
	var b bytes.Buffer
	for _, r := range string(raw) {
		switch {
		case r < 0x80:
			b.WriteByte(byte(r))
		case r <= 0xFFFF:
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			r1, r2 := utf16.EncodeRune(r)
			fmt.Fprintf(&b, `\u%04x\u%04x`, r1, r2)
		}
	}
	return b.Bytes()
}

// runWritePrivate writes stdin to --out with mode 0600: temp file in the same folder + rename.
func runWritePrivate(args []string, stdin io.Reader, out *emitter) int {
	fs := flag.NewFlagSet("write-private", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	path := fs.String("out", "", "absolute path of the file to write")
	if err := fs.Parse(args); err != nil {
		return out.fail("write-private: %v", err)
	}
	if !filepath.IsAbs(*path) {
		return out.fail("write-private: --out must be an absolute path")
	}
	data, err := io.ReadAll(stdin)
	if err != nil {
		return out.fail("write-private: reading stdin: %v", err)
	}
	if err := writePrivate(*path, data); err != nil {
		return out.fail("write-private: %v", err)
	}
	out.emit(map[string]any{"event": "done"})
	return 0
}

// renameFile is os.Rename; tests replace it.
var renameFile = os.Rename

// removeStalePrivate deletes temporary key files that a killed earlier run left behind. Files
// younger than a minute may belong to a writer that is still running.
func removeStalePrivate(dir string) {
	matches, _ := filepath.Glob(filepath.Join(dir, ".desktop-private-*"))
	for _, m := range matches {
		if st, err := os.Stat(m); err == nil && time.Since(st.ModTime()) > time.Minute {
			_ = os.Remove(m)
		}
	}
}

func writePrivate(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	removeStalePrivate(dir)
	f, err := os.CreateTemp(dir, ".desktop-private-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmp)
		}
	}()
	if err := f.Chmod(0o600); err != nil && !isWindows() {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	// Windows refuses the rename while another process (docker-agent, an editor) has the
	// target open; that is usually brief.
	for attempt := 1; ; attempt++ {
		err = renameFile(tmp, path)
		if err == nil || attempt == 5 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		return err
	}
	ok = true
	return nil
}

// runCopySelf copies this executable to --out (an absolute path) through a temporary file and a
// rename, with mode 0755. Docker Agent uses it for DOCKER_AGENT_DESKTOP_HOME/bin/mcp-<sha12>/docker-agent-desktop-mcp[.exe], the stable command
// name agent files use for Docker Agent's MCP servers. An existing file of the same size is kept.
func runCopySelf(args []string, out *emitter) int {
	fs := flag.NewFlagSet("copy-self", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dest := fs.String("out", "", "absolute path")
	if err := fs.Parse(args); err != nil || !filepath.IsAbs(*dest) {
		return out.fail("copy-self: --out must be an absolute path")
	}
	self, err := os.Executable()
	if err != nil {
		return out.fail("copy-self: %v", err)
	}
	src, err := os.Open(self)
	if err != nil {
		return out.fail("copy-self: %v", err)
	}
	defer src.Close()
	st, _ := src.Stat()
	if d, err := os.Stat(*dest); err == nil && st != nil && d.Size() == st.Size() {
		out.emit(map[string]any{"event": "done"})
		return 0
	}
	if err := os.MkdirAll(filepath.Dir(*dest), 0o755); err != nil {
		return out.fail("copy-self: %v", err)
	}
	if err := writeExtracted(src, *dest, 0o755); err != nil {
		return out.fail("copy-self: %v", err)
	}
	out.emit(map[string]any{"event": "done"})
	return 0
}
