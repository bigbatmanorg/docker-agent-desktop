package main

import (
	"encoding/json"
	"io"
	"regexp"
	"strings"
	"time"
)

// plansLimit: listing or reading plans opens the plan store only.
var plansLimit = 30 * time.Second

// planName is docker-agent's rule for a plan name (v1.168.1: "use only lowercase letters,
// digits, '-' and '_', starting with a letter or digit").
var planName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,127}$`)

// runPlans implements `docker-agent-desktop-bridge plans` (1.2 M4), read-only: {"action":"list"}
// or {"action":"get","name":"<plan>"} with the engine fields runs `docker-agent plans list|get
// --json` with the runtime's folders and prints {"event":"done","output":"<the JSON>"}. docker-agent's
// JSON error ({"error":{"code":"not_found",...}} on stderr) becomes {"event":"error","reason":
// "<code>","message":...}; a time-out has reason "timeout". No other plans subcommand runs.
func runPlans(stdin io.Reader, out *emitter) int {
	var req struct {
		engineRequest
		Action string `json:"action"`
		Name   string `json:"name"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("plans: %v", err)
	}
	if err := req.validate(); err != nil {
		return out.fail("plans: %v", err)
	}
	args := []string{"plans", req.Action, "--json", "--config-dir", req.ConfigDir, "--data-dir", req.DataDir, "--cache-dir", req.CacheDir}
	switch req.Action {
	case "list":
		if req.Name != "" {
			return out.fail("plans: list takes no name")
		}
	case "get":
		if !planName.MatchString(req.Name) {
			return out.fail("plans: %q is not a plan name (lowercase letters, digits, '-' and '_', starting with a letter or digit)", req.Name)
		}
		// After "--" docker-agent reads only arguments: the name cannot become a flag.
		args = append(args, "--", req.Name)
	default:
		return out.fail("plans: unknown action %q (only list and get)", req.Action)
	}
	res, err := runEngine(&req.engineRequest, args, plansLimit)
	if err != nil {
		return out.fail("plans: %v", err)
	}
	if res.TimedOut {
		out.emit(map[string]any{"event": "error", "reason": "timeout", "message": "docker-agent plans did not finish within 30 s"})
		return 1
	}
	if res.Code != 0 {
		var e struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(strings.TrimSpace(lastLines(res.Stderr, 1))), &e) == nil && e.Error.Message != "" {
			out.emit(map[string]any{"event": "error", "reason": e.Error.Code, "message": e.Error.Message})
			return 1
		}
		return out.fail("%s", shorten(lastLines(res.Stderr, 20), 4000))
	}
	out.emit(map[string]any{"event": "done", "output": res.Stdout})
	return 0
}
