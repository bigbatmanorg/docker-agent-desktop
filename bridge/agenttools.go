package main

// `docker-agent-desktop-bridge agent-tools` (roadmap 0.8 milestone 16, docs/ARCHITECTURE.md): the MCP server of
// the built-in `builder` agent. docker-agent starts it as `docker-agent-desktop-mcp agent-tools`; it reads its
// configuration from the JSON file named by DOCKER_AGENT_DESKTOP_BUILDER_CONFIG, which the window writes at every
// runtime start. Its tools read agents, skills and chats, and stage changes in <pendingDir>: no
// agent file, skill, rule or key changes until the user clicks Apply in the window.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// builderConfig is the file DOCKER_AGENT_DESKTOP_BUILDER_CONFIG names (written by src/runtime/builder.ts).
type builderConfig struct {
	Home          string                  `json:"home"`
	Folder        string                  `json:"folder"`
	ProjectDir    string                  `json:"projectDir"`
	AgentsDir     string                  `json:"agentsDir"`
	PendingDir    string                  `json:"pendingDir"`
	SessionDB     string                  `json:"sessionDb"`
	UserHome      string                  `json:"userHome"`
	ProjectAgents string                  `json:"projectAgents"`
	Layers        map[string]builderLayer `json:"layers"`
	Engine        engineRequest           `json:"engine"`
}

type builderLayer struct {
	Source string `json:"source"`
	Path   string `json:"path"`
}

// pendingChange is one entry of <pendingDir>/manifest.json. The window computes every target path
// itself from kind, layer and name; File is a name inside <pendingDir>/files.
type pendingChange struct {
	Kind     string `json:"kind"` // agent | skill | instruction
	Name     string `json:"name"`
	Layer    string `json:"layer,omitempty"`    // agent: global | project; skill: folder | user
	Delete   bool   `json:"delete,omitempty"`   // remove instead of write
	File     string `json:"file,omitempty"`     // the new text, in files/
	Summary  string `json:"summary,omitempty"`  // one line from the builder
	StagedAt string `json:"stagedAt,omitempty"` // RFC 3339
}

type pendingSecret struct {
	Name    string `json:"name"`
	Purpose string `json:"purpose"`
}

type pendingManifest struct {
	Changes []pendingChange `json:"changes"`
	Secrets []pendingSecret `json:"secrets"`
}

var (
	agentNameRe  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	skillNameRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	secretNameRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{1,63}$`)
)

type builder struct {
	cfg  builderConfig
	mu   sync.Mutex
	seen map[string]bool // SKILL.md paths reported by list_skills
}

func runAgentTools(stdin io.Reader, stdout io.Writer) int {
	path := os.Getenv("DOCKER_AGENT_DESKTOP_BUILDER_CONFIG")
	b, err := loadBuilder(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "agent-tools: %v\n", err)
		return 1
	}
	s := &mcpServer{name: "docker-agent-desktop-builder", w: stdout, tools: b.tools}
	s.serve(stdin)
	return 0
}

func loadBuilder(path string) (*builder, error) {
	if path == "" || !filepath.IsAbs(path) {
		return nil, errors.New("DOCKER_AGENT_DESKTOP_BUILDER_CONFIG must name the builder's configuration file")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg builderConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("configuration: %v", err)
	}
	for name, p := range map[string]string{"home": cfg.Home, "folder": cfg.Folder, "agentsDir": cfg.AgentsDir, "pendingDir": cfg.PendingDir} {
		if !filepath.IsAbs(p) {
			return nil, fmt.Errorf("configuration: %s must be an absolute path", name)
		}
	}
	if err := cfg.Engine.validate(); err != nil {
		return nil, fmt.Errorf("configuration: %v", err)
	}
	return &builder{cfg: cfg, seen: map[string]bool{}}, nil
}

func decodeArgs(raw json.RawMessage, v any) error {
	if err := json.Unmarshal(raw, v); err != nil {
		return fmt.Errorf("invalid arguments: %v", err)
	}
	return nil
}

func (b *builder) tools() []mcpTool {
	t := []mcpTool{
		{Name: "list_agents", ReadOnly: true, Description: "List every agent the user has, with its layer (built-in, global, project) and description.", Schema: schema(nil), Call: b.listAgents},
		{Name: "read_agent", ReadOnly: true, Description: "Read the YAML file of an agent as it is used now (a staged change is not included).", Schema: schema(map[string][2]string{"name": {"string", "agent name"}}, "name"), Call: b.readAgent},
		{Name: "stage_agent", Description: "Check a complete agent YAML file with docker-agent and stage it. Nothing is written until the user clicks Apply. On an error, fix the file and stage it again.", Schema: schema(map[string][2]string{
			"name": {"string", "agent file name without .yaml"}, "layer": {"string", "global (all folders) or project (this folder only)"},
			"yaml": {"string", "the complete file"}, "summary": {"string", "one line: what changes"},
		}, "name", "layer", "yaml", "summary"), Call: b.stageAgent},
		{Name: "delete_agent", Description: "Stage the removal of a global or project agent file.", Schema: schema(map[string][2]string{"name": {"string", "agent name"}, "summary": {"string", "one line: why"}}, "name"), Call: b.deleteAgent},
		{Name: "list_staged", ReadOnly: true, Description: "List the changes staged so far and the keys the user will be asked for.", Schema: schema(nil), Call: b.listStaged},
		{Name: "unstage", Description: "Drop one staged change.", Schema: schema(map[string][2]string{"kind": {"string", "agent, skill (also a skill folder) or instruction"}, "name": {"string", "its name"}}, "kind", "name"), Call: b.unstage},
		{Name: "list_toolsets", ReadOnly: false, Description: "Start an agent's toolsets (MCP servers included) and list their tools. With staged true, uses the staged file, to see that a new MCP server starts before Apply.", Schema: schema(map[string][2]string{"name": {"string", "agent name"}, "staged": {"boolean", "use the staged version"}}, "name"), Call: b.listToolsets},
		{Name: "list_skills", ReadOnly: true, Description: "List the skills an agent can use, with the path of each SKILL.md.", Schema: schema(map[string][2]string{"agent": {"string", "agent name"}}, "agent"), Call: b.listSkills},
		{Name: "read_skill", ReadOnly: true, Description: "Read a SKILL.md that list_skills reported.", Schema: schema(map[string][2]string{"path": {"string", "the path list_skills gave"}}, "path"), Call: b.readSkill},
		{Name: "stage_skill", Description: "Stage a skill: a SKILL.md starting with --- frontmatter (name, description). location folder: <this folder>/.agents/skills; user: ~/.agents/skills (every folder). An agent uses local skills with `skills: true`.", Schema: schema(map[string][2]string{
			"name": {"string", "lower-case name with dashes"}, "location": {"string", "folder or user"}, "text": {"string", "the complete SKILL.md"}, "summary": {"string", "one line: what changes"},
		}, "name", "location", "text", "summary"), Call: b.stageSkill},
		{Name: "stage_skill_folder", Description: "Stage a whole skill folder the user named: a local folder with a SKILL.md (--- frontmatter with a description) and any reference, script or asset files next to it. The files are copied as they are; nothing in them is run. Refused: links, more than 500 files or 20 MB, names Windows cannot hold, and a skill name that already exists at the location. location folder: <this folder>/.agents/skills; user: ~/.agents/skills (every folder).", Schema: schema(map[string][2]string{
			"path": {"string", "absolute path of the skill folder"}, "name": {"string", "lower-case name with dashes"}, "location": {"string", "folder or user"}, "summary": {"string", "one line: what it adds"},
		}, "path", "name", "location", "summary"), Call: b.stageSkillFolder},
		{Name: "list_chats", ReadOnly: true, Description: "List the chats of this folder (newest first) with their title and id.", Schema: schema(nil), Call: b.listChats},
		{Name: "read_chat", ReadOnly: true, Description: "Read a chat of this folder as text: user and assistant messages and the tools that were called.", Schema: schema(map[string][2]string{"id": {"string", "chat id from list_chats"}}, "id"), Call: b.readChat},
		{Name: "need_secret", Description: "Record that a staged change needs a key or token. The user types it when applying; you never see it. Refer to it in YAML as ${env.NAME} or in a tool's env list.", Schema: schema(map[string][2]string{"name": {"string", "variable name, upper case"}, "purpose": {"string", "what it is for, shown to the user"}}, "name", "purpose"), Call: b.needSecret},
	}
	t = append(t, stageInstructionTool(b))
	return t
}

// ---- agents ----

func (b *builder) listAgents(json.RawMessage) (string, error) {
	names := make([]string, 0, len(b.cfg.Layers))
	for n := range b.cfg.Layers {
		names = append(names, n)
	}
	sort.Strings(names)
	var sb strings.Builder
	for _, n := range names {
		desc := ""
		if text, err := os.ReadFile(filepath.Join(b.cfg.AgentsDir, n+".yaml")); err == nil {
			desc = firstDescription(string(text))
		}
		fmt.Fprintf(&sb, "- %s (%s)%s\n", n, b.cfg.Layers[n].Source, prefixed(": ", desc))
	}
	if sb.Len() == 0 {
		return "No agents.", nil
	}
	sb.WriteString("\nThis folder's own agents are ")
	if b.cfg.ProjectAgents == "allow" {
		sb.WriteString("allowed: layer project can be used.")
	} else {
		sb.WriteString("not allowed: use layer global (the user can allow them on the Agents screen).")
	}
	return sb.String(), nil
}

func prefixed(p, s string) string {
	if s == "" {
		return ""
	}
	return p + s
}

var descriptionRe = regexp.MustCompile(`(?m)^\s+description:\s*(.+)$`)

// firstDescription is the first `description:` value of an agent file (the root agent comes first
// by convention), without quotes.
func firstDescription(yaml string) string {
	m := descriptionRe.FindStringSubmatch(yaml)
	if m == nil {
		return ""
	}
	return strings.Trim(strings.TrimSpace(m[1]), `"'`)
}

func (b *builder) readAgent(raw json.RawMessage) (string, error) {
	var a struct{ Name string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if _, ok := b.cfg.Layers[a.Name]; !ok || !agentNameRe.MatchString(a.Name) {
		return "", fmt.Errorf("no agent %q (see list_agents)", a.Name)
	}
	text, err := os.ReadFile(filepath.Join(b.cfg.AgentsDir, a.Name+".yaml"))
	if err != nil {
		return "", err
	}
	return string(text), nil
}

func (b *builder) filesDir() string { return filepath.Join(b.cfg.PendingDir, "files") }

// checkDir holds staged agent files next to a copy of the `_desktop/` instruction files, so that
// docker-agent can check them and list their toolsets as in a staged agents folder.
func (b *builder) checkDir() (string, error) {
	dir := filepath.Join(b.cfg.PendingDir, "check")
	if err := os.MkdirAll(filepath.Join(dir, "_desktop"), 0o755); err != nil {
		return "", err
	}
	src := filepath.Join(b.cfg.AgentsDir, "_desktop")
	entries, _ := os.ReadDir(src)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		data, err := os.ReadFile(filepath.Join(src, e.Name()))
		if err != nil {
			return "", err
		}
		if err := os.WriteFile(filepath.Join(dir, "_desktop", e.Name()), data, 0o644); err != nil {
			return "", err
		}
	}
	return dir, nil
}

func (b *builder) stageAgent(raw json.RawMessage) (string, error) {
	var a struct{ Name, Layer, YAML, Summary string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if !agentNameRe.MatchString(a.Name) {
		return "", errors.New("name: letters, digits, - and _ only, at most 64 characters")
	}
	if err := b.layerAllowed(a.Layer); err != nil {
		return "", err
	}
	if strings.TrimSpace(a.YAML) == "" {
		return "", errors.New("yaml is empty")
	}
	dir, err := b.checkDir()
	if err != nil {
		return "", err
	}
	file := filepath.Join(dir, a.Name+".yaml")
	if err := os.WriteFile(file, []byte(a.YAML), 0o644); err != nil {
		return "", err
	}
	e := b.cfg.Engine
	if msg := checkAgentFile(e.Runtime, file, e.ConfigDir, e.DataDir, e.CacheDir); msg != "" {
		_ = os.Remove(file)
		return "", fmt.Errorf("docker-agent rejected the file, nothing was staged:\n%s", msg)
	}
	if err := b.stage(pendingChange{Kind: "agent", Name: a.Name, Layer: a.Layer, Summary: a.Summary}, []byte(a.YAML)); err != nil {
		return "", err
	}
	return fmt.Sprintf("Checked and staged %s (%s). The user applies it with the Apply card when your turn ends.", a.Name, a.Layer), nil
}

func (b *builder) layerAllowed(layer string) error {
	switch layer {
	case "global":
		return nil
	case "project":
		if b.cfg.ProjectAgents != "allow" {
			return errors.New("this folder's own agents are not allowed; use layer global, or ask the user to allow them on the Agents screen")
		}
		return nil
	}
	return errors.New("layer must be global or project")
}

func (b *builder) deleteAgent(raw json.RawMessage) (string, error) {
	var a struct{ Name, Summary string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	l, ok := b.cfg.Layers[a.Name]
	if !ok || !agentNameRe.MatchString(a.Name) {
		return "", fmt.Errorf("no agent %q", a.Name)
	}
	if l.Source != "global" && l.Source != "project" {
		return "", errors.New("a built-in agent cannot be deleted")
	}
	if err := b.stage(pendingChange{Kind: "agent", Name: a.Name, Layer: l.Source, Delete: true, Summary: a.Summary}, nil); err != nil {
		return "", err
	}
	return "Staged the removal of " + a.Name + ".", nil
}

func (b *builder) listToolsets(raw json.RawMessage) (string, error) {
	var a struct {
		Name   string
		Staged bool
	}
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if !agentNameRe.MatchString(a.Name) {
		return "", fmt.Errorf("no agent %q", a.Name)
	}
	file := filepath.Join(b.cfg.AgentsDir, a.Name+".yaml")
	if a.Staged {
		file = filepath.Join(b.cfg.PendingDir, "check", a.Name+".yaml")
	}
	if _, err := os.Stat(file); err != nil {
		return "", fmt.Errorf("no %sagent %q", map[bool]string{true: "staged ", false: ""}[a.Staged], a.Name)
	}
	return b.engineList("toolsets", file)
}

func (b *builder) engineList(what, file string) (string, error) {
	req := b.cfg.Engine
	req.Dir = b.cfg.Folder
	args := append(append([]string{"debug", what, "--json"}, req.engineFlags()...), "--", file)
	res, err := runEngine(&req, args, toolsetsLimit)
	if err != nil {
		return "", err
	}
	if res.TimedOut {
		return "", fmt.Errorf("docker-agent debug %s did not finish in time", what)
	}
	if res.Code != 0 {
		return "", errors.New(shorten(lastLines(res.Stderr, 20), 4000))
	}
	return shorten(res.Stdout, 60000), nil
}

// ---- skills ----

func (b *builder) listSkills(raw json.RawMessage) (string, error) {
	var a struct{ Agent string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if _, ok := b.cfg.Layers[a.Agent]; !ok || !agentNameRe.MatchString(a.Agent) {
		return "", fmt.Errorf("no agent %q", a.Agent)
	}
	out, err := b.engineList("skills", filepath.Join(b.cfg.AgentsDir, a.Agent+".yaml"))
	if err != nil {
		return "", err
	}
	var parsed []struct {
		Skills []struct {
			Path string `json:"path"`
		} `json:"skills"`
	}
	if json.Unmarshal([]byte(out), &parsed) == nil {
		b.mu.Lock()
		for _, ag := range parsed {
			for _, s := range ag.Skills {
				if s.Path != "" {
					b.seen[filepath.Clean(s.Path)] = true
				}
			}
		}
		b.mu.Unlock()
	}
	return out, nil
}

func (b *builder) skillPath(location, name string) (string, error) {
	switch location {
	case "folder":
		return filepath.Join(b.cfg.Folder, ".agents", "skills", name, "SKILL.md"), nil
	case "user":
		if !filepath.IsAbs(b.cfg.UserHome) {
			return "", errors.New("the user's home folder is not known")
		}
		return filepath.Join(b.cfg.UserHome, ".agents", "skills", name, "SKILL.md"), nil
	}
	return "", errors.New("location must be folder or user")
}

func (b *builder) readSkill(raw json.RawMessage) (string, error) {
	var a struct{ Path string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	p := filepath.Clean(a.Path)
	b.mu.Lock()
	ok := b.seen[p]
	b.mu.Unlock()
	if !ok || filepath.Base(p) != "SKILL.md" {
		return "", errors.New("only a SKILL.md that list_skills reported can be read")
	}
	text, err := os.ReadFile(p)
	if err != nil {
		return "", err
	}
	return shorten(string(text), 60000), nil
}

func (b *builder) stageSkill(raw json.RawMessage) (string, error) {
	var a struct{ Name, Location, Text, Summary string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if !skillNameRe.MatchString(a.Name) {
		return "", errors.New("name: lower-case letters, digits and -, at most 64 characters")
	}
	if _, err := b.skillPath(a.Location, a.Name); err != nil {
		return "", err
	}
	text := strings.ReplaceAll(a.Text, "\r\n", "\n")
	if !strings.HasPrefix(text, "---\n") || !regexp.MustCompile(`(?m)^description:\s*\S`).MatchString(text) {
		return "", errors.New("SKILL.md must start with --- frontmatter that has a description")
	}
	if err := b.stage(pendingChange{Kind: "skill", Name: a.Name, Layer: a.Location, Summary: a.Summary}, []byte(text)); err != nil {
		return "", err
	}
	return "Staged skill " + a.Name + ". It is found by new chats after Apply; an agent uses it with `skills: true`.", nil
}

// ---- chats ----

func (b *builder) openSessions() (*sql.DB, error) {
	if b.cfg.SessionDB == "" {
		return nil, errors.New("this folder has no chats yet")
	}
	if _, err := os.Stat(b.cfg.SessionDB); err != nil {
		return nil, errors.New("this folder has no chats yet")
	}
	return sql.Open("sqlite", "file:"+filepath.ToSlash(b.cfg.SessionDB)+"?mode=ro&_pragma=busy_timeout(5000)")
}

func (b *builder) listChats(json.RawMessage) (string, error) {
	db, err := b.openSessions()
	if err != nil {
		return "", err
	}
	defer db.Close()
	rows, err := db.Query(`SELECT id, COALESCE(title,''), COALESCE(created_at,'') FROM sessions WHERE parent_id IS NULL OR parent_id = '' ORDER BY created_at DESC LIMIT 50`)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var sb strings.Builder
	for rows.Next() {
		var id, title, created string
		if err := rows.Scan(&id, &title, &created); err != nil {
			return "", err
		}
		if title == "" {
			title = "(untitled)"
		}
		fmt.Fprintf(&sb, "- %s  %s  (%s)\n", id, title, created)
	}
	if sb.Len() == 0 {
		return "No chats in this folder.", nil
	}
	return sb.String(), rows.Err()
}

func (b *builder) readChat(raw json.RawMessage) (string, error) {
	var a struct{ ID string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if a.ID == "" || len(a.ID) > 100 {
		return "", errors.New("an id from list_chats is needed")
	}
	db, err := b.openSessions()
	if err != nil {
		return "", err
	}
	defer db.Close()
	var title string
	if err := db.QueryRow(`SELECT COALESCE(title,'') FROM sessions WHERE id = ?`, a.ID).Scan(&title); err != nil {
		return "", fmt.Errorf("no chat %q in this folder", a.ID)
	}
	rows, err := db.Query(`SELECT COALESCE(agent_name,''), COALESCE(message_json,'') FROM session_items WHERE session_id = ? AND item_type = 'message' ORDER BY position`, a.ID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var sb strings.Builder
	fmt.Fprintf(&sb, "Chat %q\n", title)
	for rows.Next() {
		var agent, mj string
		if err := rows.Scan(&agent, &mj); err != nil {
			return "", err
		}
		sb.WriteString(chatLine(agent, mj))
		if sb.Len() > 80000 {
			sb.WriteString("\n[the rest of the chat is left out]\n")
			break
		}
	}
	return sb.String(), rows.Err()
}

// chatLine renders one stored message as plain text.
func chatLine(agent, messageJSON string) string {
	var m struct {
		Role      string `json:"role"`
		Content   string `json:"content"`
		ToolCalls []struct {
			Function struct {
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"function"`
		} `json:"tool_calls"`
	}
	if json.Unmarshal([]byte(messageJSON), &m) != nil {
		return ""
	}
	var sb strings.Builder
	switch m.Role {
	case "user":
		fmt.Fprintf(&sb, "\n[user]\n%s\n", m.Content)
	case "assistant":
		who := "assistant"
		if agent != "" {
			who = agent
		}
		if strings.TrimSpace(m.Content) != "" {
			fmt.Fprintf(&sb, "\n[%s]\n%s\n", who, m.Content)
		}
		for _, c := range m.ToolCalls {
			fmt.Fprintf(&sb, "[%s called %s %s]\n", who, c.Function.Name, shorten(c.Function.Arguments, 500))
		}
	case "tool":
		fmt.Fprintf(&sb, "[tool result] %s\n", shorten(m.Content, 1000))
	}
	return sb.String()
}

// ---- staging ----

func (b *builder) manifestPath() string { return filepath.Join(b.cfg.PendingDir, "manifest.json") }

func (b *builder) readManifest() (pendingManifest, error) {
	var m pendingManifest
	raw, err := os.ReadFile(b.manifestPath())
	if errors.Is(err, os.ErrNotExist) {
		return m, nil
	}
	if err != nil {
		return m, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return pendingManifest{}, nil // a damaged manifest starts over
	}
	return m, nil
}

func (b *builder) writeManifest(m pendingManifest) error {
	if err := os.MkdirAll(b.cfg.PendingDir, 0o755); err != nil {
		return err
	}
	raw, _ := json.MarshalIndent(m, "", "  ")
	tmp := b.manifestPath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, b.manifestPath())
}

// itemKind is the item a change writes: a skill's SKILL.md and a whole skill folder are one item.
func itemKind(k string) string {
	if k == "skill-folder" {
		return "skill"
	}
	return k
}

func sameChange(a, c pendingChange) bool {
	return itemKind(a.Kind) == itemKind(c.Kind) && a.Name == c.Name
}

// stage records a change (replacing an earlier one of the same item) with its text in files/.
func (b *builder) stage(c pendingChange, text []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if text != nil {
		if err := os.MkdirAll(b.filesDir(), 0o755); err != nil {
			return err
		}
		c.File = c.Kind + "-" + c.Name + ".txt"
		if err := os.WriteFile(filepath.Join(b.filesDir(), c.File), text, 0o644); err != nil {
			return err
		}
	}
	return b.recordLocked(c)
}

// recordLocked writes c into the manifest in place of an earlier change of the same item, and
// removes that change's staged file or folder when c does not reuse it. b.mu must be held.
func (b *builder) recordLocked(c pendingChange) error {
	m, err := b.readManifest()
	if err != nil {
		return err
	}
	c.StagedAt = time.Now().UTC().Format(time.RFC3339)
	kept := m.Changes[:0]
	for _, old := range m.Changes {
		if !sameChange(old, c) {
			kept = append(kept, old)
		} else if old.File != "" && old.File != c.File {
			_ = os.RemoveAll(filepath.Join(b.filesDir(), old.File))
		}
	}
	m.Changes = append(kept, c)
	return b.writeManifest(m)
}

func (b *builder) listStaged(json.RawMessage) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	m, err := b.readManifest()
	if err != nil {
		return "", err
	}
	if len(m.Changes) == 0 && len(m.Secrets) == 0 {
		return "Nothing is staged.", nil
	}
	var sb strings.Builder
	for _, c := range m.Changes {
		verb := "write"
		if c.Delete {
			verb = "delete"
		}
		fmt.Fprintf(&sb, "- %s %s %s (%s)%s\n", verb, c.Kind, c.Name, c.Layer, prefixed(": ", c.Summary))
	}
	for _, s := range m.Secrets {
		fmt.Fprintf(&sb, "- key %s: %s\n", s.Name, s.Purpose)
	}
	return sb.String(), nil
}

func (b *builder) unstage(raw json.RawMessage) (string, error) {
	var a struct{ Kind, Name string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	m, err := b.readManifest()
	if err != nil {
		return "", err
	}
	kept := m.Changes[:0]
	found := false
	for _, c := range m.Changes {
		if sameChange(c, pendingChange{Kind: a.Kind, Name: a.Name}) {
			found = true
			if c.File != "" {
				_ = os.RemoveAll(filepath.Join(b.filesDir(), c.File))
			}
			continue
		}
		kept = append(kept, c)
	}
	if !found {
		return "", errors.New("no such staged change (see list_staged)")
	}
	m.Changes = kept
	return "Dropped.", b.writeManifest(m)
}

func (b *builder) needSecret(raw json.RawMessage) (string, error) {
	var a struct{ Name, Purpose string }
	if err := decodeArgs(raw, &a); err != nil {
		return "", err
	}
	if !secretNameRe.MatchString(a.Name) {
		return "", errors.New("name: upper-case letters, digits and _, starting with a letter")
	}
	if b.cfg.Engine.EnvFile != "" {
		if _, err := readEnvValue(b.cfg.Engine.EnvFile, a.Name); err == nil {
			return a.Name + " is already saved; it is used as it is.", nil
		}
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	m, err := b.readManifest()
	if err != nil {
		return "", err
	}
	kept := m.Secrets[:0]
	for _, s := range m.Secrets {
		if s.Name != a.Name {
			kept = append(kept, s)
		}
	}
	m.Secrets = append(kept, pendingSecret{Name: a.Name, Purpose: shorten(a.Purpose, 200)})
	if err := b.writeManifest(m); err != nil {
		return "", err
	}
	return "The user will be asked for " + a.Name + " when applying.", nil
}
