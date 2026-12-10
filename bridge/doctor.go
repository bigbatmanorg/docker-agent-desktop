package main

import (
	"io"
	"path/filepath"
	"time"
)

// doctorLimit is how long `docker-agent doctor` may take (it asks Docker Model Runner, which can
// hang when Docker is slow to answer).
var doctorLimit = 60 * time.Second

// runDoctor implements `docker-agent-desktop-bridge doctor` (roadmap 0.5 milestone 9): one JSON line on stdin with
// the engine fields (debugrun.go) and an optional "file" (a staged agent file whose requirements
// docker-agent checks too), and an optional "computer" (doctor_cu.go) whose lines are appended. It runs `docker-agent doctor <engine flags> [-- <file>]` with the
// runtime environment, so the keys in DOCKER_AGENT_DESKTOP_HOME/.env count as they do for the runtime, and prints
// {"event":"done","output":"<stdout>","stderr":"<stderr>","code":<exit code>}. A non-zero code means
// docker-agent found issues; it is not an error of the helper. Both outputs are redacted (every
// value of the .env file) and without colour codes. Errors: {"event":"error","message":"…"}.
func runDoctor(stdin io.Reader, out *emitter) int {
	var req struct {
		engineRequest
		File     string             `json:"file"`
		Computer computerUseRequest `json:"computer"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("doctor: %v", err)
	}
	if err := req.validate(); err != nil {
		return out.fail("doctor: %v", err)
	}
	if err := req.Computer.validate(); err != nil {
		return out.fail("doctor: %v", err)
	}
	if req.File != "" && !filepath.IsAbs(req.File) {
		return out.fail("doctor: every path must be absolute")
	}
	args := append([]string{"doctor"}, req.engineFlags()...)
	if req.File != "" {
		args = append(args, "--", req.File)
	}
	res, err := runEngine(&req.engineRequest, args, doctorLimit)
	if err != nil {
		return out.fail("doctor: %v", err)
	}
	if res.TimedOut {
		return out.fail("docker-agent doctor did not finish within %d s", int(doctorLimit/time.Second))
	}
	output := res.Stdout
	if req.Computer.any() {
		output += computerUseReport(req.Computer)
	}
	out.emit(map[string]any{"event": "done", "output": output, "stderr": shorten(res.Stderr, 64*1024), "code": res.Code})
	return 0
}
