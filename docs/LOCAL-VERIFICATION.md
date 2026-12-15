# Local verification ledger

Status on 2026-12-09: the package in `dist/release` was built, installed and checked in the real application window on Linux x86_64 (test profile, Xvfb) and on Windows Server 2022 x86_64 (lab VM, interactive desktop session). The source is pushed to the private GitHub repository `docker-agent-desktop` (branch `main`). No release was published and no GitHub Actions ran.

Second pass, same day: the background service is wired into the desktop (opt-in), and the desktop can use the Docker Agent CLI configuration read-only (opt-in). Both were checked in the built app on the real KDE Plasma Wayland session with a real model behind the existing LiteLLM gateway; see "Background service and shared CLI configuration".

Third pass, 2026-12-10: clean-up and the final checks on three machines with a real model (see "Final pass"). The updater, the legacy script tools and the old planning documents were removed, and the old abbreviated product name was replaced by "Docker Agent" everywhere.

Status words: **Verified** (ran, result seen), **Not run**, **Partial**, **Not applicable**.

## Two sub-agents waiting for an approval at once (2026-12-15, Linux, not released)

Problem: a lead that sends two `transfer_task` calls in one message, whose sub-agents both call a
tool that asks, makes docker-agent wait on two prompts that one resume answers without naming the
call (DOCKER-AGENT-FACTS, "Several prompts waiting on POST /resume"). The app kept one approval per
inferred session, so the second replaced the first; approving the one shown could run the other,
and the other prompt then never closed.

Fixed in the app:
- `src/client/reducer.ts`: approvals keyed by tool call id, all kept; `waitingKeys()` lists every
  request answered through `/resume` (approvals and the step limit). A call the runtime acts on
  while it had no decision from here, while a decision from here is still untaken, is reported as
  a warning and the call that decision was for waits again.
- `src/client/turn.ts` `approve`: the caller names the requests it showed (`shown`); refused if the
  waiting set differs. One request: every verb as before. Several: only `approve` or `reject`,
  one resume per request, each sent after the runtime acted on the previous one (never two
  answers into the size-1 buffer), stopping if a new request appeared. `answerIterationLimit` is
  refused while approvals wait too. No automatic approval anywhere.
- `src/ui/chat/ApprovalPanel.tsx` `JointApprovalPanel`, used by `ConversationView` when several
  wait: lists every request (agent, tool, arguments, hints, the step limit), offers "Approve all N"
  and "Reject all N…" (one optional reason), no Alt+Y; its buttons stay off for 0.8 s after it
  appears or its list changes. The single panel sends its own tool call id. The Activity panel marks
  a sub-agent as waiting when the approval could be attributed to its session.
- Background service: approvals go to docker-agent through the same API (`ManagedApi` inherits
  `resume`), and the panel is built from the replayed journal, so nothing differs. Replayed calls
  answered by an earlier window carry no decision from this one and raise no warning.

Evidence:
- **Verified** `test/parallel-approvals.test.ts` (unit; a fake engine with the runtime's channel
  rules: FIFO hand-off, buffer of 1, drop when full, `armResume`): both prompts kept; single
  decisions refused and nothing sent; approve all and reject all reach both calls, the second
  answer only after the first was acted on; a third prompt after display refuses the shown set; a
  prompt that arrives while answering stops the batch; a misrouted answer is shown and the meant
  call asked again; approval plus step limit answered together; one waiting request keeps
  always-allow. Panel tests in `test/approval-focus.test.tsx`.
- **Verified** `test/integration/parallel-approvals.test.ts` with the mock model, 3 rounds approve
  all (both files written, both calls `done`, turn finished) and 3 rounds reject all (no file, both
  `rejected` with the reason), no misroute warning, on v1.168.1 (pinned) and v1.171.0 (Docker CLI
  plugin); with `chat`, `team` and `teams` also on v1.171.0: 27 passed.
- **Verified** typecheck clean; unit suite 98 files passed; integration suite on v1.168.1: 33 files,
  124 passed, 1 skipped.
- **Not verified**: the joint panel in a running app window (component tests only); a real model;
  Windows; the background service with two waiting prompts (no test drives it; the code path is
  the same).

What the engine still cannot guarantee: a prompt published in the few milliseconds between the
last check and an answer's arrival can take that answer; one of several calls cannot be approved
on its own, nor "always allow" given for one of several. An upstream issue text is drafted (not
posted) in the session notes.

## 1.2 (2026-12-10, `docs/PLAN-1.2.md`)

### M1 tools in the Agents screen

Each agent page has a Tools section: every toolset the resolved agent file configures (any type),
grouped by team member, and after "Discover tools" the tools `debug toolsets --json` lists, placed
under their toolset only when the owner is certain (MCP name prefix, the one unnamed MCP server,
the one toolset of a category); the rest is "Other tools" (for example `transfer_task`). Tools
open to their description, hints and parameters; search over name, title and description. The
result is kept per staged file and its content hash and shared with the MCP servers section; the
bridge marks a time-out (`reason: "timeout"`).

Probes (pinned v1.168.1, scratch home): `debug toolsets --json` returns `parameters`,
`annotations`, `outputSchema` (fixture `test/fixtures/debug-toolsets-v1.168.1.json`). `GET
/api/agents/:id/:agent_name/tools/count` answers `{"available_tools":5}` for a filtered fixture
(`/api/agents/:id/tools/count` is 404). Decision: the count is not shown — it adds nothing to the
discovered list, and whether the route starts the agent's toolsets was not checked. An MCP server
that cannot start is dropped by `debug toolsets` with exit 0 and no message at all.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Verified, 0 errors |
| Unit tests (`npx vitest run`) | Verified: 921 passed, 118 skipped (integration), 0 failed |
| New tests: `test/tools.test.ts` (parser on the real fixture, missing/unknown fields, non-list output is an error, schema size limit, parameters, grouping incl. ambiguous MCP/duplicate types, search, store: content hash, failure/time-out, one run per file), `test/tools-panel.test.tsx` (no discovery on render, discovery, details, search, failure and time-out, kept result and changed file, not staged); `test/mcp-panel.test.tsx` now also asserts no discovery on render | Verified |
| Go (`go vet`, `go test ./...` in `bridge`), time-out carries `reason` | Verified |
| Integration `test/integration/tools.test.ts` + `mcp.test.ts` (built helper, real engine, mock model) | Verified: 4 of 4 |
| GUI check: built package, private Xvfb display and HOME, mock model, global fixture agents (`.work/drive/flow-1.2.sh m1`), 6 screenshots read | Verified: configured toolsets of root and helper before discovery; discovery → 13 tools under filesystem (filter shown), shell, MCP `fixture` (destructive hint), todo, think, `transfer_task` under Other tools; read_file details with parameters; search "todo"; switching agents keeps the result; the app log shows exactly 2 discoveries, both from clicks |
| GUI findings fixed (each with a test) | An MCP server that did not start showed "0 tools … No tools from this toolset" (now says it may not have started); while searching, a member with no match kept its empty heading |

Not checked in the window: a discovery that fails or times out (component tests only; the pinned
engine does not fail for a broken MCP server). The two fixes above were seen in the M2 build.

### M2 add and remove common toolsets

Each toolset of an agent file of the app's own (global or folder) has **Remove**, and each member
**Add toolset**: a picker built from `toolsets --format json` (new bridge command
`toolset-types`, 30 s limit, cached per engine) with the 13 types that need no settings as one
click, and the others listed with their summary and docs. Both open a review with the diff; Apply
checks the new text with docker-agent, writes only if the file is still what was read, and
restarts the runtime; a cancelled restart or a rejected file puts the previous file back. Remove
takes exactly the selected block-style item (other sections and comments outside the item kept;
a comment indented inside the item, and an inline comment on a `toolsets:` line that becomes
`toolsets: []` or goes away, go with it; the empty list becomes `toolsets: []`); flow style,
anchors, a duplicate type or a file that moved refuse with the reason. Apply also refuses when the
runtime's staged copy differs from the file (edited outside since the runtime started): the cards
and the index of a removal come from what the runtime loaded. Built-in agents point to Edit YAML / Change with builder, native ones to the original
file.

Probe (pinned v1.168.1): each bare `- type: X` of the 13 one-click types validates with tools;
`a2a`, `lsp`, `mcp`, `model_picker`, `open_url`, `openapi`, `rag` fail without settings; `api`,
`script`, `webhook` load with 0 tools (fixture `test/fixtures/toolset-types-v1.168.1.json`).

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Verified, 0 errors |
| Unit tests (`npx vitest run`) | Verified: 942 passed, 118 skipped (integration), 0 failed |
| New tests: `test/toolset-edit.test.ts` (type list parser, add/remove planning, refusals: settings needed, duplicate, anchors, flow style, moved item, last item, comments, CRLF); `test/tools-panel.test.tsx` (picker, diff review, Apply, Remove, failed Apply keeps the dialog, refusal before review, no controls for built-in, native file discovered in place); `test/toolset-apply.test.tsx` (real Agents screen: written and restarted; docker-agent refuses → nothing written; file changed → nothing written; restart cancelled → put back; runtime rejects → put back and restarted; late answer of the old runtime) | Verified |
| Go (`go vet`, `go test ./...`), `toolset-types` arguments, failure, time limit | Verified |
| GUI check: built package, private display, mock model (`.work/drive/flow-1.2.sh m1 m2 native`), 34 checks, screenshots read | Verified: picker from the engine; add `memory` to helper → diff, restart toast, file on disk has it, leading comment kept; remove `shell` from root → only that line in the diff, gone from the file; built-in `assistant` and a native `docker-agent.yaml` show the note and no edit controls |
| GUI findings fixed (each with a test) | After a change the Tools section could go blank: a late answer of the runtime before the restart overwrote the config. On a native agent, Tools, MCP "Show tools", MCP sign-in and Skills looked for a staged copy that does not exist ("not staged for this folder yet"); they now use the original file (the last three since 1.1) |

Not checked in the window: a validation failure or a cancelled restart (component tests only).

### M3 model menu with the CLI configuration, per-agent models in Activity

With the CLI configuration on, every model menu's "Default (…)" names the CLI `default_model`
(read from its `config.yaml` each time a menu opens; `.env` is never read), and resetting a chat to
Default sends that model, not the desktop's. A custom endpoint set up here that the CLI
`config.yaml` does not name is listed disabled with the reason, and a typed model of it is not
offered. Decision: catalog providers stay usable — docker-agent knows them itself and takes their
keys from the CLI `.env` or the environment, which the app does not read. Activity → Agents shows
the model each agent reported (kept per agent from `team_info` and `agent_info`, the newest wins;
"model not reported" otherwise) and every `model_fallback` (agent, failed → fallback model,
attempt, reason).

Fact check (pinned v1.168.1, `test/integration/usage.test.ts` with `DUMP_EVENTS=1`, fixture
`test/fixtures/agent-models-events-v1.168.1.json`): `agent_info.model` is `provider/model`;
`team_info.available_agents[]` gives `provider` and `model` apart; after a fallback a new
`agent_info` reports the fallback model; `model_fallback` carries `agent_name`.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Verified, 0 errors |
| Unit tests (`npx vitest run`) | Verified: 949 passed, 118 skipped (integration), 0 failed |
| New tests: `test/cli-models.test.tsx` (default with and without the CLI configuration, which providers are blocked, menu: Default label, disabled endpoint with reason, catalog provider usable, typed model refused, nothing read when off); `test/usage.test.tsx` (reducer on the recorded events, Agents tab models, "not reported", fallbacks; team_info joins provider and model, agent_info wins) | Verified |
| Integration `test/integration/usage.test.ts` (real engine, mock model): per-agent models and the lead's fallback in the turn state | Verified: 1 of 1 |
| GUI check (`.work/drive/flow-1.2.sh m3`, CLI configuration in the test HOME naming provider `clim`, global agent `fally` on a rate-limited model): screenshots read | Verified: the Settings switch restarts the runtime on the CLI configuration; the menu of `tooly` shows "Default (mock-model-2)" and the desktop's `mock` models greyed with "mock is not in the Docker Agent CLI configuration (its config.yaml names clim)…"; a chat with `fally` answers through the fallback; Activity → Agents shows `root clim/mock-model` and `clim/rate-limited → clim/mock-model (attempt 1 of 3)` with the 429 reason |

Not checked: a catalog provider without its key in the CLI `.env` (fails at the first message, as
before); Windows. Backlog: a chat header says "Default (…)" for an agent whose file sets its own
model (existing wording; "Default" there means no override).

### M4 read-only plans browser

New bridge command `plans` (`bridge/plans.go`): only `list` and `get`, `--json`, the runtime's
config/data/cache folders, 30 s limit, the plan name checked against docker-agent's rule and
passed after `--`; docker-agent's JSON error code comes back as `reason` (`not_found`, or
`timeout`). The Agents screen has **Plans** under Memory when plans exist (or the list failed),
and a `plan` toolset card offers **Open plans**: name, title, status, version and time; a selected
plan shows as chat Markdown. A `plan_changed` event in a chat marks the list stale; the open page
reads it again at most every 3 s, and the open plan again when its version changed. Decision: the
nav item is not shown just because some agent has a `plan` toolset (that needs every agent's
configuration); the toolset card's button covers it.

Fact check (pinned v1.168.1, scratch folders, telemetry off): `plans list|get --json` print
`schema_version` "1"; a missing plan writes `{"error":{"code":"not_found",…}}` to stderr, exit 1;
everything after `--` is an argument; the plan toolset's tools are `write_plan`, `read_plan`,
`update_plan_from_file`, `export_plan_to_file`, `set_plan_status`, `get_plan_status` (fixture
`test/fixtures/plans-v1.168.1.json`).

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Verified, 0 errors |
| Unit tests (`npx vitest run`) | Verified: 957 passed, 119 skipped (integration), 0 failed |
| Go (`go vet`, `go test ./...`): arguments of list and get (name after `--`), refused actions and names (no engine run), error code, time-out, secret redaction | Verified |
| New tests: `test/plans.test.tsx` (parser on the recorded output and bad input, error texts, reducer counts `plan_changed`, nav item, list/select/Markdown, missing plan, list error not shown as empty, stale refresh throttled and the open plan re-read) | Verified |
| Integration `test/integration/plans.test.ts` (real bridge and engine, mock model scenario `[[plan]]`): the agent writes a plan, 2 `plan_changed`, the bridge lists and reads it, `not_found` for a missing one | Verified: 1 of 1 |
| GUI check (`.work/drive/flow-1.2.sh seedplans … m4`, global agent `planner`), 3 screenshots read | Verified: no Plans item before a plan; "Open plans" on the plan toolset opens the empty page; the chat shows `write_plan`, `set_plan_status` and both `plan_changed` notices; then "Plans (1)" lists "GUI release plan · gui-release · in progress · v2" and the content renders (heading, task boxes, link) |

Not checked in the window: the stale refresh while the page is open (a plan cannot change while
the Agents screen is in front; unit test only), a failing list (unit test only), Windows.

### 1.2 review

Independent review (fresh-context agent, read-only) of `git diff 18eaa06..454d8a1` against
`docs/PLAN-1.2.md`: no blockers.

| # | Finding | Severity | Disposition |
| --- | --- | --- | --- |
| 1 | A toolset edit used card indices from the runtime's loaded config but applied them to the file read now; after an outside edit without a restart, Remove could take another unnamed toolset of the same type | important | Fixed: Apply refuses when the staged copy differs from the file ("reload the folder's agents"); test fails on the old code |
| 2 | A restart that found the runtime starting (`busy`) was reported as "docker-agent rejected the file" and restarted again | important | Fixed for toolset edits: put back, one restart call, the message says the runtime was starting; test. YamlDialog has the same older pattern: backlog |
| 3 | The YAML anchor check took Markdown `*bold*` in a block-scalar instruction for an alias and refused the edit | minor | Fixed: block-scalar lines are text; tests |
| 4 | Remove drops a comment indented inside the item and an inline comment on an emptied `toolsets:` line, while this document said "comments kept" | minor | Documented (M2 entry corrected); behaviour by design |
| 5 | An unreadable CLI `config.yaml` was described as "names no providers" | minor | Fixed: the reason names the read error; test |
| 6 | Before the first CLI configuration read finishes, blocked endpoints are briefly clickable | minor | Backlog (the engine refuses the model at the first message, as before 1.2) |
| 7 | Opening the Agents screen runs `docker-agent plans list` | minor | Accepted: a short read-only list that the Plans item needs; the plan's "no subprocess from opening a view" is about starting toolsets |
| 8 | Spec drift: only custom endpoints are blocked (catalog providers stay usable); "Default" names the CLI `default_model`; the Plans item shows only with plans; discovery results are kept per staged file and hash instead of cleared on agent switch | minor | Reported to the owner for sign-off with the release |
| 9 | GUI evidence differs from the literal "Done when" (memory/shell on fixture agents; mock instead of the LiteLLM gateway) | minor | M3 checked live against the gateway (below); M2 kind-equivalent, kept |
| 10 | Toolset types cached per engine path, not per version | backlog | Backlog (memory only, cleared on app start) |

After the fixes, on the rebuilt package: Linux GUI flow `m1 m2` again, 24 of 24 PASS (add `memory`,
remove `shell` through the new staged-copy check, two restarts); screenshot read.

Live check M3 (LiteLLM gateway of the lab, scratch profile, key only in the scratch CLI `.env`,
deleted afterwards; `flow-1.2.sh m3live`): CLI configuration on, the built-in assistant with `model:
auto` → chat header "Default (<CLI default_model>)", the gateway answered, Activity → Agents shows
`root lab/<model>`. Verified, 3 of 3; screenshots read.

### 1.2.0 release checks

Package built from `6656f1d` plus the version change (`npm run build`), 1.2.0 for Linux x86_64 and
Windows x86_64.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit`, unit tests | Verified: 961 passed, 119 skipped (integration), 0 failed |
| Go (`go vet`, `go test ./...`), `npm run check:scope` | Verified |
| Integration suite with the built helper and the pinned engine (`test/integration`, telemetry off) | Failed once: 118 passed, 1 failed. `memory.test.ts` "after a restart…": in one model batch of 5 parallel `add_memory` calls, 1 got docker-agent's `UNIQUE constraint failed` (ids from `time.Now().UnixNano()`, DOCKER-AGENT-FACTS "Memory"); nothing was lost silently (the test's count assertions passed), but its Linux-only expectation that all 5 succeed failed. The file alone afterwards: 5 of 5 runs passed. Test unchanged since 1.0.0; not changed here |
| Windows GUI check of the 1.2.0 zip (Windows Server 2022 lab VM, logged-on desktop, `install.ps1` from the release folder, private data home and `USERPROFILE`, mock model over an SSH reverse tunnel, UI Automation, `.work/win/flow12.ps1`) | Verified, 22 of 22 (third run; the first two stopped on harness mistakes: the New chat page's agent cards are toggles and its field is "First message"; a text match on Activity hit the chat's fallback notice instead of the Agents tab). First start downloads and verifies the engine; M1 discovery; M2 add `memory` / remove `shell` (file on disk, comment kept, staged-copy check passed with Windows paths); M4 plan written in a chat, Plans (1), content; M3 CLI configuration on, the desktop model disabled with the reason, a fallback chat, Activity → Agents "Model fallbacks"; helper and engine end with the window. 6 screenshots read |
| Linux GUI | Per milestone above; `m1 m2` and `m3live` again on the review-fix build |

Not checked: Go tests on Windows; the update from 1.1.0 to 1.2.0 through the app's updater (the
updater and installers are unchanged since 1.1.0, where it was checked); a Windows 10/11 desktop
edition.

## 1.1 (2026-12-10, `docs/PLAN-1.1.md`)

### M1 left panel and pages, M2 New chat page

Left panel: **New chat**, search (message-text toggle, `#tag`), **Starred** (starred chats of every
folder, each with its folder name; hidden when none), the folders (no "+", the "…" menu has "New
chat here"), the update notice, and a bottom row with Agents, Settings, Runs (count badge) and About.
Settings and About are pages now; "Logs and doctor", "Files and changes" and confirmations stay
dialogs. The select mode, bulk delete, `removeMany` and the favourites filter were removed (their
tests went with them; new tests cover Starred). The New chat page replaces the "+" menu and the empty
state: folder (window folders, recent folders, "Choose a folder…"), agent, model, first message;
the chat is created on Send and `settings.newChat` remembers the folder and agent.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Verified, 0 errors |
| Unit tests (`npx vitest run`) | Verified: 886 passed, 110 skipped (integration, no built helper in this run), 0 failed |
| New tests: `test/new-chat.test.tsx` (preselection, `startChat` creates one chat and sends, failed create keeps the text, recent folder added from the page, runtime starting disables Send, failed runtime offers Restart, page buttons and back to the open chat); Starred tests in `test/chat-actions.test.tsx`; New chat page versions of the old "+" tests in `components`, `model-menu`, `agent-models` | Verified |
| GUI check: built package installed into a private HOME on a private Xvfb display, mock model, driven through AT-SPI (`.work/drive`), 14 screenshots read | Verified: New chat page at start; team picked, first message sent, the chat opened with the reply, `settings.json` got `newChat`; New chat again preselected `team`; star → Starred with folder name, chat still in its folder; search with no match and with a match; Agents, Settings, Runs and About pages; About pressed again → back to the open chat; recent folder `proj2` added from the page (runtime started, folder chosen); "New chat here" from a folder's menu chose that folder |
| GUI findings fixed (each with a test that failed before the fix) | The open chat's row stayed highlighted behind a page or the New chat page; the New chat button was not marked when the page showed because no chat was open |

Not checked in the window: "Choose a folder…" (native dialog; unit test only), a failed chat
creation (unit tests only), dark theme.

### M3 built-in team upgrade

`team.yaml`: `git` toolset for the lead, coder and reviewer; the reviewer is `readonly: true` and
lost its shell; `max_consecutive_tool_calls: 3` on all four. The four role prompts were rewritten
(task size, a fixed brief, a fixed report, one writer, review of the diff, stop after two failed
fixes); the Builder prompt describes the team, per-agent `model:`, `readonly`, `git` and `lsp`.
The handoff's personal rules were not copied.

| Check | Result |
| --- | --- |
| Phase zero, pinned engine v1.168.1: `debug config` keeps `readonly`, `git` and `max_consecutive_tool_calls`; `debug toolsets` lists for a `readonly: true` agent only the read-only file tools and `git_status/log/branches/show/blame` (no `shell`, `write_file`, `edit_file`, `create_directory`, `remove_directory`); the field meanings checked in the release's `agent-schema.json`; an `lsp` toolset parses | Verified |
| `test/instruction-wiring.test.ts` (new block pinning the entries and the prompt contracts) | Verified, 18 tests with `builtin-permissions` |
| Integration `test/integration/team.test.ts` (real helper and engine, mock model, the shipped `team.yaml`): the reviewer's model requests list no write or shell tool and its scripted `shell` call wrote nothing; the lead and coder have shell and git; six identical calls stop at 3 | Verified, 3 passed; mutation check (reviewer `readonly: false` with a shell, limit 0) made 2 of 3 fail |
| Real run, local model `qwen4-low` behind the LAN gateway, shipped `team.yaml`, fixture git repo with a failing `node test.js` | Verified: the lead checked `git_status`, delegated to `coder` (edited `calc.js`, ran the test) and to `reviewer` (used only read-only tools: `git_status`, `git_log`, `git_show`, `git_blame`, reads), and reported Status / Changed files / Commands with exit codes / review verdict; `node test.js` printed `ok` afterwards; 65 s |

Seen in the real run: the fixture folder sat inside this repository and inherited its
`"type": "module"`, so the coder also added a local `package.json`; the reviewer flagged it as
untracked. That is the fixture's location, not a product defect.

### M4 per-role models for the built-in team

`settings.roleModels.team` holds a model for `coder`, `reviewer` and `researcher`; staging writes it
into the built-in `team.yaml` (`model: "<ref>"` under the member) and leaves a user's own team file
unchanged; a removed provider's ref is not written. The Agents page of the built-in team has a
"Models" section with one picker per member and offers Reload agents after a change.

Design change: the plan named the `yaml` package's document API. The rewrite only ever touches the
shipped file, whose layout a test pins (`model: auto` right under each member), so a three-line text
replacement keeps every comment without a new runtime dependency. A user's file is never rewritten.

| Check | Result |
| --- | --- |
| Phase zero, pinned engine with the mock model: a member with `model: endpoint/<name>` sends its requests with that model | Verified (integration test below) |
| Unit: `withRoleModels` (only the members' lines change, comments kept, quoted refs), staging (built-in only), `parseRoleModels`, `teamRoleRefs` (removed provider dropped), settings defaults; component tests of the Models section (save, Reload agents offered, Default clears, removed provider explained) | Verified |
| Integration `test/integration/team.test.ts`: coder and reviewer requests carry `model-coder` and `model-reviewer`, the lead the default; with a chat model override the lead moves to it and the members stay on theirs | Verified, 5 of 5 in the file |
| GUI check (built package, private display, mock model): Models section, coder picker, pick `mock-model-2` → settings saved and "Applies when this folder's agents are reloaded" with Reload agents → after reload the Team view shows `coder mock/mock-model-2` and the staged file has it; 4 screenshots read | Verified |
| Real run with three local models behind the LAN gateway, through a logging proxy: lead `qwen4-low`, coder `qwen4-high`, reviewer `qwen4-none`; fixture bug fixed, `node test.js` printed `ok` | Verified (requests by role prompt: lead=qwen4-low, coder=qwen4-high, reviewer=qwen4-none; 70 s) |

### M5 Builder imports a skill folder

New builder tool `stage_skill_folder({path, name, location, summary})` (`bridge/skillfolder.go`): it
copies a local skill folder (SKILL.md with frontmatter, plus references, scripts and assets) into the
pending area. It refuses links and Windows reparse points, other special files, names Windows cannot
hold, two names that differ only in case, more than 500 files or 20 MB, a missing SKILL.md, and a skill
name that already exists at the target. The Apply card lists the files and shows SKILL.md; Apply
copies the tree next to the target and renames it into place; nothing in it runs. The tool is on the
builder's allow list (it only stages, like the other staging tools).

| Check | Result |
| --- | --- |
| Go tests, Linux: nested tree copied byte for byte, restaging and `stage_skill` replace it, `unstage` removes it; every refusal (no SKILL.md, no frontmatter, reserved names, trailing dot, bad character, case collision, 501 files, 21 MB, file link, folder link, linked folder itself, relative path, a file, a missing path, bad name, bad location, existing skill in either location) stages nothing | Verified; `go vet` Linux and Windows clean |
| Go tests on the Windows lab VM (Windows Server 2022, cross-compiled test binary): the six skill-folder tests, including a junction refused as a reparse point and drive paths with spaces and forward slashes | Verified, 6 of 6 |
| The whole bridge test binary on the same VM | Partial: 147 passed, 9 skipped, 8 failed; all 8 need the `go` command on the VM to build the fake engine, which the VM does not have. Not run with a Go toolchain on Windows (that needs a Go download onto the VM) |
| Unit: `targetOf`, `readPending` (files and SKILL.md), Apply in one rename, undo, an existing skill at the target is a problem and is not overwritten, a missing staged tree, a failed copy leaves no half-written skill and undoes the earlier writes; Apply card lists the files | Verified |
| Integration `test/integration/skill-folder.test.ts` (real helper and engine, mock model, the shipped builder allow list): staged without asking, nothing written; Apply wrote the 3 files; the next chat read the skill (`read_skill`) and its reference file; the folder's script did not run; a folder with a link inside staged nothing | Verified, 2 of 2 |
| GUI check (built package, private display, mock model): a real 26-file skill folder (a copy of one from the user's skill collection) staged by the builder; the Apply card showed "Skill folder … this folder", the 26 files and SKILL.md; Apply wrote them, byte-identical to the source (sha256 of all 26), no temporary folder left; 3 screenshots read | Verified |

Found on the way: docker-agent v1.168.1 offers only `read_skill` for a local skill folder, not
`read_skill_file`; the model reads reference files with the file tools (`docs/DOCKER-AGENT-FACTS.md`).

### M6 independent review (fresh-context agent, read the plan and `git diff 8c88080..HEAD`)

No blocker, no important finding. Ten minor findings:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | The skill-folder copy opened each path again after the scan, so a file swapped for a link in between could be copied; SKILL.md was checked in the source, not in the copy | Fixed: the opened file must be the scanned file (`os.SameFile`), SKILL.md is checked in the copy; Go test with a same-size swap |
| 2 | A `.git` folder would be copied (its config can run code when git runs there) | Fixed: `.git`, `.hg`, `.svn` are left out and named in the tool's answer; Go test |
| 3 | Scripts lost their executable bit | Fixed: kept (0755) when the source had one; Go test |
| 4 | The allow-listed tool's errors tell whether a path exists | Deferred (backlog): no content is returned; the user names the path |
| 5 | "New chat here" for the same folder again did nothing after choosing another; a stale request could override the last folder | Fixed: one-shot request cleared when applied; test failed before the fix |
| 6 | The Neutralino copy and move are exercised only by GUI runs | Accepted: covered by the Linux GUI check and the Windows GUI check of this release; unit and integration tests use Node's file functions |
| 7 | A manifest `file` of `.` or `..` was accepted | Fixed: refused; unit test |
| 8 | A comment named a test file that does not exist | Fixed |
| 9 | The M2 GUI evidence did not show a chosen model | Not checked in the window: the chats used "Each agent's own"; choosing a model on the page is covered by component tests only |
| 10 | A personal download path in `docs/PLAN-1.1.md` | Fixed |

### M6 release gates (source of the 1.1.0 commit, after the review fixes)

| Check | Result |
| --- | --- |
| `npm run build` (type check, release bundle, helper, package) | Verified |
| `tsc --noEmit` | Verified |
| `npm test` | Verified: 902 passed, 117 skipped (the integration files without a helper) |
| Integration with the real helper and engine v1.168.1 (`DOCKER_AGENT_DESKTOP_BRIDGE`, `DOCKER_AGENT_DESKTOP_RUNTIME`) | Verified: 30 files, 117 of 117 |
| `cd bridge && go test -count=1 ./...`; `go vet` Linux and Windows; scope check | Verified, all pass |
| Go skill-folder tests on the Windows lab VM (cross-compiled) | Verified: 8 passed, 1 skipped (executable bit, not on Windows) |
| The rest of the bridge Go tests on Windows | Not run with a Go toolchain there (the 8 lifecycle tests build a fake engine with `go`, which the VM does not have) |
| Windows GUI check of the built 1.1.0 package (Windows Server 2022 lab VM, logged-on desktop, installed with `install.ps1` from the release folder, test profile, mock model over an SSH tunnel), UI Automation script: first start and provider setup; New chat page lists the three built-in agents; a team chat started from the page; Starred section; team Models section, coder set to `mock-model-2`, reload note, reload, staged `team.yaml` carries `model: "mock/mock-model-2"`; builder `stage_skill_folder` from a Windows path with spaces, Apply card with the file list, nothing written before Apply, Apply wrote 26 files hash-identical to the source, no temporary folder left; close ends the helper and engine | Verified, 18 of 18 checks; 7 screenshots read |
| Linux GUI checks | Done per milestone (M1–M5 entries above) on earlier builds; not repeated on the final build. The review fixes are covered by unit, Go and integration tests on Linux and by the Windows GUI run |

Found in the Windows GUI check, not changed by 1.1 (window code is unchanged since 1.0):

- Withdrawn (checked the same day): the screenshots seemed to show the window mostly past the right
  and bottom edges at 150 % scaling. A probe in the app showed the display is 3436 × 1938 physical
  pixels (`computer.getDisplays`, 144 dpi) and the 1320 × 850 window sits at (1058, 544), which is
  exactly centred. The screenshot script is not DPI-aware and captured only the top-left
  2291 × 1292 pixels. No app change.
- The first start's Chrome for Testing download (about 680 MB, Browser toolset) keeps running after
  the window closes and finished on its own. Existing 1.0 behaviour.

## Frameless window (2026-12-10)

The system title bar is gone (`borderless` in `neutralino.config.json`). The app draws its own bar
(`src/ui/TitleBar.tsx`: icon, name, Minimize, Maximize/Restore, Close) and resize grips; the
platform details are in `src/platform/window.ts`. Close goes through the app, so a running turn
still asks first. The bar sits outside the app's error screen, so a failed screen can still be
moved and closed. The sidebar no longer repeats the app's name.

Findings from the probes that shaped it (Neutralino 6.11):

- Linux: a borderless window has no resize edges; `setSize` works; `move` and `getPosition` work on
  X11 only, so on Wayland the app offers only the right, bottom and corner edges.
- Windows: no resize edges either. `setSize` with `resizable: true` adds a thick frame that draws a
  white strip above the page, so the app passes `resizable: false`. The native maximize of a window
  without a caption covers the taskbar, so Maximize fills the screen's work area instead; dragging
  that window restores it under the pointer. Window calls there use device pixels.
- The library's `setSize` reads `window.getSize` first and never settles when that call is not
  allowed; the allow list has it, and a test pins every window call against the allow list.
- After a window-manager drag the page never sees the release, so the next press is lost and only
  its release arrives. The bar counts that release toward a double click, and it follows the
  pointer on the window instead of capturing it (with capture, the next click went to the bar).

| Check | Result |
| --- | --- |
| `test/titlebar.test.tsx` (buttons, close through the app, controls kept on the error screen, drag start, double and triple click, a lone release only after a drag, edges per platform, release before the position is known, minimum size, Windows maximize/restore/drag-restore, a failed or outside-changed Windows maximize, allow list) | Verified: 25 passed |
| `npm run typecheck`; `npm test`; `npm run check:scope` | Verified: 870 passed, 110 skipped (integration files without a helper) |
| Integration with the built helper and engine v1.168.1 | Verified: 110 of 110 passed |
| Linux, installed build, KWin X11 on a private Xvfb display | Verified: drag (also a quick flick off the bar), all eight edges (left and top keep the opposite edge fixed), the 400 × 300 minimum, double click maximizes and restores (also right after a drag), a triple click toggles once, Maximize/Restore/Minimize buttons, a button click right after a drag, Close exits cleanly, light and dark chat screen, no grips while maximized |
| Windows Server 2022, installed-build zip, desktop session at 150 % scaling, real mouse input | Verified: drag, Maximize fills the work area with the taskbar visible, a button click right after a drag, dragging the maximized window restores it under the pointer, double click maximizes and restores, all edges, the minimum width, Minimize and restore, Close exits with code 0, no white strip |
| Linux Wayland (virtual KWin session) | Partial: maximize, unmaximize and `setSize` work through the API; `move` does not (expected). Dragging and the grips were not tried with a real pointer on Wayland |

Independent review (fresh-context agent, read-only) found no blockers. Fixed: the title bar was
inside the error boundary (a failed screen left a window that could not be moved or closed); a
quick press on the left or top edge could leave a resize armed that fired on hover; the Windows
maximize state could go stale (now set only after the window is placed, and dropped when the
window no longer fills the work area); the maximized state was read three times per resize event
and an error from one reader was dropped; a release on the bar from a press elsewhere counted as
half a double click; resizes were not serialized; the grips were 4 px and covered the corner of
Close (now 3 px, corners 6 px). Rejected: "no focus style on the window buttons" (the app-wide
`:focus-visible` outline in `src/ui/styles.css` applies). Deferred: Wayland detection treats an
unreadable environment as X11 (the left and top grips would then do nothing there); page zoom is
not used by the app, so `devicePixelRatio` scaling under zoom was not checked.

KDE Plasma on Wayland (found on the user's desktop after 1.0.0 was installed): KWin drew its own
title bar above the app's. A protocol log (`WAYLAND_DEBUG=client`) shows GTK asking KWin for a
server-drawn frame when the window is created (`org_kde_kwin_server_decoration.request_mode(2)`);
Neutralino turns decorations off only after the window is shown, which GTK cannot pass on to KWin.
`GTK_CSD=1` and hiding and showing the window again did not help (probe screenshots). XWayland
(`GDK_BACKEND=x11`) loses the frame but came up at the wrong size at 150 %. Decision (user,
2026-12-10): the Linux installer adds a KWin window rule for this app only (`noborder`, forced,
matched on the `docker-agent-desktop-app` class) through KDE's `kwriteconfig6`/`kwriteconfig5`,
asks KWin to reload, and removes the rule on uninstall; without KDE's tools it writes nothing.

| Check (KDE Wayland) | Status |
| --- | --- |
| `test/installer.test.ts`: the rule is added beside the user's own rules, once across updates, and only it is removed on uninstall (real `kwriteconfig6`; fails with the rule step turned off); nothing is written without KDE's tools | Verified: 2 passed |
| Nested `kwin_wayland` (private config, Xvfb), app installed by the built installer: one title bar, the app's | Verified (screenshot) |
| Same, real pointer through the nested KWin: drag, double click maximizes and restores, right-edge resize, Close exits ("shutdown: clean") | Verified |
| `npm test` after the change | Verified: 872 passed, 110 skipped |

Known limit, Wayland and X11: the first press after a title-bar drag is lost (WebKit still thinks
the button is down), so a resize started right after a move needs a second press.

Not verified: the user's own KDE Plasma Wayland session (only the nested KWin); GNOME and
other window managers; Windows 10 and 11 desktop editions, Aero Snap and multiple monitors (the
emulated maximize uses the work area of the screen the window is on). Known limits: sizes on
Windows can drift by a pixel per resize at fractional scaling; on Windows, Win+arrow keys do not
snap the window (Windows does not snap a window without a caption; tried on the VM); dragging to
a screen edge was not tried.

## Release v1.1.0 (2026-12-10)

Published https://github.com/bigbatmanorg/docker-agent-desktop/releases/tag/v1.1.0 from `58b4d6b`
with `npm run release` and `gh release edit --draft=false`, on the owner's go ("implement all
milestones … then do the commit, push, and release").

| Check | Status |
| --- | --- |
| `npm run release`: type check, `npm test` 902 passed / 117 skipped, scope check, Go tests, `go vet` (Windows), build, update integration tests 3 passed / 1 skipped | Verified |
| Draft assets downloaded back: all five match `SHA256SUMS`; both installers carry 1.1.0; `install.sh` identical to the built one | Verified |
| `releases/latest` (API) serves `v1.1.0` | Verified |
| Linux, private HOME: v1.0.0 `install.sh` from GitHub, a data file added, `docker-agent-desktop --update` installed 1.1.0 (`install-info.json` source `github`), data file kept; 1.1.0 started on Xvfb, its log shows `[1.1.0] started` and "latest release 1.1.0, this is 1.1.0"; `--uninstall` kept the data | Verified |
| Windows Server 2022 VM, test profile: v1.0.0 `install.ps1` from GitHub, then `irm …/releases/latest/download/install.ps1 \| iex` installed 1.1.0 (Start menu shortcut, source `github`); 1.1.0 started in the logged-on desktop and found itself the latest release; data file kept; `-Uninstall` | Verified |

Not verified: the in-app **Update and restart** from 1.0.0 to 1.1.0 (the installer's update path was
used; the in-app path was covered with a local fake GitHub in 1.0); Windows 10/11 desktop editions.
The published Windows zip was rebuilt by `npm run release` and is not byte-identical to the one used
in the Windows GUI check (same source; the zip is not reproducible); the published one was installed
and started, not driven through the GUI flow.

## Release v1.0.0 (2026-12-10)

Published https://github.com/bigbatmanorg/docker-agent-desktop/releases/tag/v1.0.0 from `7e2135e`
with `npm run release` (engine binary set, so every update test ran) and `gh release edit
--draft=false`, on the owner's go.

| Check | Status |
| --- | --- |
| `npm run release`: type check, `npm test` 872 passed / 110 skipped, scope check, Go tests, `go vet` (Windows), build, update integration tests 4 of 4 | Verified |
| Draft assets downloaded back: all five match `SHA256SUMS`; both installers carry 1.0.0; the Linux archive's `install.sh` adds the KWin rule | Verified |
| `releases/latest` (API) serves `v1.0.0` | Verified |
| Linux, private HOME: `curl … /releases/latest/download/install.sh \| sh`, then `--update`, then `--uninstall` (KWin rule added, then removed) | Verified |
| Windows Server 2022 VM: `irm … /install.ps1 \| iex` (app folder, Start menu shortcut, `install-info.json` source `github`), then `-Uninstall` | Verified |

Not verified from the published release: an update from 1.0.0 to a later version (none exists yet;
covered by the local fake-GitHub tests below), Windows 10/11 desktop editions.

## Distribution (2026-12-10, `docs/DISTRIBUTION-PLAN.md`)

Source: `cf05de1` plus the uncommitted distribution work, committed together with this section. Test
releases 1.0.0 and 1.0.1 were built with `npm run build` and served by a local fake GitHub on
`127.0.0.1` (`DOCKER_AGENT_DESKTOP_RELEASE_BASE`/`_API`); Windows reached it through an SSH reverse
tunnel. Real GitHub was not used: nothing is published yet.

### Automated gates (final source)

| Check | Result |
| --- | --- |
| `npm run typecheck`, `npm run check:scope` | Verified, clean |
| `npx vitest run` | Verified: 840 passed, 110 skipped (the integration files without a built helper) |
| Integration with the built helper and engine (`DOCKER_AGENT_DESKTOP_BRIDGE`, `DOCKER_AGENT_DESKTOP_RUNTIME`) | Verified: 110 of 110 passed, including `test/integration/updates.test.ts` (real helper against a fake GitHub; real installer swap with READY and DONE; the service checks once) |
| `go test ./...`; `-race` on the update tests; `go vet` Linux and Windows | Verified, all pass |
| Go update tests built for Windows and run on the Windows lab VM (twice; again after the review fixes) | Verified: all pass, including the new `TestUpdateStartRunsThePowerShellInstallerWithOutput`, which failed on the same VM with the old launch flags |
| `npm run build` | Verified; 5 assets, `SHA256SUMS` matches; the Linux archive is reproducible (same SHA-256 from two builds) |

### Linux (Debian 13, private Xvfb display and HOME)

| Check | Result |
| --- | --- |
| `curl … /install.sh \| sh` from the fake GitHub: app in `~/.local/opt/docker-agent-desktop`, launcher, menu entry, hicolor icons, `install-info.json` | Verified |
| Window icon (`_NET_WM_ICON`, 256 px) equals `resources/icons/appIcon.png` pixel for pixel; `WM_CLASS` matches `StartupWMClass` | Verified |
| About: "Up to date", "failed: GitHub answered HTTP 500", "Update check is off" (setting saved as `updates.check: false`), "Version 1.0.1 is available" with **Update to 1.0.1…** | Verified (screenshots read) |
| Sidebar notice and dialog with the rendered release notes and four buttons | Verified |
| A second window open: the update fails before the window closes, with the installer's message; **Try again** after closing it works | Verified |
| **Update and restart** 1.0.0 → 1.0.1: READY, window closed, swap, DONE, relaunch; About shows 1.0.1 and helper 1.0.1; chat and settings kept | Verified |
| `docker-agent-desktop --uninstall` keeps data; `--purge` without a terminal refuses; `--purge --yes` removes app, data, WebKit and cache folders, menu entry and icons | Verified |

### Windows Server 2022 (lab VM, PowerShell 5.1, logged-on desktop, UI Automation)

| Check | Result |
| --- | --- |
| `irm … /install.ps1 \| iex` (fake GitHub): files, `install-info.json`, Start-menu shortcut with the exe icon, uninstall entry (name, version, publisher bigbatman.org, icon, size) | Verified |
| Exe metadata: product "Docker Agent", company bigbatman.org, MIT copyright line; embedded icon is the new icon; title bar shows it | Verified |
| Installing the same version again (in-place update) | Verified |
| Notice, dialog, **Update and restart** 1.0.0 → 1.0.1: READY, window closed, swap, DONE, relaunch, registry version 1.0.1, data and log kept, About "Up to date" | Verified (after the fix below) |
| The uninstall entry's command (as "Installed apps" runs it): app, shortcut and entry removed, data kept, no temporary copy left | Verified |
| Purge with the scriptblock form (`-Purge -Yes`): app, data home and the WebView2 folder `%APPDATA%\docker-agent-desktop.exe` (160 MB) removed | Verified (source installer, before it was rebuilt into the package) |

### Defects found and fixed

- The helper's `update-check` reply carried schema 0 (only the saved file had schema 1), so the window
  ignored it and showed "latest release unknown". Go and integration tests now check the printed state.
- **Try again** after a failed update did nothing (the store refused while the failed attempt was still
  recorded). Component test added.
- Windows: the installer was started with `DETACHED_PROCESS`; Windows PowerShell 5.1 with no console exits
  without running, so the update never started. It now gets a hidden console (`CREATE_NO_WINDOW`).
  Windows Go test added; it failed with the old flags on the lab VM.
- Windows purge left the WebView2 data folder (160 MB). Purge now lists and removes it.
- The installer built a GTK icon cache in the user's own icon folder, which could hide other apps'
  icons; it now only touches the folder. Installer messages listed pids with a trailing space.

### Independent review (fresh-context agent, read the spec and the diff)

No blockers. Each finding, with what was done:

| Finding | Severity | Outcome |
| --- | --- | --- |
| Installer test prompted on `/dev/tty` when run from a terminal, and timed out under parallel load | important | Fixed: the test runs the installer in a new session (as the app does) with a 30 s case limit; passes under `script` (pseudo-terminal) |
| `RELEASE_BASE`/`_API` overrides accepted `http://127.0.0.1:1@other.host/` and `…/<repo>/../other/…` | important | Fixed in `install.sh`, `install.ps1` and the helper (no user part, `..`, query, escapes); tests on Linux, checked on Windows |
| Dialog stuck in "ready" when closing the window failed | minor | Fixed: shows why and lets the dialog close; component test |
| A second installer could start after the window stopped waiting | minor | Fixed: `update-start` refuses while its last installer (`updates/installer.pid`, ≤ 30 min) runs; Go test |
| An error shown in the window was reported again at the next start, with "previous version is still installed" | minor | Fixed: the log is retired once shown; the start message says which version runs |
| `install.sh` stopped by a signal mid-swap left no app; a failed log move stopped it after the swap | minor | Fixed: the exit handler puts the old folder back; log moves cannot stop it (both installers); signal test |
| Purge trusted any `DOCKER_AGENT_DESKTOP_HOME` | minor | Fixed: must be absolute, without `.`/`..`, not the home folder, `/` or a drive root; tests on Linux, checked on Windows |
| Service lock: `release()` could remove a lock another service had taken over | minor | Fixed: only the owner's token is removed; Go test. Two services that both see a stale lock can still both check once (accepted: one extra request) |
| A failed check counted as a check for a day | minor | Fixed: retried after an hour (service and window); tests |
| Services started before the update did not get `updateHome` | minor | Fixed: it is part of the config comparison, so the service is restarted when no run is open; test |
| Test name claimed the relaunch; release gate skipped the update integration tests; misplaced comment | minor | Fixed: renamed (relaunch is covered by the GUI checks), `npm run release` runs `test/integration/updates.test.ts` with the built helper, comment moved |
| Release notes cut inside a character | backlog | Fixed; Go test |
| No purge in Windows "Installed apps"; an uninstall error closes with its window | backlog | Deferred: purge stays a command (README) |
| `.old.*`/`.new.*` folders left by a crash (power loss) are never removed | minor | Deferred: removing them safely needs to know no other installer runs; they only take disk space |

### Not verified

- Real GitHub: the one-line commands, the API check and an update between two published releases (M7,
  after publishing). The fake server answers like the trimmed real reply in `bridge/testdata/github/`.
- The background service's daily check in the installed app (integration test only); Windows 10/11
  desktop editions; SmartScreen; a machine without WebView2; `--purge` typed confirmation on a real
  terminal (the no-terminal refusal and `--yes` were checked); KDE/GNOME menu icon in a real session.
- docker-agent itself writes `~/.config/cagent/.cagent_first_run`; purge leaves it, because that folder
  belongs to the Docker Agent CLI.

## Final pass (2026-12-10)
Package from `npm run build` on commit `b9745c1` (Windows checks; the Linux checks ran on the build of `5a5c057`, which differs only in the Windows download retry). Model: `qwen4-low` behind the LAN LiteLLM gateway, set up in the app's own provider screen (Custom endpoint) on every machine. The key was kept in a private 0600 file outside the repository and deleted from the test machines afterwards.

### Automated gates (on `5a5c057`, Go also on `b9745c1`)
| Gate | Result |
| --- | --- |
| `npx tsc --noEmit -p .` | Verified, 0 errors |
| `npx vitest run` | Verified: 87 files passed, 27 skipped (integration, run separately); 788 tests passed, 0 failed (final run, with the installer test) |
| Integration, real helper and engine v1.168.1, mock model | Verified: 27 files, 106 tests passed |
| `cd bridge && go test -count=1 ./...`; `go vet` for linux and windows | Verified, all pass |
| `npm run check:scope`, `npm run build` | Verified |

### Development machine (Debian 13, private Xvfb display and HOME, installed with `install.sh`)
| Workflow | Result |
| --- | --- |
| Provider setup with the gateway: Test lists 7 models; key only in the 0600 `.env` | Verified |
| New chat in 2 clicks; `write_file` only after approval; title generated | Verified |
| OpenUI table rendered from the real model's answer | Verified (screenshot) |
| Esc stops a turn; close leaves no process; reopen keeps the history | Verified |
| Project `docker-agent.yaml`: trust prompt, then a relative prompt file reached the model (the reply ended with the word it asked for) | Verified |
| Git: changed-files list and diff view | Verified, after the fixes below |
| Background service: a follow-up queued while a run worked was executed after it | Verified (`steer.txt` written) |
| Background service killed with SIGKILL mid-command: chat shows the disconnect, run recorded `interrupted`, prompt stored once, nothing resubmitted; Restart starts a new service, which stops the dead service's left-over shell command | Verified (log: `stopped 2 process(es) left running by the previous service`; the command's output file never appeared) |
| Window closed during a two-step run: the service went on, waited for the second approval with no window, Runs view showed it, Open chat attached, approval completed the run | Verified |

### Second Linux machine (Debian 13 with KDE, nothing installed before; private Xvfb display and HOME)
Clean install from the package, first start, engine download, provider setup with the gateway (7 models), new chat, approval (no file before it), file written, turn finished, close stops helper and engine, reopen shows the history: 11 of 11 checks Verified. Test folder and key deleted afterwards.

### Windows Server 2022 (lab VM, logged-on desktop, driven through UI Automation)
| Workflow | Result |
| --- | --- |
| `install.ps1`; first start; provider setup with the gateway: model list found; key only in `.env` | Verified |
| New chat, approval card, no file before approval, file written after it, turn `finished` | Verified |
| Close stops helper and engine | Verified (recorded PIDs gone) |
| `install.ps1 -Uninstall`, install the new build: data kept, chat history shown | Verified |
| Computer-use tool `agent-desktop` downloaded on first start | Failed on the first build (sharing violation on rename), Verified after the fix below |
| Background service, app started from the Start-menu shortcut: service detached; window closed during a two-step run; run went on and waited for approval with no window; service still running; reopened window showed "waiting for you"; Runs view, Open chat, approve: run `completed`; service outlived the window again | Verified (screenshots) |
| Uninstall, then test data, copied data home and key deleted; the old install of the earlier product untouched | Verified |

### Defects found and fixed in the final pass
Each has a test that failed before the fix.
- A background service killed with SIGKILL left its docker-agent's shell commands running; one wrote a file two minutes after the run was marked interrupted. The engine of a service now carries a marker with its session database; the next service for that database stops the dead service's leftover processes that carry it (Linux; on Windows the helper's job object already ends them). Go tests `TestSweepServiceLeftovers`, `TestEngineEnvServiceMarker`.
- A folder inside a larger git repository listed every change of the repository as its own ("7 files changed" for a folder with none). `status` and `numstat` now cover the folder only (`TestGitStatusOfASubfolder`).
- The changed-files list ran off the window's right edge (component test).
- Linux installer: another, older application keeps its data in `~/.local/share/docker-agent-desktop`, the folder `install.sh` used for the app. On the development machine the install was refused, `--uninstall` would have deleted that application's data, and WebKit (which keeps a window's storage in `$XDG_DATA_HOME/<executable name>`) would have shared it. The app is now installed as `~/.local/share/docker-agent-desktop-app/docker-agent-desktop-app` (launcher and menu entry unchanged, `StartupWMClass` added); its WebKit data and cache follow that name (`test/installer.test.ts`; the real-model flow passed 11 of 11 again on the rebuilt package). A test install made with an earlier package is removed with that package's own `install.sh --uninstall`.
- Windows: the first-start download of `agent-desktop` failed with "The process cannot access the file because it is being used by another process", so computer use was missing until the next start. The final rename of a downloaded or extracted file now retries sharing violations for up to 5 s, as Go's `cmd/go/internal/robustio` does (`TestRenameRetriesTransientErrors`).

### Seen once, not reproduced
- Windows, first start after an upgrade, while the test script was walking the window's accessibility tree: the folder's runtime stayed "starting" for over 5 minutes. Agent staging had created its folder and written nothing into it, and no error was shown. Closing and starting again worked at once (the stale staging folder was removed automatically). Six more starts, three of them first starts after deleting the extracted helper, did not reproduce it, but those six ran while an earlier window was still open, so they are weak evidence. If it happens in daily use: close the window, start again, and keep `docker-agent-desktop.log`.

## Environment
- Linux x86_64 (Debian, kernel 6.12), Node 22.23.5 and Go 1.24.4 at build time only.
- Engine: upstream `docker-agent` v1.168.1, pinned and SHA-256-checked by the helper on download.
- Model, first pass: local mock model server (`scripts/mock-model.mjs`) on loopback. Second pass: integration tests still use the mock model; the desktop checks used the user's own Docker Agent CLI configuration, whose default model is a local Qwen model served through a LiteLLM gateway on the LAN. Its key stayed in that configuration's `.env` and was never read by the agent doing the checks.
- GUI checks, first pass: a private Xvfb display (X11) with a private HOME under `.work/gui`, driven with xdotool. Second pass: the real KDE Plasma 6 Wayland session (native Wayland window), test data home `DOCKER_AGENT_DESKTOP_HOME=.work/kde/home`, the app started in its own `systemd-run --user --scope` unit the way KDE starts apps, driven with ydotool. The pointer was placed with a closed loop through KWin's cursor position, the window was placed with a KWin script, and every state was checked through a `spectacle` screenshot (`.work/kde/shots`, scratch).

## Automated gates (second pass, last run on the final source)
| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit -p .` | Verified, 0 errors |
| Unit and component tests | `npx vitest run` | Verified: 90 files passed, 27 skipped (integration files, run separately); 804 tests passed, 0 failed, 106 skipped |
| Integration (real engine v1.168.1, real helper, mock model) | `DOCKER_AGENT_DESKTOP_BRIDGE=dist/bridge/docker-agent-desktop-bridge-linux_x64 DOCKER_AGENT_DESKTOP_RUNTIME=… npx vitest run test/integration` | Verified: 27 files, 106 tests passed, 0 failed (22.7 s) |
| Go helper | `cd bridge && go test -count=1 ./...` | Verified: both packages pass; `bridge/managed` also with `-race` |
| Go, Windows target | `GOOS=windows go vet ./...` | Verified, clean (compile and vet only; not run on Windows in this pass) |
| Scope check | `npm run check:scope` | Verified: no cloud workflow, no Canvas or app generation, no script-tool routes |
| Package | `npm run build` | Verified, exit 0; output in `dist/release` with `SHA256SUMS` |

First pass (for reference): 86 unit files, 755 tests passed; integration 26 files, 102 tests passed.

The integration suite covers: chat send, stream and cancel; tool approvals; MCP; skills; memory; OpenUI; git diff and history; branch and edit; search; attachments (composer); todos; teams; models and providers; restart; hardening; doctor.

## Installed application checks (Linux, Xvfb)
Screenshots are in `.work/gui/shots` (scratch, not part of the package).

| Workflow | Result |
| --- | --- |
| `sh dist/release/install.sh` into a clean HOME; launcher in `~/.local/bin` and desktop entry | Verified. The installer refuses to overwrite an existing install. |
| `install.sh --uninstall` and then reinstall (upgrade) | Verified. User data, chats and trust decisions were kept. |
| First start: helper extracted, engine downloaded and SHA-checked (about 15 s), provider setup shown | Verified |
| OpenAI-compatible endpoint (LiteLLM-style) entered once; Test lists 2 models; runtime running about 3 s after Save | Verified |
| New chat in 2 clicks; streamed reply | Verified |
| `write_file` approval: the file is created only after approval | Verified |
| Esc cancels a running turn; chat shows "stopped" | Verified |
| API key stored only in a 0600 `.env` file, not in logs or settings | Verified |
| Project `docker-agent.yaml`: trust prompt, then load; a relative `add_prompt_files` entry reached the model | Verified (the mock-model request log matched once) |
| Opening an external `.yaml` file as the app argument: trust prompt "(Selected file)", agent loads, chat works | Verified (shots 27–29) |
| Folder without a project file: the CLI `default` alias (a local file) is discovered, labelled `CLI "default" alias`, with discovery notes | Verified (shots 30–34) |
| Trust is stored per file by SHA-256: no prompt after a restart or reinstall; a changed file gives a "changed" prompt; declining falls back to bundled agents | Verified |
| Invalid explicit file: the engine's parse error is shown, and the previous source is restored and running | Verified |
| Old chat whose agent is missing from the current source: history shown, plus an agent chooser | Verified |
| Closing the window stops the helper and engine | Verified (recorded PIDs gone) |

## Installed application checks (Windows)
Lab VM: Windows Server 2022 Standard, PowerShell 5.1, WebView2 158 already present. The app ran in the logged-on desktop session; it was driven by mouse and keyboard input, and each state was checked through a screenshot (`.work/win/shots`, scratch). The mock model ran on the Linux host and was reached through an SSH reverse tunnel on the VM's 127.0.0.1, so the app itself only talked to loopback.

| Workflow | Result |
| --- | --- |
| `install.ps1`: checksums checked, app in `%LOCALAPPDATA%\Programs\Docker Agent Desktop`, Start-menu shortcut | Verified. A second install is refused. |
| First start: Windows engine (140 MB) downloaded and checked; provider setup shown | Verified |
| Custom endpoint: Test finds 2 models; Save; runtime running | Verified |
| New chat with the bundled assistant; streamed reply | Verified |
| `write_file` approval: folder empty while waiting; file written with the right content after "Approve once" | Verified |
| Esc during a streaming turn: state "stopped" | Verified |
| API key stored only in `%USERPROFILE%\.docker-agent-desktop\.env` (searched data and app folders); the file inherits the profile ACL (SYSTEM, Administrators, the user) | Verified |
| App, helper and engine listen on 127.0.0.1 only | Verified (`Get-NetTCPConnection`) |
| Project `docker-agent.yaml` with a Windows path: trust prompt "(Project file)"; agent badged "native file"; chat works; the relative `prompts\extra.md` reached the model | Verified (mock grep: 1 hit) |
| Closing the window stops the app, helper and engine | Verified (no process left) |
| `install.ps1 -Uninstall`, then reinstall: chats kept, trust remembered (no prompt), runtime running | Verified |

Not checked on Windows: the external-file and CLI-alias sources, an invalid file with rollback, the file dialog, MCP, skills, OpenUI, git views, a second window, a Windows 10 or 11 desktop edition, and a machine without WebView2.

## Background service and shared CLI configuration (Linux, real KDE Plasma Wayland session)
Built package from `npm run build`, started from `dist/release` with a test data home; the folder was a scratch folder. Both settings start off; they were switched on in the app.

| Workflow | Result |
| --- | --- |
| First start with no providers: the setup screen shows "Docker Agent CLI configuration" with the default model, provider names and whether `.env` exists, read from `~/.config/cagent/config.yaml` | Verified (shot 01) |
| Switching it on starts the runtime with `--config-dir ~/.config/cagent`, no `DOCKER_AGENT_DEFAULT_MODEL`, no env file of the desktop | Verified (`/proc/<pid>/cmdline` and `environ` of the engine) |
| New chat with the bundled assistant (`model: auto`): the reply comes from the CLI's default model through the LiteLLM gateway; title generated; tokens counted | Verified (shot 12) |
| Nothing in `~/.config/cagent` changed: SHA-256 of `config.yaml` and `.env` and every file's modification time compared before and after all checks | Verified |
| Settings with the CLI configuration on and no provider set up here: list view, "Not used while the Docker Agent CLI configuration is on", the other settings reachable | Verified after the fix below (shot 15) |
| Switching on "Run agents in the background service" restarts the folder's runtime as `serve-managed` in its own systemd user scope (`docker-agent-desktop-managed-*.scope`), apart from the app's scope, in its own session (setsid) | Verified (`/proc/<pid>/cgroup`, `ps -o sid`) |
| The Runs button shows the number of open runs; a run waiting for approval turns it amber | Verified (shots 29, 33) |
| **Acceptance scenario.** Prompt: run `sleep 45 && echo slept`, then create `bg-result.txt`. Shell approved in the window; window closed during the sleep (the app scope ended); the run kept going; the shell result arrived; the `write_file` approval was requested while no window was open (run state `waiting`, file absent); the app reopened, attached to the same service (same pid, no restart), the Runs view listed the waiting run, "Open chat" showed the replayed run with the pending approval; approved; the file was written with `finished`; the run ended `completed` only after docker-agent was idle | Verified (shots 29–38, run record, `work/bg-result.txt`) |
| No resubmission: the session database holds the prompt exactly once (position 0 of 8 items) | Verified (read-only SQLite query) |
| Cancel after reconnecting: `sleep 300` approved, window closed, app reopened, chat attached, Stop pressed: record `cancelled` ("docker-agent reports the session idle"), the `sleep` process gone, chat shows "stopped" | Verified (shots 39–42) |
| Closing the window with a background run open asks nothing and logs that the run keeps going; reopening and opening the chat attaches once; the run completes | Verified after the fixes below (shots 47–48; one "attached to run" log line) |
| A run that completed while no window was open shows its stored history when the chat is opened | Verified (shot 46) |
| Runs view: Completed, Stopped and Failed runs with their reasons; a refused run shows docker-agent's message, clamped | Verified (shot 43) |
| Settings, "Stop service" (confirmed): service process and engine gone, endpoint file removed, folder shown as stopped | Verified (shots 49–51) |
| Foreground mode (background service off) still works: chat, title, close stops helper and engine | Verified (shot 12, no process left) |
| No test process left after the checks (app, helper, engine, mock) | Verified (`ps`) |

Automated coverage added in this pass (all pass): Go `TestCompletedOnlyAfterStopAndIdle`, `TestErrorEventFails`, `TestEOFWithoutStopIsInterrupted`, `TestStillStreamingIsInterrupted`, `TestCancelVerifiedAgainstNative`, `TestRefusals`, `TestFollowStreamsUntilEnd`, `TestRestartMarksOpenRunsInterrupted`, `TestRetention`, `TestConcurrentFollowers` (with `-race`), `TestManagedLaunchDetachesAndAttaches` (setsid and systemd scope), `TestManagedLaunchReportsStartupError`, `TestConfigDiffers`, `TestServiceConfigRoute`; TypeScript `test/managed.test.ts`, `test/managed-attach.test.ts`, `test/cli-config.test.ts`, `test/cli-config-ui.test.tsx`, provider screen and settings tests; integration `test/integration/managed.test.ts` (real helper and engine, mock model: the run continues without a window, approval while detached, the same client key returns the same run, a second window attaches and a second observer follows, cancel after reconnect, raw run endpoints refused with 409, forced shutdown marks the run interrupted without resubmitting).

## Defects found and fixed in the second pass
Found in the real KDE session unless noted; each has a test that failed before the fix where a test was practical.
- The setup and Settings screens had no way to use the CLI configuration once no provider was set up here: Settings showed only the first-run provider gallery, hiding the Background service and CLI configuration sections. The list view is now shown when the CLI configuration is on (component tests).
- A window attached to a background service that had been started with other settings (CLI configuration off, a different provider or default model, an older helper version) and kept using them. The service now answers `POST /desktop/v1/service/config` with the fields that differ (window-only fields ignored); a window restarts an idle service that differs, keeps a busy one and logs it; an older service without the route counts as different (Go and TypeScript tests).
- The background service kept the builder configuration folder and browser session named after the window that started it; that folder is deleted when the window closes. In background mode both are now per folder (`builder-managed`, browser session `docker-agent-desktop-0-<folder>`).
- A run docker-agent refused (for example no model) showed only "Stream ended without stream_stopped" in the chat. The refusal text from the run record is now shown (unit test).
- Reopening a chat with an open run could follow the run twice in one window (two history loads at once). An in-flight guard now allows one (store test; it fails without the guard).
- Closing the window asked "A turn is still running… Closing stops it" for a run in the background service, which is false. Such runs no longer block closing; the log records that they keep going.
- The Runs view printed a refused run's JSON answer unescaped and in full. It now shows docker-agent's message, clamped to three lines with the full text as a tooltip (unit test).
- Found by integration test: `GET /api/sessions/{id}/status` answers 404 for a session that exists but never ran on this server. Existence and message count now come from `GET /api/sessions/{id}`; `/status` is used only to ask whether it streams.

## Defects found and fixed in this cycle
- A launcher symlink in `~/.local/bin` failed with "resources.neu is missing". It is now a wrapper script; quoting was tested with a path that contains `'`.
- "No agents were loaded" hid the engine's reason. The engine's parse error for the file is now shown.
- A duplicated origin label, and line breaks collapsed in confirmation dialogs.
- A failed source switch left the folder without a runtime. The previous source is now restored and restarted.
- Found on Windows (also on Linux): the custom endpoint's Name field showed "Local" as a grey placeholder, so it looked filled in, but Save then asked for a name; the Default model hint "qwen3" looked like a value too. A new endpoint now starts with the real name "Local", and the example hints read "e.g. …". A component test was added and failed before the fix. The new form was checked in the installed Linux app; it was not re-checked on Windows.
- Native agents from an alias or a selected file were badged "project". They are now badged "native file", with a component test.
- Go script-tool tests hung for 60 s: the env allowlist stripped the fixture's mode variable. The fixture now selects its mode by executable name; the allowlist hardening was kept.
- The integration git test assumed the checkout is a git repository. It now uses its own temporary repository.
- Dead updater code broke the typecheck.

## Decisions
- Discovery follows upstream as observed with the v1.168.1 CLI: `docker-agent.yaml` > `.yml` > `.hcl` in the folder (no parent walk), then `DOCKER_AGENT_DESKTOP_DEFAULT_AGENT_FILE`, then the CLI `default` alias (local files only, read with `alias list --json`), then the bundled agents.
- The desktop runs the engine with its own config directory by default and never writes `~/.config/cagent`. Aliases are read-only. Second pass: "Use the Docker Agent CLI configuration" (off by default) hands docker-agent `--config-dir ~/.config/cagent` instead, with no env file of the desktop and no `DOCKER_AGENT_DEFAULT_MODEL`; docker-agent then reads that folder's providers, `default_model` (used by `model: auto`, checked with a probe) and `.env` itself, as the CLI does. The desktop reads `config.yaml` only to show the default model and provider names, never `.env`. docker-agent may still write in that folder what the CLI writes (first-run marker, sign-in tokens). The folder is `HOME/.config/cagent` (`USERPROFILE` on Windows), the default named by `docker-agent --help`.
- Background service: opt-in setting, off by default. Checked on Linux and Windows in the final pass; it stays off by default because steering inside the service and two windows on one folder are not verified (see `docs/ACCEPTANCE.md`). One service per folder, launched detached by `docker-agent-desktop-bridge managed-launch` (Linux: `systemd-run --user --scope` plus a new session, falling back to a new session only; Windows: detached process group, breakaway from the job when allowed). Closing a window only detaches. A service is stopped by the user (Settings), by turning the setting off, or when a window restarts the runtime with other settings; open runs are then marked interrupted and never run again. A window that finds a service started with other settings restarts it only when no run is open.
- Run results are conservative: "completed" only after the root `stream_stopped` and docker-agent reporting the session idle; a stream that ends without it is "interrupted" ("nothing was resubmitted"); cancel is "cancelled" only once docker-agent is idle. Submissions carry a client key; the same key returns the same run, also after a service restart. One open run per session. Journals: 64 MiB per run, 512 MiB and 200 runs in total, 30 days.
- Trust is per folder and per file hash. Only the main file is hashed, not files it includes.
- Script tools are no longer supported: builder changes to `tool` or `group` are refused with an error and are not applied.
- One runtime owner per session database: desktop windows take a shared lock (two windows on one folder still work); `serve-managed` takes an exclusive lock and writes a 0600 endpoint file with the token. The token is never printed; shutdown is `docker-agent-desktop-bridge managed-stop`. Verified by Go tests.
- No provider migration into native config files. The providers stay in the desktop's own settings.

## Not verified or not implemented (limitations)
- **Windows**: checked on Windows Server 2022 only; no Windows 10 or 11 desktop edition was available (the lab's only Windows 11 template belongs to another project). See the Windows sections for the workflows not covered there; the final pass added a real model and the background service. The installer does not install WebView2 when it is missing.
- **Not shipped**: the embedded terminal and editor panes (P2; optional in `docs/ACCEPTANCE.md`, "if shipped"). Use your own terminal and editor beside the app. The built-in updater was removed: upgrade by building, `install.sh --uninstall` (or `install.ps1 -Uninstall`) and installing again; data is kept.
- **Real KDE Wayland session**: second pass verified the workflows listed in the KDE section. Not checked there: the native file dialog (X11 only), installing with `install.sh` and starting from the KDE menu (the app was started from `dist/release` inside a `systemd-run --user --scope` unit, which is how KDE starts apps, but not through the menu entry), Plasma logout or reboot with a service running.
- **Background service, not verified**: steering (as opposed to a queued follow-up) while a run is in the service; a crash of the service's docker-agent process alone (the whole service was killed in the final pass); a service crash on Windows; two desktop windows on one folder at once; journal and retention limits under real load (unit tests only); a service surviving a user logout (not tried; the scope belongs to the systemd user manager, which normally stops when the user's last session ends unless lingering is enabled; no systemd user unit is installed).
- **Background service, known limits**: a window that finds a busy service with older settings keeps it until its runs end and only logs this; the user is not told in the window. Replayed messages show the time of the replay, not the original time. A tool call that is cancelled keeps its "running" badge until the chat is reloaded (same as in foreground mode). The sidebar shows the waiting icon only for runs this window follows; the Runs button counts all. Turning the setting off with open runs asks first, then stops them.
- **Shared CLI configuration, known limits**: the model menu lists only providers set up in the desktop (since 1.2 M3, "Default" names the CLI `default_model`, and an endpoint the CLI `config.yaml` does not name is shown disabled with the reason; catalog providers stay usable, their keys come from the CLI `.env` or the environment, which the app does not read, so a missing key still fails at the first message). Overrides of the CLI folder other than its default path (environment variables, `--config-dir` used by the user's own CLI calls) are not followed. Model listing and the provider "Test" button use the desktop's providers, not the CLI's. Not checked on Windows.
- **Native alias selection** ("CLI alias" in the source picker, second pass): unit and component tests only. The user's CLI configuration has no aliases, and none was added to it, so it was not checked in the app.
- Registry aliases and alias options (`--yolo`, `--model`) are not used; they produce a discovery note. Flavors are CLI-only.
- Terminal and editor panes are not shipped.
- Migration from an old Docker Agent data home was **not run**. The new app uses `~/.docker-agent-desktop`; the old data was not touched.
- MCP OAuth, skills and OpenUI actions were covered by integration tests only, not by hand in the installed app (OpenUI rendering and git views were checked by hand in the final pass).
- The automated suites use the mock model only; the real model was used in the GUI checks of the second and final passes.
- Minor: the appearance settings watcher logs "Unable to create watcher" under Xvfb; the file dialog also offers "All files"; the main log is written beside the installed executable.
- The first start with bundled agents downloads Chrome for Testing in the background (existing browser-tool feature).
- One telemetry event was sent to upstream during an early manual CLI probe, before `TELEMETRY_ENABLED=false` was set; the helper always sets it. Second pass: one manual `docker-agent run --exec` probe (checking that `model: auto` uses the config folder's `default_model`, against the mock model) again ran without `TELEMETRY_ENABLED=false` and printed the telemetry notice, so it may have sent one anonymous usage event too. All app runs set the variable.
- With bundled agents, the user's global instruction files (for example `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`) are sent to the model on every turn when they exist (existing instructions feature, visible and switchable in Settings). In the KDE checks they went to the local model only.

## Install
```bash
sh dist/release/install.sh
```
Uninstall with `docker-agent-desktop --uninstall` (data is kept). See the README for the one-line install.

## Built-in agents and the shared command line (2026-12-15, Linux, released in 1.3.0)
- Unit tests: 1,013 passed; typecheck and scope check clean. Integration with the mock model: 137 passed, 1 skipped on v1.168.1 and on v1.171.0. One earlier v1.171.0 run failed `memory.test.ts` (4 of 5 saves in a parallel batch succeeded); 8 repeats passed (6 alone, 2 in the full suite). Same test and symptom as in the 1.2.0 release checks (docker-agent's memory id collision); the engine's error text was not captured this time.
- New agents `spec-kit`, `research`, `audit`, `architect`, `infrastructure`, `ai-models`, and `tester` in `team`: every file passes `debug config`, `debug toolsets` and `debug skills` on both versions; tools per agent checked (reviewers and researchers cannot write or run commands).
- Found: approvals of two delegates that ask at once get mixed up in docker-agent (DOCKER-AGENT-FACTS, "Sub-agent transfers"). The built-in agents avoid it; for a user's own team the app now answers such requests only together (section on parallel approvals).
- `specify init --integration docker-agent` (Spec Kit 1.5.0) run in an empty folder; its step files equal those of the user's example folder.
- App window (development bundle, installed 1.2.0 helper, temporary home folder, private engine already present): the app installed the plugin and the launcher, wrote `~/.config/cagent` (0600), listed all nine agents, and `docker-agent run --exec team` answered through the mock model.
- **Not verified**: the new agents with a real model; Windows; a fresh download to the plugin folder in the app (unit test only); the Settings section in a running window (component test only).
- 1.3.0 source (this work merged with the parallel approvals fix): typecheck and scope check clean, 1,025 unit tests, integration 143 passed and 1 skipped on v1.168.1 and on v1.171.0.
- Found before publishing: "approve all" stopped with an error about once in 70 rounds on v1.171.0, because docker-agent gave the first answer to the other request of the list. Nothing unapproved ran. Fixed (the batch goes on); then 600 of 600 rounds passed on v1.171.0, 1,028 unit tests, and integration 143 passed and 1 skipped on both versions with the built 1.3.0 helper.
- 1.3.0 Linux package started in two temporary home folders with the mock model: without docker-agent it installed v1.168.1 for the command line; with v1.171.0 installed it used that and left the file unchanged. `docker-agent run --exec spec-kit` answered in both. This ran on the first 1.3.0 build; the published build was only started once more, with v1.171.0.
- `npm run release` (type check, unit tests, Go tests, `go vet` for Windows, build, update tests with the built helper) passed. The Windows package was built but not run.
