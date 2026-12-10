package main

import (
	"errors"
	"io"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// titleLimit is how long `docker-agent debug title` may take (a model call).
var titleLimit = 60 * time.Second

// maxTitleInput bounds the text given to the title model (it travels as one argv element; Windows
// command lines are limited to 32 767 characters).
const maxTitleInput = 4000

// runTitle implements `docker-agent-desktop-bridge title` (roadmap 0.5 milestone 7): one JSON line on stdin with the
// engine fields (debugrun.go), "file" (the staged agent file of the chat), "model" (the chat's
// model or "") and "text" (the chat's latest user messages). It runs
// `docker-agent debug title [--model <ref>] <engine flags> -- <file> <text>` and prints
// {"event":"done","output":"<title>"} or {"event":"error","message":"…"}. No shell runs: the text is one
// argv element after "--", so it cannot be read as a flag.
func runTitle(stdin io.Reader, out *emitter) int {
	var req struct {
		engineRequest
		File  string `json:"file"`
		Model string `json:"model"`
		Text  string `json:"text"`
	}
	if err := readConfigLine(stdin, &req); err != nil {
		return out.fail("title: %v", err)
	}
	if err := req.validate(); err != nil {
		return out.fail("title: %v", err)
	}
	if !filepath.IsAbs(req.File) {
		return out.fail("title: every path must be absolute")
	}
	text := strings.TrimSpace(strings.ToValidUTF8(req.Text, ""))
	if text == "" {
		return out.fail("title: the chat has no message to make a title from")
	}
	if len(text) > maxTitleInput {
		cut := maxTitleInput
		for cut > 0 && !utf8.RuneStart(text[cut]) {
			cut--
		}
		text = text[:cut]
	}
	args := []string{"debug", "title"}
	if req.Model != "" {
		if strings.HasPrefix(req.Model, "-") || strings.ContainsAny(req.Model, " \r\n\t") {
			return out.fail("title: invalid model")
		}
		args = append(args, "--model", req.Model)
	}
	args = append(args, req.engineFlags()...)
	args = append(args, "--", req.File, text)
	res, err := runEngine(&req.engineRequest, args, titleLimit)
	if err != nil {
		return out.fail("title: %v", err)
	}
	if res.TimedOut {
		return out.fail("docker-agent did not make a title within %d s", int(titleLimit/time.Second))
	}
	if res.Code != 0 {
		msg := shorten(res.Stderr, 4000)
		if msg == "" {
			msg = "docker-agent exited with an error"
		}
		return out.fail("%s", msg)
	}
	title := ""
	for _, line := range strings.Split(res.Stdout, "\n") {
		if l := strings.TrimSpace(line); l != "" {
			title = l
		}
	}
	if title == "" {
		return out.fail("%s", errors.New("docker-agent returned no title").Error())
	}
	if utf8.RuneCountInString(title) > 200 {
		title = string([]rune(title)[:200])
	}
	out.emit(map[string]any{"event": "done", "output": title})
	return 0
}
