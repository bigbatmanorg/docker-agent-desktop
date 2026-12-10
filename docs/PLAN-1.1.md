# Docker Agent Desktop 1.1 — plan

Status: approved by the user on 2026-12-10 ("implement all milestones", then commit, push and release). Progress and evidence: `docs/LOCAL-VERIFICATION.md`, section "1.1".

## Goal

1. A simpler window: the left panel holds only "New chat", search and the chat list; a new chat is
   set up in the main panel; Agents, Settings, Runs and About are pages that replace the main
   panel instead of dialogs.
2. A better built-in coding team (`team`) that can run each role on its own model.
3. The Builder can import a whole skill folder, not only a single `SKILL.md`.

## Decisions (2026-12-10)

- The agent-team handoff (`~/Downloads/agent-team-handoff/`) is used as input, not merged. Its
  YAML files are machine dumps without the decision comments, and its prompts carry the user's
  personal agent rules, so the useful parts are rewritten into the existing files.
- The built-in team keeps its name `team`, so saved chats, defaults and user copies keep working.
  No `coding-local`, `coding-cloud`, `coding-hybrid` teams.
- The team gets no `qa` or `explorer` role (more roles mean slower runs on one local GPU).
- Per-role models apply to the built-in team only. A user's own agent files set `model:` per agent
  themselves (the Builder can do it); the app does not rewrite them.
- `model: ${env.X}` does not work in the pinned runtime (probe 2026-12-10: "references
  non-existent model"), so a chosen role model has to be written into the staged YAML.
- Multi-select of chats and the bulk delete are removed. The "only favourites" filter is replaced
  by a Starred section.

## Out of scope (dropped from the handoff, 2026-12-10)

Cloud and hybrid team profiles and the egress gate they need; local/cloud model classification;
the in-app marketplace (source adapters for the private catalog, Claude, Codex, MCP Registry,
OCI), its installer, ownership registry and rollback; the 22-skill `coding-toolkit` as built-in
content; automatic LSP language detection; a host-side evidence ledger and no-progress guard
(the runtime's own `max_consecutive_tool_calls` covers repeated calls); the benchmark suite; new
sub-agents for the default `assistant`.

---

## M1 — Left panel and pages

Today (1.0.0): icon row at the top (Agents, Settings dialog, Runs, About dialog), "Add folder…",
search with message-text, favourites and select toggles, then folders with a "+" menu (agent and
model) and a "…" menu each.

New left panel, top to bottom:

1. **New chat** button, full width. Opens the New chat page (M2).
2. **Search chats** field, with the existing message-text toggle and `#tag` search. No favourites
   or select toggles.
3. **Starred**: every starred chat from every folder, each row showing its folder name. Hidden
   when nothing is starred; collapsible. The same chats stay listed in their folders too.
4. **Folders** with their chats, as today. The folder header keeps the collapse toggle, the runtime
   dot and the "…" menu; the "+" button goes, and the "…" menu gains "New chat here" (opens the
   New chat page with that folder chosen).
5. **Bottom row**: small icon buttons for Agents, Settings, Runs (with its count badge) and About.
   The active page's button is highlighted. The update notice stays above this row.

Main panel views: `new-chat`, `chat`, `agents`, `settings`, `runs`, `about`. Settings and About
become pages with a heading, using the same components as the dialogs today. Clicking a chat shows
it; clicking the active page's button again goes back to the last chat (or New chat). The first-run
provider setup (`StartupScreen`) stays as it is. "Logs and doctor" and "Files and changes" stay
dialogs (they belong to one folder).

Tasks:

1. View state: extend `useAgents().view` (or move it to its own small store) with the new views;
   Settings open/close moves from `useStartup().setupOpen` to the view. Keep `onCloseSetup`'s
   reload behaviour on leaving Settings.
2. `SettingsPage` and `AboutPage` built from the current dialog content; remove the two dialogs.
3. Sidebar: New chat button, search, Starred section, folders without "+", bottom icon row.
4. Remove the select mode, `Selection`, the bulk delete and `removeMany` (no other caller), and the
   favourites filter. Their tests in `test/chat-actions.test.tsx` are removed with the feature, not
   to get green; new tests cover the Starred section.
5. Tests: sidebar component tests (Starred lists starred chats of every folder with folder names and
   is hidden when empty; a starred chat also shows in its folder; search filters both; the bottom
   buttons switch pages and show the active one); page switching keeps the open chat.

Done when: component tests above pass; GUI check on Linux (Xvfb, test profile) with screenshots of
the sidebar with and without starred chats, search, and each page; nothing opens as a modal except
confirmations, "Logs and doctor" and "Files and changes".

## M2 — New chat page

The main panel when "New chat" is clicked, and when the app opens with no chat selected (replaces
the "No chat selected" empty state).

- **Folder**: a picker with the workspace folders, then recent folders, then "Choose a folder…".
  Picking a recent folder or choosing one adds it to the workspace (this is where folders are added
  now; the sidebar has no "Add folder"). Preselected: the folder last used for a new chat, else the
  focused folder. Choosing a folder starts its runtime if needed and shows its state.
- **Agent**: the folder's agents, default marked. Preselected: the agent last used for a new chat if
  that folder has it, else the folder's default, else the global default.
- **Model**: as in today's "+" menu ("each agent's own" or a chosen model).
- **Composer**: the first message. The chat is created when it is sent, so empty chats are no
  longer left behind. Attachments as in a chat.

Tasks:

1. Settings: `newChat: { folder, agent }`, written when a chat is created from the page; parse with
   defaults, schema-compatible with 1.0.0 files.
2. Page component reusing `AgentRow`, `ModelList` and the folder data `AddFolder` uses today.
3. Send path: create the session (`createSession`), then send the message on it; on failure keep the
   typed text and show the error on the page.
4. Tests: preselection rules (last folder/agent, fallback when the agent is missing in the folder),
   adding a folder from the page, send creates exactly one chat and opens it, failed create keeps the
   text, runtime still starting shows its state and disables Send.

Done when: tests pass; GUI check with the mock model: open app → New chat → type → send opens the
chat with the right folder, agent and model; the next New chat preselects them; screenshots read.

## M3 — Built-in team upgrade

1. Phase zero: in a scratch folder with the pinned runtime, `debug config` and `debug toolsets` (our
   own MCP servers only) on candidate `team.yaml` to list each role's real tools with `git` and
   `readonly: true`.
2. `resources/agents/team.yaml`: add the `git` toolset to root, coder and reviewer; reviewer becomes
   `readonly: true` (today it has a shell that can change files); `max_consecutive_tool_calls: 3`
   (identical consecutive calls; runtime default 5). Keep comments, hooks, memory, permissions.
3. Rewrite `_desktop/team-lead.md`, `coder.md`, `reviewer.md`, `researcher.md` in the current style,
   adding from the handoff: task size (quick / standard / complex), a fixed brief for each delegate,
   a fixed result format (status, changed files, commands and exit codes, open issues), one writer at
   a time, review of the actual diff, stop after two failed fixes of the same problem. No personal
   rules (GitHub Actions, target platforms).
4. Builder prompt: what the team looks like now; `model:` per agent for custom teams; the `lsp`
   toolset exists in the runtime.
5. Tests: `test/instruction-wiring.test.ts`, `builtin-permissions.test.ts` and the staging tests
   updated for the new fields; integration test with the mock model: a team turn delegates to coder
   and reviewer, reviewer has no write or shell tool.

Done when: static check and toolsets listing recorded; tests pass; one real local-model team run on
a small fixture task (with the user's go for the model) recorded in `docs/LOCAL-VERIFICATION.md`.

## M4 — Per-role models for the built-in team

1. Phase zero: confirm that a sub-agent with `model: <provider>/<model>` using a provider configured
   in the app resolves (`debug config`) and that its requests reach that model (mock model, two
   model names).
2. Settings: `roleModels: { team: { coder?: ref, reviewer?: ref, researcher?: ref } }`. The root keeps
   the existing `agentModels.team` and chat model override.
3. Staging: when `team` comes from the built-in layer, write the chosen refs into the sub-agents'
   `model:` using the `yaml` package's document API (keeps comments; bundled into the app, no Node at
   runtime). A user's own `team.yaml` is staged unchanged. A ref to a removed provider is not
   written: the role stays on `auto` and the Agents page shows why.
4. Agents page: for `team`, a "Models" section with one model picker per role ("default" = `auto`).
   Changes apply after the folder's runtime restarts; the page says so and offers Reload agents.
5. Tests: unit tests for the YAML rewrite (comments kept, only built-in, removed provider), settings
   parse; integration test with the mock model proving each sub-agent's request carries its chosen
   model and the root still follows the chat override.

Done when: tests pass; GUI check of the Models section; a real run with two local models recorded.

## M5 — Builder imports a skill folder

1. Bridge tool `stage_skill_folder({path, name, location, summary})`: `path` is a local folder the
   user names in chat, holding a `SKILL.md` with frontmatter. Copies the tree into the pending area.
   Refuses: symlinks and Windows reparse points, paths escaping the folder, reserved Windows names,
   case collisions, more than 500 files or 20 MB, a skill name that already exists at the target
   (`folder` = `<folder>/.agents/skills`, `user` = `~/.agents/skills`).
2. Apply card lists the files; Apply writes the tree atomically (temporary folder, rename); nothing
   is executed. Existing `stage_skill` stays.
3. Builder prompt and permissions: the tool only stages, so it runs without asking like the other
   staging tools (the user decided this for staging tools on 2026-12-04).
4. Tests: Go tests for every refusal and for a nested tree with references and scripts; integration
   test through Apply; Windows path tests.

Done when: tests pass on Linux and on the Windows lab VM; GUI check of the Apply card with a
real skill folder (for example one from `agent-marketplace`).

## M6 — Release 1.1.0

Full gates once (typecheck, unit, integration, Go on Linux and Windows), independent review of the
diff, GUI checks on Linux and the Windows lab VM, release notes. `npm run release` makes a draft;
publishing needs the user's go for 1.1.0.

## Optional, separate repository (needs its own go)

`agent-marketplace`: an export target in `scripts/marketplace.py` that copies chosen skills into
`~/.agents/skills`, where Docker Agent already finds them. No change to the app.

## Order

M1 and M2 first (the user's current request), then M3, M4, M5, M6. Each milestone ends with its
tests, a GUI check where it has UI, an entry in `docs/LOCAL-VERIFICATION.md`, and a commit.
