package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// computerUseRequest names the pinned browser and desktop programs and their state folders
// (roadmap 0.8 milestone 18). Every field is optional; a set path must be absolute.
type computerUseRequest struct {
	AgentBrowser string `json:"agentBrowser"`
	AgentDesktop string `json:"agentDesktop"`
	BrowserHome  string `json:"browserHome"`
	DesktopHome  string `json:"desktopHome"`
}

func (c computerUseRequest) validate() error {
	for _, p := range []string{c.AgentBrowser, c.AgentDesktop, c.BrowserHome, c.DesktopHome} {
		if p != "" && !filepath.IsAbs(p) {
			return fmt.Errorf("every path must be absolute")
		}
	}
	return nil
}

func (c computerUseRequest) any() bool {
	return c.AgentBrowser != "" || c.AgentDesktop != ""
}

func isFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.Mode().IsRegular()
}

// desktopStatusLimit bounds `agent-desktop status` (it asks the accessibility bus).
var desktopStatusLimit = 20 * time.Second

// computerUseReport is the doctor's "Browser use" and "Computer use" lines: whether the pinned
// programs are there (Docker Agent checks their sha256 when it downloads them), whether Chrome for Testing
// is installed, and agent-desktop's own status (accessibility permission; on Linux the session
// type). Docker Agent installs no system libraries; what is missing is said with the command to run.
func computerUseReport(c computerUseRequest) string {
	var b strings.Builder
	b.WriteString("\nDAD: browser and computer use\n")
	if c.AgentBrowser != "" {
		switch {
		case !isFile(c.AgentBrowser):
			b.WriteString("  Browser use: agent-browser is not downloaded yet (Docker Agent downloads it at the next runtime start)\n")
		case c.BrowserHome != "" && chromeIn(c.BrowserHome) == "":
			b.WriteString("  Browser use: agent-browser ready; Chrome for Testing is not installed yet (Docker Agent installs it in the background)\n")
		default:
			b.WriteString("  Browser use: ready (agent-browser and Chrome for Testing)\n")
		}
	}
	if c.AgentDesktop != "" {
		if !isFile(c.AgentDesktop) {
			b.WriteString("  Computer use: agent-desktop is not downloaded yet (Docker Agent downloads it at the next runtime start)\n")
		} else {
			b.WriteString("  Computer use: " + desktopStatusLine(c) + "\n")
		}
	}
	return b.String()
}

// statusDLLNotFound is Windows' STATUS_DLL_NOT_FOUND: a program exits with it before it runs when
// a DLL it imports is missing. agent-desktop imports VCRUNTIME140.dll, which a Windows without the
// Visual C++ Redistributable lacks (found on the lab machine in the 0.8.0 Windows check).
const statusDLLNotFound = 0xC0000135

// startFailureHint says what to install when an exit code means a missing DLL ("" otherwise);
// exit codes arrive as int, negative or not depending on how the status was converted.
func startFailureHint(code int) string {
	if uint32(code) != statusDLLNotFound {
		return ""
	}
	return "agent-desktop cannot start: a DLL it needs is missing, usually the Microsoft Visual C++ Redistributable (x64); install it from https://aka.ms/vs/17/release/vc_redist.x64.exe, then restart Docker Agent"
}

func desktopStatusLine(c computerUseRequest) string {
	ctx, cancel := context.WithTimeout(context.Background(), desktopStatusLimit)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.AgentDesktop, "status")
	cmd.Env = os.Environ()
	if c.DesktopHome != "" {
		cmd.Env = append(cmd.Env, "AGENT_DESKTOP_HOME="+c.DesktopHome)
	}
	hideWindow(cmd)
	raw, err := cmd.Output()
	session := ""
	if runtime.GOOS == "linux" {
		t := os.Getenv("XDG_SESSION_TYPE")
		if t == "" {
			if os.Getenv("WAYLAND_DISPLAY") != "" {
				t = "wayland"
			} else if os.Getenv("DISPLAY") != "" {
				t = "x11"
			} else {
				t = "none"
			}
		}
		session = "; session " + t
	}
	if ctx.Err() != nil {
		return "agent-desktop status did not answer within " + desktopStatusLimit.String() + session
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if hint := startFailureHint(exitErr.ExitCode()); hint != "" {
			return hint
		}
	}
	var st struct {
		OK   bool `json:"ok"`
		Data struct {
			Permissions struct {
				Accessibility struct {
					State string `json:"state"`
				} `json:"accessibility"`
			} `json:"permissions"`
			Privacy struct {
				OK bool `json:"ok"`
			} `json:"state_root_privacy"`
		} `json:"data"`
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if jerr := json.Unmarshal(raw, &st); jerr != nil || !st.OK {
		msg := st.Error.Message
		if msg == "" && err != nil {
			msg = err.Error()
		}
		if msg == "" {
			msg = "no status"
		}
		line := "agent-desktop status failed: " + shorten(msg, 300) + session
		if runtime.GOOS == "linux" {
			line += " (accessibility needs AT-SPI: install at-spi2-core and turn it on with `gsettings set org.gnome.desktop.interface toolkit-accessibility true`)"
		}
		return line
	}
	acc := st.Data.Permissions.Accessibility.State
	line := "ready; accessibility " + acc + session
	if acc != "granted" && acc != "not_required" {
		if runtime.GOOS == "linux" {
			line += " (turn AT-SPI on: `gsettings set org.gnome.desktop.interface toolkit-accessibility true`, then log in again)"
		} else {
			line += " (see agent-desktop's platform skill)"
		}
	}
	if !st.Data.Privacy.OK {
		line += "; its state folder is readable by others"
	}
	return line
}
