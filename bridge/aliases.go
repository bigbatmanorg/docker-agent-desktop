package main

// `docker-agent-desktop-bridge aliases`: the aliases registered in the user's own docker-agent CLI configuration,
// read with `docker-agent alias list --json` (the machine-readable output, checked against
// v1.168.1: an array of {"name","path"} where path is an absolute file or a registry reference).
// Read-only: the user's CLI configuration is never written by Docker Agent.

import (
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"
)

var aliasesLimit = 20 * time.Second

type nativeAlias struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Local is true when Path is an absolute file path (Docker Agent can load it in place); false for a
	// registry reference, which only the CLI can run.
	Local bool `json:"local"`
}

// parseAliasList reads the JSON array printed by `alias list --json`. Extra fields (alias options
// such as model or yolo) are ignored: Docker Agent never adopts automatic approval from an alias.
func parseAliasList(out string) ([]nativeAlias, error) {
	var raw []struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &raw); err != nil {
		return nil, fmt.Errorf("docker-agent alias list --json printed something that is not a list: %v", err)
	}
	list := make([]nativeAlias, 0, len(raw))
	for _, a := range raw {
		if a.Name == "" || a.Path == "" {
			continue
		}
		list = append(list, nativeAlias{Name: a.Name, Path: a.Path, Local: filepath.IsAbs(a.Path)})
	}
	return list, nil
}

func runAliases(stdin io.Reader, out *emitter) int {
	var req struct {
		Runtime string `json:"runtime"`
		// ConfigDir overrides the CLI's own configuration folder (~/.config/cagent); empty: the default.
		ConfigDir string `json:"configDir"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("aliases: %v", err)
	}
	if !filepath.IsAbs(req.Runtime) || (req.ConfigDir != "" && !filepath.IsAbs(req.ConfigDir)) {
		return out.fail("aliases: every path must be absolute")
	}
	args := []string{"alias", "list", "--json"}
	if req.ConfigDir != "" {
		args = append(args, "--config-dir", req.ConfigDir)
	}
	res, err := runEngine(&engineRequest{Runtime: req.Runtime}, args, aliasesLimit)
	if err != nil {
		return out.fail("aliases: %v", err)
	}
	if res.TimedOut {
		return out.fail("docker-agent alias list did not finish within %d s", int(aliasesLimit/time.Second))
	}
	if res.Code != 0 {
		return out.fail("%s", shorten(lastLines(res.Stderr, 20), 4000))
	}
	list, err := parseAliasList(res.Stdout)
	if err != nil {
		return out.fail("aliases: %v", err)
	}
	out.emit(map[string]any{"event": "done", "aliases": list})
	return 0
}
