package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// jsonString quotes s as a JSON string (tests build config lines with it).
func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// readLine reads the first line of stdin.
func readLine(stdin io.Reader) (string, error) {
	line, err := bufio.NewReader(stdin).ReadString('\n')
	if err != nil && strings.TrimSpace(line) == "" {
		return "", fmt.Errorf("no config line on stdin: %v", err)
	}
	return line, nil
}

// readConfigLine reads one JSON line from stdin into v.
func readConfigLine(stdin io.Reader, v any) error {
	line, err := readLine(stdin)
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(line), v)
}

// checkOpenURL allows http and https addresses with a host, without whitespace or control
// characters, up to 2048 characters.
func checkOpenURL(raw string) error {
	if len(raw) > 2048 {
		return errors.New("the address is too long")
	}
	for _, r := range raw {
		if r <= ' ' || r == 0x7f {
			return errors.New("the address contains spaces or control characters")
		}
	}
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("only http and https addresses are opened, not %q", u.Scheme)
	}
	if u.Host == "" || u.Hostname() == "" {
		return errors.New("the address has no host")
	}
	return nil
}

// appHome is DOCKER_AGENT_DESKTOP_HOME, or ~/.docker-agent-desktop (the app's rule, docs/ARCHITECTURE.md).
func appHome() (string, error) {
	if h := os.Getenv("DOCKER_AGENT_DESKTOP_HOME"); h != "" {
		return filepath.Abs(h)
	}
	u, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(u, ".docker-agent-desktop"), nil
}

// sameDir compares folder paths (case-insensitive on Windows).
func sameDir(a, b string) bool {
	if isWindows() {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// isAgentsDir: DOCKER_AGENT_DESKTOP_HOME/agents, or a folder's .docker-agent-desktop/agents.
func isAgentsDir(dir, home string) bool {
	if sameDir(dir, filepath.Join(home, "agents")) {
		return true
	}
	return sameDir(filepath.Base(dir), "agents") && sameDir(filepath.Base(filepath.Dir(dir)), ".docker-agent-desktop")
}

// isLogDir: a folder holding Docker Agent's app log (the install folder) or a runtime log ("Open log folder").
func isLogDir(dir string) bool {
	for _, name := range []string{"docker-agent-desktop.log", "runtime.log"} {
		if st, err := os.Stat(filepath.Join(dir, name)); err == nil && st.Mode().IsRegular() {
			return true
		}
	}
	return false
}

// checkOpenPath allows only agent files (.yaml/.yml) in DOCKER_AGENT_DESKTOP_HOME/agents or <folder>/.docker-agent-desktop/agents,
// those two folders themselves ("Reveal folder"), and folders holding docker-agent-desktop.log or runtime.log.
func checkOpenPath(p, home string) error {
	if !filepath.IsAbs(p) {
		return errors.New("the path must be absolute")
	}
	if filepath.Clean(p) != p {
		return errors.New("the path is not clean")
	}
	st, err := os.Stat(p)
	if err != nil {
		return fmt.Errorf("%s does not exist", p)
	}
	if st.IsDir() {
		if isAgentsDir(p, home) || isLogDir(p) {
			return nil
		}
		return fmt.Errorf("%s is not under an agents folder", p)
	}
	if !isAgentsDir(filepath.Dir(p), home) {
		return fmt.Errorf("%s is not under an agents folder", p)
	}
	ext := strings.ToLower(filepath.Ext(p))
	if ext != ".yaml" && ext != ".yml" || !st.Mode().IsRegular() {
		return fmt.Errorf("%s is not an agent file", p)
	}
	return nil
}

// runsCode lists file types the system's default program would run instead of showing: they are
// never opened from a workspace folder ("Open in editor" of the file browser, 0.5 milestone 10).
var runsCode = map[string]bool{
	".exe": true, ".com": true, ".bat": true, ".cmd": true, ".ps1": true, ".psm1": true, ".psd1": true,
	".vbs": true, ".vbe": true, ".js": true, ".jse": true, ".wsf": true, ".wsh": true, ".msi": true,
	".msp": true, ".mst": true, ".scr": true, ".pif": true, ".lnk": true, ".url": true, ".hta": true,
	".cpl": true, ".reg": true, ".jar": true, ".appref-ms": true, ".application": true, ".gadget": true,
	".msc": true, ".inf": true, ".scf": true, ".chm": true, ".dll": true, ".sys": true, ".library-ms": true,
	".settingcontent-ms": true, ".desktop": true, ".appimage": true, ".run": true, ".deb": true,
	".rpm": true, ".flatpakref": true, ".flatpak": true, ".snap": true, ".sh": true, ".bash": true,
	".py": true, ".pl": true, ".rb": true, ".command": true, ".xpi": true, ".crx": true,
}

// inside reports whether p is root or below it (case-insensitive on Windows).
func inside(p, root string) bool {
	if sameDir(p, root) {
		return true
	}
	prefix := strings.TrimRight(root, string(filepath.Separator)) + string(filepath.Separator)
	if isWindows() {
		return strings.HasPrefix(strings.ToLower(p), strings.ToLower(prefix))
	}
	return strings.HasPrefix(p, prefix)
}

// checkWorkspacePath allows a folder inside root (Reveal) or a regular file inside root whose type
// does not run code and that is not marked executable (Open in editor). Symbolic links are resolved
// first, so a link cannot lead out of root.
func checkWorkspacePath(p, root string) error {
	for _, x := range []string{p, root} {
		if !filepath.IsAbs(x) {
			return errors.New("the path must be absolute")
		}
		if filepath.Clean(x) != x {
			return errors.New("the path is not clean")
		}
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return fmt.Errorf("%s does not exist", root)
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return fmt.Errorf("%s does not exist", p)
	}
	if !inside(real, realRoot) {
		return fmt.Errorf("%s is not inside %s", p, root)
	}
	st, err := os.Stat(real)
	if err != nil {
		return fmt.Errorf("%s does not exist", p)
	}
	if st.IsDir() {
		return nil
	}
	if !st.Mode().IsRegular() {
		return fmt.Errorf("%s is not a regular file", p)
	}
	if runsCode[strings.ToLower(filepath.Ext(real))] || runsCode[strings.ToLower(filepath.Ext(p))] {
		return fmt.Errorf("%s is a program or script; Docker Agent does not open it", filepath.Base(p))
	}
	if !isWindows() && st.Mode().Perm()&0o111 != 0 {
		return fmt.Errorf("%s is marked executable; Docker Agent does not open it", filepath.Base(p))
	}
	return nil
}

// openWithSystem opens p with the system's default program (open_unix.go, open_windows.go).
var openWithSystem = systemOpen

// runOpen implements `docker-agent-desktop-bridge open`: one JSON line {"path": "..."} or {"url": "..."} on stdin,
// or {"path": "...", "root": "<workspace folder>"} for a file or folder of a workspace folder.
// Nothing travels on a command line, and no shell is involved.
func runOpen(stdin io.Reader, out *emitter) int {
	var req struct {
		Path string `json:"path"`
		URL  string `json:"url"`
		Root string `json:"root"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("open: %v", err)
	}
	if (req.Path == "") == (req.URL == "") || req.Root != "" && req.URL != "" {
		return out.fail("open: send either a path or a url")
	}
	if req.URL != "" {
		if err := checkOpenURL(req.URL); err != nil {
			return out.fail("open: %v", err)
		}
		if err := openWithSystem(req.URL); err != nil {
			return out.fail("open: %v", err)
		}
		out.emit(map[string]any{"event": "done"})
		return 0
	}
	home, err := appHome()
	if err != nil {
		return out.fail("open: %v", err)
	}
	if req.Root != "" {
		err = checkWorkspacePath(req.Path, req.Root)
	} else {
		err = checkOpenPath(req.Path, home)
	}
	if err != nil {
		return out.fail("open: %v", err)
	}
	if err := openWithSystem(req.Path); err != nil {
		return out.fail("open: %v", err)
	}
	out.emit(map[string]any{"event": "done"})
	return 0
}
