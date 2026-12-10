# Docker Agent Desktop 1.2 — plan

Status: draft for approval. Scope chosen by the user on 2026-12-10: M1–M3 and the read-only plans
browser (M4). Progress and evidence go to `docs/LOCAL-VERIFICATION.md`, section "1.2".

## Goal

1. Every tool an agent can use is findable and inspectable from the Agents screen, not only MCP
   tools.
2. Common toolsets can be added to or removed from the app's own agent files without hand-editing
   YAML.
3. Two daily-use fixes: the model menu with the CLI configuration on, and each agent's model and
   fallbacks in Activity.
4. Native shared plans can be listed and read.

## Decisions (2026-12-10)

- The native-capability handoff (`dad-parity-handoff`, 2026-12-10) is input, not merged. Its
  research matched the repository; its Wave 1 was cut down to what the pinned engine supports and
  what helps daily use. The folder is not copied into the repository.
- Pinned engine stays v1.168.1. Probes on 2026-12-10 in a scratch home with the pinned binary:
  - `toolsets --format json` lists the 30 toolset types as `{type, summary, docs}`.
  - `debug toolsets <file> --json` returns per agent `name`, `category`, `description`,
    `parameters` (JSON Schema), `annotations` (`title`, `readOnlyHint`, `idempotentHint`, …) and
    `outputSchema`. The app's `ToolInfo` keeps only the first three and part of the annotations.
    It still starts MCP servers and needs model env vars set, so it stays an explicit action.
  - `plans list|get --json` (`schema_version: "1"`); plans live in `--data-dir`, scope `shared`;
    a missing plan prints `{"error":{"code":"not_found",…}}` on stderr with exit 1.
  - Route strings in the binary include `/agents/:id/:agent_name/tools/count` and
    `/sessions/:id/permissions`. None for a live tool list, manual compaction, pause/resume or
    background job list/cancel. Request and response shapes of the two found routes are not yet
    checked against a running engine (M1 task 1).
- Discovery is never automatic: no subprocess, network call or keyring prompt from opening,
  switching or closing a view.
- Toolset edits only touch the app's own agent files (the ones the Agents screen already treats as
  writable). Built-in and native YAML/HCL agents get a "copy to edit" or "open source" route, as
  today.
- Plans are shared across folders in the engine's data directory; the browser says so and does not
  pretend they belong to the open folder.

## Out of scope (dropped from the handoff, 2026-12-10)

Background agent/job panels and controls; manual compaction; pause/resume; per-MCP-server live
status; hook, routing and MCP start-up diagnostics views; event filters and diagnostics copy; a
permissions inspector; a tool-output renderer registry; plan create/edit/delete; a separate
evidence ledger and performance baselines; direct tool execution (`debug tool` skips approvals);
all of the handoff's Wave 2 (model profiles, provider parameters, flavors, aliases, budgets,
worktrees, sandbox, snapshots, scheduler, remote runtimes, serve, OCI sharing, marketplace, eval,
embedded terminal/editor, voice).

---

## M1 — Tools in the Agents screen

1. Probe `/agents/:id/:agent_name/tools/count` on a running pinned engine with the mock model;
   save a trimmed response as a fixture. If it does not give a usable count, leave the count out.
2. `parseToolsets` keeps `parameters`, `outputSchema` and all annotations; unknown fields are
   ignored, missing ones are optional. Bounded: schemas over 64 KB are shown as "too large".
3. A "Tools" section on each agent's page replaces "Built-in tools" for single agents and sits
   under "Team" for teams: configured toolsets of every type from the agent config (type, name,
   `tools:` filter), grouped by team member.
4. "Discover tools" (the existing explicit helper) fills each toolset with its tools; result shows
   its time, and failure, timeout and "no tools" are three different states. Cached per agent file
   and its content hash; cleared on edit, folder or agent switch.
5. Search over tool names and descriptions; a tool detail shows description, read-only/destructive
   hints and parameters as a readable list (raw schema behind a toggle).
6. The MCP panel keeps OAuth, add server and its own tool list; its tools link to the same detail.

Tests: parser (fixture from the probe, missing/unknown fields, huge schema), component tests for
grouping, search, states, no discovery call on open/switch. Done when: tests pass; GUI check on
Linux shows tools of a filesystem+shell+todo+MCP fixture agent before and after discovery and the
failure state.

## M2 — Add and remove common toolsets

1. Picker built from `toolsets --format json` (bridge command, cached per engine version). Types
   that need no settings are addable in one click. Candidates: `filesystem`, `shell`, `todo`,
   `memory`, `think`, `fetch`, `git`, `datetime`, `calculator`, `plan`, `tasks`, `user_prompt`,
   `environment`; the list is fixed only after each bare `- type: X` passes validation with the
   pinned engine (checked 2026-12-10: all 13 load with tools; `a2a`, `lsp`, `mcp`,
   `model_picker`, `open_url`, `openapi`, `rag` fail without settings; `api`, `script`, `webhook`
   load with 0 tools). Other types show their summary and docs link and "edit the file".
2. Add uses `addToolset`; remove deletes exactly the selected block-style list item. Comments, CRLF
   and other sections are kept; flow style, anchors/references or ambiguous blocks refuse with
   "edit the file".
3. Same apply path as other agent edits: diff, validate with the pinned engine, atomic write
   against the expected file hash, old content kept on failure. Note that changes apply when the
   runtime restarts; no restart during an open run.
4. Adding a duplicate type to the same agent is refused.

Tests: YAML edit tests (CRLF, comments, flow style, duplicates, last toolset removed), validation
failure keeps the file. Done when: tests pass; GUI check adds `shell` and removes it again on a
copied agent, and shows the refusal on a native agent.

## M3 — Two daily-use fixes

1. Model menu with "Use the Docker Agent CLI configuration" on: desktop providers that the CLI
   configuration does not name are shown disabled with the reason; "Default (chosen by
   docker-agent)" stays first. The CLI `config.yaml` is read as today (provider names only), never
   `.env`. Removes the known limit in `docs/LOCAL-VERIFICATION.md` ("Shared CLI configuration,
   known limits").
2. Activity → Agents: each agent that answered shows its reported model (from `agent_info` /
   `team_info`, kept per agent instead of only the last one) and its `model_fallback` events
   (failed model, fallback model, reason, attempt). Nothing reported shows "not reported".

Tests: model-menu component tests with CLI configuration on/off; reducer tests for per-agent
model and fallbacks with events missing agent names. Done when: tests pass; GUI check of both on
Linux (CLI configuration with the LiteLLM gateway; fallback with the mock model).

## M4 — Read-only plans browser

1. Bridge command `plans list` / `plans get <name>` with `--json`, the same config/data/cache
   directories as the runtime, a timeout and no other subcommands (no create/update/delete).
2. A "Plans" page in the Agents screen: name, title, version, updated time; selecting one shows the
   content as Markdown (sanitized, as chat Markdown). Shown only when the list is not empty or an
   agent has a `plan` toolset.
3. `plan_changed` events mark the list as stale; it refreshes when the page is open, at most once
   per few seconds. Errors (`not_found`, unreadable store, timeout) are shown as such, not as an
   empty list.

Tests: Go tests for argv, timeout and error JSON; TS parser and component tests. Done when: tests
pass; GUI check on Linux with a plan created by a fixture agent using the `plan` toolset.

## M5 — Release 1.2.0

Full gates once (typecheck, unit, integration, Go on Linux and Windows), independent review of the
diff, GUI checks on Linux and the Windows lab VM, release notes. `npm run release` makes a draft;
publishing needs the user's go for 1.2.0.

## Order

M1, M2, M3, M4, M5. Each milestone ends with its tests, a GUI check, an entry in
`docs/LOCAL-VERIFICATION.md`, and a commit.
