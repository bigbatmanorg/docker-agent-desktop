package main

// Instruction files (roadmap 0.8 milestone 24, docs/ARCHITECTURE.md).
//
// `docker-agent-desktop-mcp instructions` is a turn_start command hook of the built-in agents. The window resolves
// the stack of instruction files for a folder at every runtime start (src/runtime/instructions.ts)
// and writes it to the file DOCKER_AGENT_DESKTOP_INSTRUCTIONS names:
//
//	{"files":[{"id":"claude","layer":"Everywhere","path":"/home/u/.claude/CLAUDE.md"}, …],
//	 "record":"<projects/<key>/instructions-loaded.json>"}
//
// Each turn the hook reads the listed files again and answers with one instruction_context entry
// per file, the shape docker-agent's own add_prompt_files builtin uses, so docker-agent tells the
// model when a file changed or was removed. A file whose text (whitespace ignored) equals one
// already loaded is skipped, and so is a missing, unreadable or too large file. What was loaded is
// written to "record" for Settings → Instructions. Errors never fail the turn: the hook exits 0.
//
// stage_instruction (in `docker-agent-desktop-mcp agent-tools` and, alone, in `docker-agent-desktop-mcp instruction-tools`) stages a
// standing rule for one layer in the builder's pending folder; only the Apply card writes it.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	instrMaxFile  = 128 << 10
	instrMaxRule  = 4000
	instrGroup    = "desktop/instructions"
	instrKeyStart = "desktop/instructions/"
)

type instrFile struct {
	ID    string `json:"id"`
	Layer string `json:"layer"`
	Path  string `json:"path"`
}

type instrList struct {
	Files  []instrFile `json:"files"`
	Record string      `json:"record"`
}

type instrContext struct {
	Key            string `json:"key"`
	Path           string `json:"path,omitempty"`
	Group          string `json:"group"`
	Label          string `json:"label,omitempty"`
	Content        string `json:"content,omitempty"`
	ChangedContent string `json:"changed_content,omitempty"`
	RemovedContent string `json:"removed_content,omitempty"`
	CompleteGroup  bool   `json:"complete_group,omitempty"`
	SetMarker      bool   `json:"set_marker,omitempty"`
}

type instrRecordEntry struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	Reason string `json:"reason,omitempty"`
}

type instrRecord struct {
	At      string             `json:"at"`
	Loaded  []instrRecordEntry `json:"loaded"`
	Skipped []instrRecordEntry `json:"skipped"`
}

// readInstrList reads the file DOCKER_AGENT_DESKTOP_INSTRUCTIONS names; only absolute paths are kept.
func readInstrList(path string) (instrList, error) {
	var l instrList
	if path == "" || !filepath.IsAbs(path) {
		return l, errors.New("DOCKER_AGENT_DESKTOP_INSTRUCTIONS must name the folder's instruction list")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return l, err
	}
	if err := json.Unmarshal(raw, &l); err != nil {
		return instrList{}, fmt.Errorf("instruction list: %v", err)
	}
	kept := l.Files[:0]
	for _, f := range l.Files {
		if f.Path != "" && filepath.IsAbs(f.Path) {
			kept = append(kept, f)
		}
	}
	l.Files = kept
	if l.Record != "" && !filepath.IsAbs(l.Record) {
		l.Record = ""
	}
	return l, nil
}

// normText is the text compared for duplicates: CRLF as LF, runs of white space as one space.
func normText(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "\r\n", "\n")), " ")
}

// loadInstructions reads every listed file and returns the context entries and the record.
func loadInstructions(l instrList) ([]instrContext, instrRecord) {
	rec := instrRecord{At: time.Now().UTC().Format(time.RFC3339), Loaded: []instrRecordEntry{}, Skipped: []instrRecordEntry{}}
	var out []instrContext
	seen := map[string]string{}
	for _, f := range l.Files {
		skip := func(reason string) {
			rec.Skipped = append(rec.Skipped, instrRecordEntry{ID: f.ID, Path: f.Path, Reason: reason})
		}
		info, err := os.Stat(f.Path)
		switch {
		case errors.Is(err, os.ErrNotExist):
			skip("missing")
			continue
		case err != nil:
			skip("cannot be read")
			continue
		case info.IsDir():
			skip("is a folder")
			continue
		case info.Size() > instrMaxFile:
			skip(fmt.Sprintf("larger than %d KiB", instrMaxFile>>10))
			continue
		}
		raw, err := os.ReadFile(f.Path)
		if err != nil {
			skip("cannot be read")
			continue
		}
		text := string(raw)
		n := normText(text)
		if n == "" {
			skip("empty")
			continue
		}
		if first, dup := seen[n]; dup {
			skip("same text as " + first)
			continue
		}
		seen[n] = f.Path
		sum := sha256.Sum256([]byte(f.Path))
		label := "instructions from " + f.Path
		if f.Layer != "" {
			label += " (" + f.Layer + ")"
		}
		rendered := "Instructions from: " + f.Path
		if f.Layer != "" {
			rendered += " (" + f.Layer + ")"
		}
		rendered += "\n" + text
		out = append(out, instrContext{
			Key:            instrKeyStart + hex.EncodeToString(sum[:]),
			Path:           f.Path,
			Group:          instrGroup,
			Label:          label,
			Content:        rendered,
			ChangedContent: "The instructions from " + f.Path + " have changed and replace the previous instructions from that file.\n\n" + rendered,
			RemovedContent: "The previously loaded instructions from " + f.Path + " no longer apply.",
		})
		rec.Loaded = append(rec.Loaded, instrRecordEntry{ID: f.ID, Path: f.Path})
	}
	if len(out) == 0 {
		return []instrContext{{Key: instrKeyStart + "none", Group: instrGroup, CompleteGroup: true, SetMarker: true}}, rec
	}
	out[0].CompleteGroup = true
	return out, rec
}

func writeJSONAtomic(path string, v any) error {
	raw, _ := json.MarshalIndent(v, "", "  ")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// runInstructionsHook is `docker-agent-desktop-mcp instructions`: the hook input on stdin is read and not used.
func runInstructionsHook(stdin io.Reader, stdout io.Writer) int {
	_, _ = io.Copy(io.Discard, io.LimitReader(stdin, 64<<20))
	l, err := readInstrList(os.Getenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "instructions: %v\n", err)
		l = instrList{}
	}
	ctx, rec := loadInstructions(l)
	if l.Record != "" {
		if err := writeJSONAtomic(l.Record, rec); err != nil {
			fmt.Fprintf(os.Stderr, "instructions: record: %v\n", err)
		}
	}
	out := map[string]any{"hook_specific_output": map[string]any{"hook_event_name": "turn_start", "instruction_context": ctx}}
	_ = json.NewEncoder(stdout).Encode(out)
	return 0
}

// Layers an agent can stage a rule for, narrowest last; the window maps each to its file.
var instrLayers = map[string]string{
	"everywhere":      "Everywhere (shared with your other coding agents)",
	"desktop":         "Docker Agent everywhere",
	"project":         "This project (shared with the other agents in this repository)",
	"desktop-project": "Docker Agent in this project",
}

// ruleLines are the rule's lines that count for "already there": non-empty after normText.
func ruleLines(s string) []string {
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
		n := normText(strings.TrimLeft(strings.TrimSpace(line), "-*• "))
		if n != "" {
			out = append(out, n)
		}
	}
	return out
}

// alreadyIn returns the loaded file that already holds every line of the rule, or "".
func alreadyIn(l instrList, rule string) string {
	want := ruleLines(rule)
	if len(want) == 0 {
		return ""
	}
	for _, f := range l.Files {
		raw, err := os.ReadFile(f.Path)
		if err != nil || len(raw) > instrMaxFile {
			continue
		}
		have := map[string]bool{}
		for _, line := range ruleLines(string(raw)) {
			have[line] = true
		}
		all := true
		for _, w := range want {
			if !have[w] {
				all = false
				break
			}
		}
		if all {
			return f.Path
		}
	}
	return ""
}

func (b *builder) stageInstruction(raw json.RawMessage) (string, error) {
	var a struct {
		Layer  string `json:"layer"`
		Text   string `json:"text"`
		Reason string `json:"reason"`
	}
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	label, ok := instrLayers[a.Layer]
	if !ok {
		return "", fmt.Errorf("layer must be desktop-project, project, desktop or everywhere, not %q", a.Layer)
	}
	text := strings.TrimSpace(strings.ReplaceAll(a.Text, "\r\n", "\n"))
	switch {
	case text == "":
		return "", errors.New("text must not be empty")
	case strings.ContainsRune(text, 0):
		return "", errors.New("text contains a NUL character")
	case len(text) > instrMaxRule:
		return "", fmt.Errorf("text is longer than %d characters; keep a rule short", instrMaxRule)
	}
	if l, err := readInstrList(os.Getenv("DOCKER_AGENT_DESKTOP_INSTRUCTIONS")); err == nil {
		if p := alreadyIn(l, text); p != "" {
			return "Already in " + p + ", which is loaded on every turn. Nothing was staged; tell the user the rule is already there.", nil
		}
	}
	sum := sha256.Sum256([]byte(text))
	name := "rule-" + hex.EncodeToString(sum[:4])
	if err := b.stage(pendingChange{Kind: "instruction", Name: name, Layer: a.Layer, Summary: shorten(a.Reason, 200)}, []byte(text+"\n")); err != nil {
		return "", err
	}
	return "Staged for " + label + ". When this turn ends the user sees an Apply card with the file and the diff, and may choose another place. Nothing is written before Apply.", nil
}

func stageInstructionTool(b *builder) mcpTool {
	return mcpTool{
		Name: "stage_instruction",
		Description: "Stage a standing rule the user wants you (and other agents) to follow from now on, for one instruction file. " +
			"layer: desktop-project (Docker Agent in this folder), project (this repository's shared AGENTS.md), desktop (Docker Agent in every folder) or everywhere (the user's rules for all their coding agents). " +
			"Choose the narrowest layer that fits. Nothing is written until the user clicks Apply. Facts about the user or a project go to memory instead.",
		Schema: schema(map[string][2]string{
			"layer":  {"string", "desktop-project, project, desktop or everywhere"},
			"text":   {"string", "the rule as one or a few Markdown lines"},
			"reason": {"string", "one line: why, shown to the user"},
		}, "layer", "text", "reason"),
		Call: b.stageInstruction,
	}
}

// runInstructionTools is `docker-agent-desktop-mcp instruction-tools`: stage_instruction alone, for the agents that
// are not the builder. It uses the builder's configuration (DOCKER_AGENT_DESKTOP_BUILDER_CONFIG) for its pending folder.
func runInstructionTools(stdin io.Reader, stdout io.Writer) int {
	b, err := loadBuilder(os.Getenv("DOCKER_AGENT_DESKTOP_BUILDER_CONFIG"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "instruction-tools: %v\n", err)
		return 1
	}
	s := &mcpServer{name: "docker-agent-desktop-instructions", w: stdout, tools: func() []mcpTool { return []mcpTool{stageInstructionTool(b)} }}
	s.serve(stdin)
	return 0
}
