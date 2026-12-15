# docker-agent facts Docker Agent relies on

Pinned version: **v1.168.1** (commit `6f93799a`). Source references are paths inside the upstream
repository `docker/docker-agent` at that tag. On this machine a checkout is at
`~/projects/docker-agent-desktop/.cache/upstream/src-v1.168.1` and a Linux binary at
`~/projects/docker-agent-desktop/.cache/upstream/bin/docker-agent-linux-amd64`.

Read the source before guessing. Do not use behaviour from the `main` branch or from documentation
when it differs from this tag.

Each fact is marked:

- **[run]** observed on Linux on 2026-12-03 by running the pinned binary against a local mock model.
- **[source]** read in the source, not run.
- Nothing here was run on Windows.

## Starting the server

- `docker-agent serve api <agent-file-or-folder>` takes exactly one positional argument
  (`cmd/root/api.go:48`). **[source]**
- A folder contributes its top-level `.yaml`, `.yml`, `.hcl` files, not recursively. Each agent is
  addressed by its file name without extension. **[run]**
- The folder is read once at startup. Changing or adding a file needs a server restart
  (`pkg/server/source_loader.go:29`). **[source]**
- `--listen 127.0.0.1:0` picks a free port and prints `Listening on 127.0.0.1:<port>` on stdout. **[run]**
- Other listen forms: `unix://<path>`, `npipe://<path>` (Windows only), `fd://<n>`
  (`pkg/server/listen.go:27`). Docker Agent does not use them. **[source]**
- `--session-db` defaults to the relative path `session.db`, and relative paths resolve after the
  `--working-dir` change of directory. Always pass absolute paths. **[source]**
- `--config-dir`, `--data-dir`, `--cache-dir` move docker-agent's own state. Defaults are
  `~/.config/cagent`, `~/.cagent`, and the system cache folder + `cagent` (the names are still
  `cagent`). On Windows they are under `%USERPROFILE%`, not `%AppData%`
  (`pkg/paths/paths.go`). **[source]**
- SIGTERM stops the server cleanly in about half a second. **[run]**
- Environment to set when starting it: `TELEMETRY_ENABLED=false`,
  `DOCKER_AGENT_HIDE_TELEMETRY_BANNER=1`. Remove `DOCKER_AGENT_AUTO_UPDATE`: a truthy value makes
  the binary replace itself (`cmd/root/root.go:237`). **[source]**

## Security checks of the server

- Every route and method rejects a request that has an `Origin` header whose host and port differ
  from `Host`, or a `Sec-Fetch-Site` other than `same-origin`/`none`: HTTP 403
  (`pkg/server/security.go:10`). **[run]** (403 with `Origin: http://127.0.0.1:5555`)
- There is no CORS option on `serve api`. **[source]**
- `--auth-token <t>` requires `Authorization: Bearer <t>` on everything except `/health` and
  `/ready`: HTTP 401 without it. **[run]** The token can only be given as a flag.
- JSON routes require `Content-Type: application/json` (415 otherwise). **[source]**

## Working directory, prompt files, skills

- A session's folder is the `working_dir` field of `POST /api/sessions`. It must be absolute, must
  exist, and must not contain `..` anywhere in the string
  (`pkg/server/session_manager.go:822`). **[source]**
- Tools and skills use the session's `working_dir`. **[source]**
- `add_prompt_files` (for example `AGENTS.md`) and `add_environment_info` use the **server
  process** folder, set with `--working-dir`, not the session's folder
  (`pkg/runtime/runtime.go:855`). With `--working-dir <folder>` the folder's `AGENTS.md` reaches
  the model. **[run]** This is why Docker Agent runs one server per folder.
- `add_prompt_files` loads the closest file walking up from that folder, plus `~/<name>` if present
  (`pkg/promptfiles/lookup.go:45`). **[source]** A name is joined to each folder with
  `filepath.Join`, so it is always relative: an absolute path cannot be named, `~` is
  `os.UserHomeDir()` (not `DOCKER_AGENT_DESKTOP_HOME`), a name cannot load the folder's file without also loading
  `~/<name>`, and a copy under another name is loaded twice. With `DOCKER_AGENT_KIT_DIR` set the
  home lookup moves to `<kit>/prompt_files/`, but skills are then read only from the kit
  (`pkg/skills/local.go:51`). **[source]** For these reasons Docker Agent's agents do not use it from 0.8
  milestone 24 (next section).

### Instruction files through a turn_start hook (0.8 milestone 24)

- A `turn_start` hook of `type: command` may answer with
  `{"hook_specific_output":{"hook_event_name":"turn_start","instruction_context":[…]}}`; each entry
  has `key`, `path`, `group`, `label`, `content`, `changed_content`, `removed_content` and
  `complete_group`, the shape the `add_prompt_files` builtin itself returns
  (`pkg/hooks/types.go:609`, `pkg/hooks/protocol.go:82`, `pkg/runtime/hooks.go:273`). **[source]**
  With the real runtime each listed file's text reaches the model request once, in list order, as
  a system message starting `Instructions from: <path>`. **[run]**
  (`test/integration/instructions.test.ts`)
- A command hook runs through the system shell (`sh -c` on Linux, PowerShell or cmd on Windows,
  `pkg/hooks/handler.go:242`, `pkg/shellpath`) with docker-agent's environment, so
  `command: docker-agent-desktop-mcp instructions` finds Docker Agent's helper on the PATH Docker Agent sets, with no quoting. The
  hook's `args` are not used for command hooks. **[source]**
- Without `cache_stable_prompts` in docker-agent's user config (Docker Agent never sets it) the files'
  current text is sent on every turn; the "have changed" and "no longer apply" texts are used only
  in the cache-stable mode (`pkg/runtime/hooks.go:301`). An edited file reaches the next turn with
  its new text only. **[run]**
- With `skills: true` skills are discovered from `~/.codex/skills`, `~/.claude/skills`,
  `~/.agents/skills`, `<folder>/.claude/skills`, and `.github/skills` and `.agents/skills` in the
  folder and its parents (`pkg/skills/local.go:50`). **[source]**

## Models and credentials

- `model: auto` resolves, in order, to: `DOCKER_AGENT_DEFAULT_MODEL` (`provider/model`), the user
  config's `default_model`, then the first catalog provider that has a credential in the
  environment, then Docker Model Runner (`pkg/config/auto.go:145`, `cmd/root/flags.go:158`). **[source]**
- `DOCKER_AGENT_DEFAULT_MODEL=endpoint/mock-model` with `model: auto` in the agent file, and a
  provider named `endpoint` defined in `<config-dir>/config.yaml` under `providers:`, sends
  requests to that endpoint with that model name. **[run]** `GITHUB_TOKEN` in the environment did
  not change the choice.
- Without a default model, `GITHUB_TOKEN`/`GH_TOKEN` counts as a GitHub Copilot credential and can
  be picked ahead of other providers. **[source]**
- Providers in `<config-dir>/config.yaml` are merged into every loaded agent file
  (`pkg/userconfig/userconfig.go:449`). **[source]**
- A provider entry with `token_key: NAME` whose variable is not set makes the model fail to start.
  Leave `token_key` out for endpoints without a key. **[source, from the old project's notes]**
- `--env-from-file <file>` loads `KEY=value` lines; the key reached the endpoint as
  `Authorization: Bearer <value>`. **[run]** A missing or malformed file aborts startup. **[source]**
- Credentials are read once at server start. A key added later needs a restart. **[source]**
- Main key variables: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY` or `GEMINI_API_KEY`,
  `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`.
  Ollama and Docker Model Runner need none. **[source]**
- There is no route that tests a key. A wrong key shows up as an `error` event on the first turn. **[source]**
- `GET /api/sessions/:id/models` lists selectable models, but only after that session has run
  once (404 before). **[run]** (list returned after a run)

## Provider blocks (0.8 milestone 23)

Checked on 2026-12-04 in the pinned source and with the real runtime
(`test/integration/provider-setup.test.ts`); the full table is `docs/PROVIDERS.md`.

- A `providers:` block named like a catalog entry, with `provider: <that name>`, takes the
  entry's place: `applyProviderDefaults` (`pkg/model/provider/defaults.go`) uses a custom provider
  of the model's name first, and `catalog.Lookup(cfg.Provider)` still finds the entry's
  `query_params` and headers. **[source]** No check refuses such a name. **[run]**
- Azure: `base_url`, `token_key: AZURE_API_KEY` and `provider_opts.api_version` reach the server
  as `POST <base_url>/chat/completions?api-version=<v>` with `Authorization: Bearer <key>`. **[run]**
- Cloudflare Workers AI: the catalog's `${CLOUDFLARE_ACCOUNT_ID}` template is not needed when the
  block has the filled-in `base_url`; the token goes as `Authorization: Bearer`. **[run]**
- Ollama: a block with `base_url` and no `token_key` sends no `Authorization` header. **[run]**
- Bedrock with `provider_opts.profile` of a profile that does not exist: the run is refused with
  "failed to build AWS config: … failed to get shared config profile, <name>"; nothing is sent.
  **[run]**
- `provider: google` with `provider_opts.project` and `location` uses Vertex AI with Application
  Default Credentials (`pkg/model/provider/gemini/client.go:81`) **[source]**; without them the
  run is refused with "failed to find default credentials". **[run]**
- `GET /v1/models` (Anthropic) answers `{"data":[{"id"}]}` like OpenAI; Gemini's
  `GET /v1beta/models` answers `{"models":[{"name":"models/<id>","supportedGenerationMethods"}]}`.
  **[source, from the providers' API docs; Go tests use these shapes]** No real key was used.

## Routes Docker Agent uses

| Method and path | Purpose |
|---|---|
| `GET /health` | liveness, no token needed |
| `GET /api/agents` | `[{name, description, multi}]` **[run]** |
| `GET /api/sessions` | all sessions with `id`, `title`, `working_dir`, `num_messages` **[run]**; `created_at` per the SDK types |
| `POST /api/sessions` | create; body `{ "working_dir": "<abs>" }` **[run]** |
| `GET /api/sessions/:id` | session with its stored messages |
| `DELETE /api/sessions/:id?wait=true&timeout=10s` | delete (also stops a running turn) |
| `GET /api/sessions/:id/status` | `{ streaming: bool, ... }` **[run]**; 404 for a session that has not run yet on this server **[run]** |
| `PATCH /api/sessions/:id/title` | rename; body `{ "title": "..." }` |
| `POST /api/sessions/:id/agent/:agent` | run a turn; body `{ "messages": [{ "role": "user", "content": "..." }] }`; the response is the event stream **[run]** |
| `POST /api/sessions/:id/resume` | answer an approval; body `{ "confirmation": "approve" \| "approve-tool" \| "reject", "reason"?, "tool_name"? }` |
| `POST /api/sessions/:id/elicitation` | answer a question from the agent; body `{ "action": "accept" \| "decline" \| "cancel", "content", "elicitation_id" }` |
| `POST /api/sessions/:id/tools/toggle` | switch auto-approve for the session on or off |

- A second run request while a turn is streaming returns **409**. **[run]**
- Other errors before the stream starts: 404 unknown agent, 502 agent source unavailable. **[source]**
- A session keeps the agent of its first run; a different `:agent` later is ignored
  (`pkg/server/session_manager.go:1218`). **[source]**
- `GET /api/sessions` loads every message of every session to count them, so it gets slow with a
  large history. Docker Agent keeps one database per folder to keep it small. **[source]**
- A session that has run keeps its tools and MCP processes alive until it is deleted or the server
  exits. **[source]**

### Several prompts waiting on POST /resume (2026-12-15)

Read at v1.168.1 and v1.171.0 (unchanged between them); run with the mock model on both
(`test/integration/parallel-approvals.test.ts`).

- **The answer names no call.** `POST /resume` carries `confirmation`, `reason`, `tool_name`;
  `toolexec.ResumeRequest` has no tool-call id, and `tool_call_confirmation` of a sub-agent carries no
  `session_id`. **[source]**
- **One resume channel per runtime, one prompt lock per dispatcher.** `LocalRuntime.resumeChan` is a
  channel with a buffer of 1 (`pkg/runtime/runtime.go`); every dispatcher of the runtime and the step
  limit (`enforceMaxIterations`, `pkg/runtime/loop_steps.go`) wait on it. `askUser`
  (`pkg/runtime/toolexec/dispatcher.go`) holds a mutex of its own dispatcher while it waits, so one
  agent asks one thing at a time, but each `transfer_task` of a parallel batch runs its own
  dispatcher: two sub-agents can wait at once, and the step limit does not take that lock at all.
  **[source]** **[run]**
- **Who gets an answer.** `Resume` sends without blocking: a prompt already parked on the channel
  receives it (Go hands it to the receiver that has waited longest); otherwise it goes into the
  buffer, and when the buffer is full it is **dropped** with only a debug log — the HTTP request
  still answers 200 `session resumed`. Before publishing a prompt, the runtime empties the buffer
  (`armResume`), so an answer that arrived with nobody waiting is discarded by the next prompt.
  **[source]**
- **Side effects of the verb land on the session that takes it.** `approve-tool` adds the pattern to
  the session of the call that received it (`resumeVerdict`) and the server also adds it to the
  root session (`SessionManager.ResumeSession`); `approve-balanced`/`approve-autonomous` change the
  policy of the receiving session and of the root. With several prompts waiting, the pattern or
  policy may end up on another sub-agent's session than the one shown. **[source]**
- After an answer the runtime emits, for that call, `tool_call` then `tool_call_response`
  (approve) or a `tool_call_response` with "The user rejected the tool call." (reject). These are
  the only signs of which prompt took an answer. **[source]** **[run]**

What Docker Agent does (since 2026-12-15): every waiting prompt is kept (keyed by tool call id);
while more than one request waits for `/resume` (approvals and the step limit), only "approve all
shown" and "reject all shown" are offered, applied to all of them; answers are sent one at a time,
each after the runtime acted on the previous one, and the batch stops if anything new waits. The
first answer sometimes goes to the other request of the list (seen on v1.171.0, about once in 70 rounds:
probably the prompts park in another order than their events arrive); both have the same decision, so the batch goes on. An
answer the runtime applies to a call that had none from this window is shown as a warning, and
the call it was meant for is asked again.

What the engine still cannot guarantee, and Docker Agent cannot fix from outside:

- A prompt published between Docker Agent's last check and the arrival of its next answer can take
  that answer (the window is the event's way through the stream, milliseconds). Because every
  answer of a joint decision is the same, this only matters when that prompt was never seen; the
  call that was meant is then asked again and a warning names both.
- Approving one call while another waits cannot be done safely at all, nor "always allow" or a
  safety mode for one of several; these need a call id in the resume request upstream.
- The step limit's answer leaves no event that names it; it is sent last.

## Model per chat

- `POST /api/sessions/:id/agent/:agent` accepts `"model": "<provider>/<name>"`
  (`pkg/api/types.go` `RunAgentRequest`). The override is applied before the user message is
  added and then **stays on the session** for later runs; an empty `model` does not reset it
  (`pkg/server/session_manager.go` `applyRunModelOverride`). **[source]**
- `model: "endpoint/other-model"` reached the mock as `"model": "other-model"`, and
  `GET /api/sessions/:id/models` then answered `current_model_ref: "endpoint/other-model"` with
  that entry marked `is_current`. **[run]**
- For an agent with `model: auto` the list holds only the custom refs the session used (no
  `is_default` entry); an agent with its own `models:` entry lists it with `is_default`.
  **[run]** (auto) / **[source]** (`pkg/runtime/modelcatalog/catalog.go` `DecorateModelChoices`)
- 422 when the runtime does not support model switching; 404 from `/models` before the session
  has run on this server. **[source]**

## Several providers (0.5 milestone 2)

- Two custom providers in `<config-dir>/config.yaml` (`local-a` with `token_key: DOCKER_AGENT_DESKTOP_KEY_LOCAL_A`,
  `local-b` without a key) plus a catalog key (`ANTHROPIC_API_KEY`) in the `--env-from-file` file
  load together; one session ran `model: "local-a/m1"`, then `"local-b/m2"`, then no model (the
  override stayed on `local-b/m2`), then `"local-a/m-default"`, with no restart in between: each
  request reached the right endpoint with the model name after the `/`, and only `local-a`'s
  requests carried `Authorization: Bearer <its key>`. A new session without an override ran on
  `DOCKER_AGENT_DEFAULT_MODEL`. **[run]** (`test/integration/providers.test.ts`)
- An `--env-from-file` file holding only an empty line (every key removed) does not stop the
  start. **[run]**

## Model per agent (0.5 milestone 3)

- A run `model` override on a team session applies to the agent the session runs (the root,
  `applyRunModelOverride` uses `CurrentAgentName`): with `[[delegate]]` and
  `model: "endpoint/mock-model-2"`, every request of the root carried `mock-model-2`, every
  request of the sub-agent `helper` (`model: auto`) carried `mock-model`, the
  `DOCKER_AGENT_DEFAULT_MODEL`. **[run]** (`test/integration/agent-models.test.ts`)

## Memory (0.5 milestone 4)

- `type: memory` (`pkg/tools/builtin/memory`): tools `add_memory`, `search_memories`,
  `get_memories`, `update_memory`, `delete_memory`; entries have an id, `created_at` (RFC 3339),
  the text and an optional category. One SQLite file per toolset (table `memories`), WAL mode,
  writes under an advisory lock on `memory.lock` next to the file (`flock` on Linux, `LockFileEx`
  on Windows; `pkg/memory/database/lock*.go`). **[source]**
- Without `path` the file is `<data dir>/memory/<config name>-<hash of the agent file's path>/memory.db`,
  and Docker Agent stages agent files in a new folder at every start, so the built-in agents must set
  `path`. **[source]**
- `path: ${env.DOCKER_AGENT_DESKTOP_MEMORY_DB}` expands from docker-agent's environment (`pkg/path` `ExpandPath`
  normalises `${env.X}` and calls `os.ExpandEnv`); an absolute result is used as given. With
  `DOCKER_AGENT_DESKTOP_MEMORY_DB` set by the helper, the file was created at that path. **[run]**
- `docker-agent debug config` (`docker-agent-desktop-bridge check-agent`) accepts the built-in files with the
  memory toolset and creates no memory file. **[run]**
- A file-level `permissions: { allow: [add_memory, update_memory] }` ran `add_memory` without an
  approval in the default mode and in `strict` ("Ask for everything"); `delete_memory`, not in the
  list, asked in the default mode. **[run]**
- An entry stored by a runtime of folder A was found by `search_memories` in a new chat of a
  runtime of folder B, after both were restarted. **[run]**
- Two runtimes adding at the same time on the same file lose nothing: five rounds of one
  `add_memory` in each runtime in parallel stored all ten (Linux), and 25 rounds stored all 50 on
  Windows (lab machine), twice. **[run]**
- `add_memory` makes the entry id from `time.Now().UnixNano()` (`pkg/tools/builtin/memory/memory.go`
  `handleAddMemory`), and docker-agent runs the calls of one model batch in parallel
  (`pkg/runtime/toolexec/dispatcher.go`). On Windows the clock has 100 ns steps: of five
  `add_memory` calls in one batch, one to three stored and the rest failed with
  `failed to add memory: constraint failed: UNIQUE constraint failed: memories.id (1555)`, returned
  to the model as a tool error (lab machine, three of three runs; Windows CI the same). On Linux all
  five stored. Two runtimes adding at the same instant can collide the same way: once in Windows
  CI (2026-12-04) one of ten cross-runtime adds failed. Nothing is lost silently: a failed call is
  an error result the model and the timeline see. `parallel_tool_calls` is a request option of a named model, not available for
  `model: auto`, and does not stop the dispatcher from running a batch in parallel. **[run]**
- `docker-agent-desktop-bridge memory` (Docker Agent's own reader, same lock) listed and deleted entries while two
  runtimes ran on the file; afterwards `search_memories` no longer found the deleted entry.
  **[run]** (all in `test/integration/memory.test.ts`)

## Todo list (0.5 milestone 5)

- `type: todo` (`pkg/tools/builtin/todo/todo.go`): `create_todo`, `create_todos`, `update_todos`
  return `{ …, all_todos: [...] }`, `list_todos` returns `{ todos: [...] }`; every result's meta is
  the whole list. Items are `{ id, description, status }` with status `pending`, `in-progress` or
  `completed`; ids are `todo_<n>`. `update_todos` with some unknown ids applies the others and
  lists the unknown ones in `not_found`; with only unknown ids it is an error result with
  `not_found` and no list. **[source]**, the last two also **[run]**
- All four tools are annotated read-only and ran without an approval in the default mode.
  **[run]**
- The list lives in memory of the toolset (one per agent unless `shared: true`); it is not
  stored. The tool calls and results are stored in the session, so the list derived from the
  reloaded history equals the live one. **[run]** (`test/integration/todos.test.ts`)

## Slash commands (0.5 milestone 6)

- `GET /api/agents` lists only the root agent's command names; `GET /api/agents/:id` returns every
  agent's `commands` with `description`, `instruction`, `agent`, `url` as written (a plain string
  becomes `{instruction}`; `${…}` is not expanded). **[run]**
- A command without `agent:` reaches the model exactly as typed (`/fix 12 main.go`): the HTTP
  server does not resolve it. **[run]**
- A command with `agent:` is resolved by the server (`pkg/server/session_manager.go`
  `applyAgentSwitchCommands`): it switches the session's current agent and sends the instruction
  with the arguments appended (`[[hello]] Review this: the diff`), or only the arguments when the
  command has no instruction. The switch lasts for later turns of the session, and the new
  agent's own non-agent commands again reach the model as typed; its replies are stored with its
  `agent_name`. The switch is kept in the runtime's memory only: after a restart of the runtime
  the session runs on the root agent again, and the stored session has no field for the current
  agent. **[run]** (`test/integration/commands.test.ts`)
- `ResolveCommand` (`pkg/runtime/commands.go`): arguments are tokenized (spaces, quotes group),
  `${…}` is JavaScript with `args` bound (`${args}` joins with commas, a missing `${args[N]}` is
  `undefined`), then `!tool(…)` calls run, then the rest is appended with a space unless the
  instruction matches `\$\{args[^}]*\}`. `url:` commands open a URL with `{{session_id}}`
  replaced. **[source]**

## Chat actions (0.5 milestone 7)

Checked in the v1.168.1 source and against the real binary with the mock model
(`test/integration/chat-actions.test.ts`):

- **Title.** There is no API route that makes a new title. `docker-agent debug title <agent file>
  <question>` runs the title generator (`pkg/sessiontitle`) once and prints the title on stdout; it
  takes `--model <provider/model>` and the global `--config-dir`, `--data-dir`, `--cache-dir` and
  `--env-from-file`. The request reaches the model with the title system prompt and the given
  text, also when the text starts with `-` (after `--`). `PATCH /api/sessions/:id/title`
  `{"title"}` stores a title.
- **Add a message without running.** `POST /api/sessions/:id/messages` with
  `{"agent_name":"","message":{"role":"user","content":"…"}}` appends the message to the stored
  session; `GET /api/sessions/:id` lists it at once, and the next run sends it to the model
  before the new message. While a turn runs the route answers 409 and stores nothing.
- **Delete several.** `POST /api/sessions/batch/delete` `{"session_ids":[…]}` answers
  `{"deleted_count","failed_count","failed_ids"}`, and the counts add up to the ids sent (the test
  sends an unknown id too and checks only that). Docker Agent treats every id in `failed_ids` as not
  deleted, and skips chats with a running turn itself without sending them.
- **Starred.** Upstream's `starred` flag can be set but is not returned by the session list, so
  Docker Agent keeps favourites (and tags) in its own `chats.json`.

## Usage of a chat (0.5 milestone 8)

Checked against the real binary with the mock model (`test/integration/usage.test.ts`; a lead
whose primary model answers 429, with a fallback, and a helper on a second model):

- **Stored per response.** `GET /api/sessions/:id` lists every model response as an assistant
  message with `agent_name`, `model` (`provider/model`, the model that answered: the fallback
  model, not the refused primary) and `usage` (`input_tokens`, `output_tokens`,
  `cached_input_tokens`, `cached_write_tokens`, `reasoning_tokens`). A sub-agent's messages are in
  the same flat list under its name. `cost` is only present when docker-agent priced the model.
- **Session counters are a snapshot.** The session's `input_tokens`/`output_tokens` equal the
  lead's latest `token_usage` snapshot, not the sum of all responses.
- **Live.** `token_usage` events come per session (lead and each sub-session) with
  `usage.last_message.Model`, `context_length` and `context_limit`; a model docker-agent knows
  no limit for reports `context_limit: 0`, and an unpriced model reports `cost: 0`. Docker Agent shows both
  as unknown. A 429 of the primary produces a `model_fallback` event and the fallback answers at
  once (429 is not retried).
- No event or route reports what the context is made of (old gap MET-005).

## Safety policies

Per-session mode, `PATCH /api/sessions/:id/safety-policy` with `{ "safety_policy": "<mode>" }`
(also allowed before the first run). Decision table (`pkg/runtime/toolexec/permissions.go`
`applyMode`), where "safe" is a read-only annotated tool or a shell command docker-agent's
classifier lists as safe:

| Mode | safe | destructive | unknown |
|---|---|---|---|
| `strict` | ask | ask | ask |
| `balanced` | allow | ask | ask |
| `restricted` | allow | deny (no prompt) | deny |
| `autonomous` | allow | allow | allow |
| `""` (never chosen; v0.2 behaviour) | allow only read-only annotated tools | ask | ask |

**[run]** with the mock (test/integration/composer.test.ts): `[[write]]` (`write_file`),
`[[shell]]` (`echo … > file`) and `[[read]]` (`read_file`) gave exactly: legacy ask/ask/allow,
strict ask/ask/ask, balanced ask/ask/allow, restricted deny/deny/allow, autonomous
allow/allow/allow. A denied call shows up as a tool result with an error, never as an approval
request.

- Setting a mode also sets `tools_approved` to `mode == autonomous`; setting `""` returns to the
  v0.2 behaviour (`tools_approved` false, `[[write]]` asks again). **[run]**
- An old chat that never chose a mode but has `tools_approved: true` (v0.2 auto-approve switch)
  behaves as `autonomous` (`Session.GetSafetyPolicy`). **[source]**
- Custom permission rules in the agent file win over the mode. Docker Agent's built-in agent files have
  `allow` and `deny` lists (memory, web search, look-only tools). **[source]**
- "Ask for everything" is `strict`.

## Steering and follow-up

- `POST /api/sessions/:id/steer` `{ "messages": [...] }` → 202. The messages are drained at the
  next step of the running turn, and also when the turn would stop, so the turn continues with
  them (`pkg/runtime/loop.go`). **[run]**: a steer sent during `[[slow3]]` appeared as a user
  message in a later model request of the same turn.
- `POST /api/sessions/:id/followup` → 202 `{ "status": "queued_streaming" | "queued_idle" |
  "duplicate" }`; optional `Idempotency-Key`. One follow-up starts a new turn after the current
  one, inside the same event stream, with its own `user_message` event. **[run]**
- 429 when a queue is full. **[source]**

## Attachments

- Messages carry `multi_content` parts. The HTTP server stores them as sent and does not read
  files. **[source]** (old project's notes, same tag)
- A `document` part with `source.inline_text` reached the model as a text part
  `<document-notes-txt-text-plain>…</document-…>`. **[run]**
- An `image_url` part with a `data:image/png;base64,…` URL reached the model only for an agent
  whose model declares `capabilities: { image: true }`; for the plain `endpoint/<model>` (unknown
  to models.dev) docker-agent removed the image and kept the text, with no event to the client
  (`pkg/runtime/strip_modalities.go`). **[run]** Catalog models are looked up in models.dev.
- Server request limit 32 MB by default (`--max-request-size`). **[source]**

## Forking a chat

- `POST /api/sessions/:id/fork` `{ "user_message_index": n }` creates a new session with the stored
  items before the n-th (0-based) user message, counting every stored user message including
  sub-sessions'; an index inside a sub-session or out of range is 400. The new title is
  "<title> (fork 1)", "(fork 2)", … **[run]**: a chat with three questions forked at index 1 kept
  the first question and its answer only (`test/integration/chats.test.ts`).

## Event stream

The run response is `text/event-stream` with lines `data: <json>` separated by blank lines; no
`event:` or `id:` lines. Each JSON object has a `type`. **[run]**

Order observed for a plain text reply **[run]**:
`hook_started`, `hook_finished`, `team_info`, `mcp_init_started`, `mcp_init_finished`,
`toolset_info`, `user_message`, `stream_started`, `agent_info`, `agent_choice` (several),
`session_title`, `message_added`, `token_usage`, `stream_stopped`.

| Need | Event | Fields |
|---|---|---|
| Text | `agent_choice` | `content` is a delta to append **[run]** |
| Reasoning | `agent_choice_reasoning` | `content` delta; `agent_choice_reasoning_reset` discards it |
| Tool call being written | `partial_tool_call` | `tool_call.function.arguments` deltas to concatenate |
| Tool call final | `tool_call` | |
| Tool call withdrawn | `tool_calls_retracted` | `tool_call_ids` |
| Tool output | `tool_call_output` (streaming), `tool_call_response` (final: `tool_call_id`, `response`) | |
| Approval needed | `tool_call_confirmation` | `tool_call`, `tool_definition`, `metadata` |
| Question to the user | `elicitation_request`, `elicitation_closed` | |
| Iteration limit | `max_iterations_reached` | answered through `/resume` |
| Error | `error` | `error`, `code` |
| Usage | `token_usage` | `usage.{input_tokens, output_tokens, context_length, context_limit, cost}` **[run]** |
| Title | `session_title` | `title` **[run]** |
| End | `stream_stopped` | `reason`, `finish_reason`; then the response body ends **[run]** |

- Sub-agents of a team emit their own `stream_started`/`stream_stopped` with their own
  `session_id`; the old project's reducer already handles this. **[source]**
- `token_usage.usage` is a running total for the session, not a per-message amount. **[source]**
- Title generation is a second model request per new chat. **[run]**
- Cancel: close the HTTP connection of the run request. Afterwards `status.streaming` is `false`. **[run]**
- Unknown event types must be ignored, never treated as an error.

## Agent files

- `docker-agent debug config <file>` loads and validates a file without a server and prints its
  canonical form; exit 1 with the error on stderr (with colour codes) for YAML errors ("value is
  not allowed in this context") and unknown fields ("unknown field \"descripton\""). It does not
  reject an unknown toolset type; neither does `serve api` at load time (the agent is listed and
  `GET /api/agents/<name>` answers 200). **[run]**

- The built-in files in `resources/agents/` load and run on this version. **[run]**
  `assistant` offers the filesystem tools, `shell`, the todo tools, `fetch` and (0.5) the memory
  tools; `team` reports the
  agents `root`, `coder`, `reviewer`, `researcher` and offers `transfer_task` to `root`.
- Toolset type names used: `filesystem`, `shell`, `todo`, `fetch`, `memory`. **[run]**
- `sub_agents: [name, ...]` on an agent makes it a team lead. **[run]**
- An agent file that does not parse does not stop the server: `GET /api/agents` leaves it out, and
  `GET /api/agents/<name>` answers with the load error (with terminal colour codes). **[run]**
- A sub-agent gets its delegated task in its system prompt; its only user message is
  "Please proceed.". **[run]**
- Model deltas are batched: 1,000 streamed chunks arrived as about 220 events. **[run]**
- After a cancelled turn, the next model request merges the consecutive user messages. **[run]**

## Doctor (0.5 milestone 9)

Checked in the source (`cmd/root/doctor.go` of the pinned checkout) and with the real binary
(`test/integration/doctor.test.ts`, `bridge/doctor_test.go`):

- `docker-agent doctor [--json] [--env-from-file <file>] [<agent file>]` reports which providers have
  a key, whether Docker Model Runner answers (`docker model status`), which model "auto" picks and,
  with an agent file, which keys and tools that agent needs.
- Key values are never printed, only "found" with where it came from (for example `env-file`).
- With issues it exits 1, lists them under "Issues" on stdout and writes `Error: N issue(s) found`
  on stderr. Without issues it exits 0.
- `--env-from-file` refuses a relative path containing `..`; Docker Agent passes an absolute path.
  `--config-dir` decides where the user configuration is read, as for `serve`.
- docker-agent writes its log (`runtime.log`) only with `--debug` in full; Docker Agent runs it without, so
  the file holds start messages, warnings and crashes.

## MCP servers (0.5 milestone 11)

Checked in the source (`cmd/root/debug.go`, `debug_oauth.go`, `pkg/tools/mcp/keyringstore`) and
with the real binary (`test/integration/mcp.test.ts`, the MCP fixture `test/integration/mcp-server.ts`
as a local stdio server):

- `debug toolsets --json <file>` loads the team, starts every toolset and prints
  `[{"agent","tools":[{"name","category","description","parameters","annotations",…}]}]`; MCP
  tools have `category: "mcp"`. A remote server that cannot be reached is left out silently.
- A toolset with `name: fixture` prefixes its tools: `fixture_echo`. Without a name the tools keep
  their own names. The `tools:` filter takes the prefixed names: `tools: ["echo"]` on a named
  toolset leaves no tool, `tools: ["filt_echo"]` keeps one.
- `headers` belong under `remote:`; at the toolset level docker-agent rejects them ("headers can
  only be used with type 'openapi', 'a2a' or 'fetch'").
- `GET /api/agents/:id` returns the toolsets with their `env` and `remote.headers` values; Docker Agent
  shows only the names.
- A destructive MCP tool (`destructiveHint`) asks for approval in a chat like a built-in tool;
  read-only ones (`readOnlyHint`) run without asking in the default mode.
- `debug oauth list --json` prints `resource_url`, `expires_at`, `expired`, `has_refresh_token`,
  `scope` and a shortened `access_token`; `debug oauth remove <url>` of an unknown address exits 0;
  `debug oauth login <file> <server>` opens the browser itself. Sign-ins live in
  `<config dir>/mcp-oauth-tokens.enc`; its key is in the system keyring (`docker-agent-oauth`), or
  in `<config dir>/mcp-oauth-keyring` when there is none. Opening the keyring on a Linux desktop can
  start KWallet or GNOME Keyring and show a dialog (seen with KWallet on the test display), so Docker Agent
  lists sign-ins only on request.
- There is no way to restart one MCP server (old gap MCP-013): restarting the runtime restarts them.

## Skills (0.5 milestone 12)

Checked in the source (`cmd/root/debug.go`, `pkg/skills/local.go`, `frontmatter.go`,
`pkg/teamloader/teamloader.go`, `pkg/config/latest/types.go`) and with the real binary
(`test/integration/skills.test.ts`, Linux GUI and the Windows lab machine):

- `debug skills --json <file>` prints `[{"agent","skills":[{"name","description","forked","path"}]}]`;
  `path` is missing for an inline skill. Skills are loaded from the working folder of the process
  (or `--working-dir`), so Docker Agent runs it in the chat folder.
- An agent uses skills only with `skills:` in its file: `true` (local), or a list of sources
  (`local`, http(s) addresses), name filters and inline skills (`name`, `description`,
  `instructions`, …). The resolved config (GET /api/agents/:id) gives `false`, `true` or that list.
- Local skills: `~/.codex/skills` and `~/.agents/skills` (any depth), `~/.claude/skills` (one
  level), `<folder>/.claude/skills` (one level), and `.github/skills` and `.agents/skills` (one
  level) of the folder and each parent up to the home folder (or up to the Git root outside it);
  later ones win for the same name. Hidden folders and (one level) links are skipped. The home
  folder is `os.UserHomeDir()`: `HOME`, or `USERPROFILE` on Windows. Remote skills are cached under
  `<cache dir>/skills`.
- SKILL.md must start with `---`; keys split at the first `": "` (a value may contain `:`),
  indented lines continue a key, surrounding quotes are removed; CR LF is accepted. Without a
  description the skill is ignored; without a name the folder name is used.
- A skill created while the runtime runs is found by the next chat without a restart; the model
  reads it with `read_skill` (`{"name"}`; returns the body), `read_skill_file` or, for
  `context: fork`, `run_skill`. These are ordinary tool calls (category `skills`), read-only.
- v1.168.1, checked 2026-12-10 (`test/integration/skill-folder.test.ts`): for a local skill folder
  with reference files the agent is offered only `read_skill`; `read_skill_file` is not offered and
  a call to it fails with "not available". The model reads the references with the file tools at
  `<folder>/.agents/skills/<name>/…`. **[run]**

## Activity view (0.5 milestone 13)

Checked with the real binary on the `[[activity]]` scenario (`test/integration/activity.test.ts`,
mock model) and in the source:

- Live `agent_choice` events carry `message_id` for every assistant message of the root session,
  and history stores the same id (4 of 4 in the run): the key `m:<messageId>` is the same live and
  after "Reload history".
- The stored history of a team chat contains the sub-agent's messages after the `transfer_task`
  call, with `agent_name` = the sub-agent ("helper") and no separate session in Docker Agent's history
  items; live, they arrive under the child session id. Live and history agree on the order.
- `created_at` is stored to the second (`…:12Z`, no fraction) and is the time the message was
  added to the session; the live arrival times are milliseconds a few hundred ms later. Durations
  are therefore only computed from two times of the same kind (both live or both stored).
- A parallel batch: locally all `tool_call` events came before any `tool_call_response`, but on
  a CI runner (0.7.0) a response came before the batch's last `tool_call`: the interleaving depends
  on timing, and Docker Agent does not rely on it. The calls do not come in the model's order (seen: list_directory, read_file, search_files_content for a batch
  sent as read_file, search_files_content, list_directory).
- An unknown tool name: no `tool_call` event, only a `tool_call_response` with an error; Docker Agent's item
  is a `tool` item with status `error`.
- `transfer_task` to a sub-agent ran without asking in the default permission mode; `edit_file`,
  `write_file` and `shell` asked.
- **A failing shell command is not an error result.** `shell` returns a normal result with
  `is_error: false` whose text starts with `Error executing command: exit status N` (or `Command
  timed out after …`, `Command cancelled`), possibly after a `[shell-hint] …` paragraph
  (`pkg/tools/builtin/shell/shell.go` `formatCommandOutput`). The activity view counts such a
  result as failed.

## Instruction files of the built-in agents (0.5 milestone 14)

**[run]** with the real binary (`test/integration/openui.test.ts`, mock model) and in the source
(`pkg/config/config.go` `resolveInstructionFiles`, `readInstructionFiles`;
`pkg/config/sources/sources.go` `resolveDirectory`):

- A staged folder with `assistant.yaml`, `team.yaml` and a sub-folder `_desktop/` lists exactly the
  two agents: the sub-folder is not read as agents.
- `instruction_file: [_desktop/<role>.md, _desktop/openui-lang.md, _desktop/presentation.md]` is resolved at
  load time against the folder of the YAML file; the files reach the model as one system message,
  joined by a blank line, in the listed order (checked for `assistant/root` and `team/root`).
- An empty file in the list is accepted (instructions off: `openui-lang.md` empty, the two-line
  plain policy in `presentation.md`); the model then gets the role text and the plain policy only.
- Source only (not run): `instruction` and `instruction_file` on one agent is an error ("mutually exclusive"); a path
  outside the folder (absolute, `..`, a symlink escaping it) is an error.
- `docker-agent-desktop-bridge check-agent` (`docker-agent debug config`) resolves `instruction_file` next to the
  checked file: with `_desktop/` beside it the built-in `assistant.yaml` passes, without it the check
  fails with `reading instruction_file "_desktop/assistant.md": …`. Docker Agent therefore writes `_desktop/` into
  `DOCKER_AGENT_DESKTOP_HOME/agent-check/` before every check.
- Instructions are read when the runtime loads the agents: changing them needs a runtime restart.

## ChatGPT account sign-in (0.7 milestone 15)

Read on 2026-12-04 in the pinned source; the **[run]** lines were observed the same day with the
pinned Linux binary, `docker-agent-desktop-bridge chatgpt` and a fake auth server plus mock Codex backend
(`test/integration/chatgpt.test.ts`).

- A `chatgpt-auth.json` written by `docker-agent-desktop-bridge chatgpt login` into `--config-dir` is used by an
  already running `serve api`: no restart. The request goes to `<base_url>/responses` with
  `Authorization: Bearer <access token>`, `chatgpt-account-id` from the token's claims and
  `originator: codex_cli_rs`. An agent file can point a `provider: chatgpt` model at another
  `base_url`. **[run]**
- With the file removed, the next run is refused before it starts (HTTP error on the stream:
  "failed to get models: chatgpt provider: not signed in with a ChatGPT account; sign in with
  `docker agent setup` …"). **[run]**
- `docker-agent doctor --json --config-dir <dir>` with such a file reports `chatgpt` as
  `found: true`, `source: "chatgpt-login"` and prints no token; without the file `found: false`.
  **[run]**
- Not run: the token refresh against the real auth.openai.com (needs a real account).
- **The catalog default `gpt-5.6` is refused for a ChatGPT account.** Seen by the user on
  2026-12-04 with a real sign-in in 0.7.1: `HTTP 400: The 'gpt-5.6' model is not supported when
  using Codex with a ChatGPT account. (model_error)`. Upstream's provider docs call `gpt-5.6` an
  alias of `gpt-5.6-sol`, but the backend does not accept it. Which models an account may use is
  listed by the Codex backend itself: `GET https://chatgpt.com/backend-api/codex/models?client_version=<x.y.z>`
  answers `{"models":[{"slug","display_name","visibility":"list|hide|none","priority",…}]}`
  (read in openai/codex `codex-rs/codex-api/src/endpoint/models.rs`, `protocol/src/openai_models.rs`
  and `models-manager/src/manager.rs`, which sorts by `priority` and shows `visibility: list`).
  **[source]** (Codex CLI). docker-agent does not use this list.
- **[run]** by the user on 2026-12-04 with a real Plus sign-in and `docker-agent-desktop-bridge chatgpt models`
  (`client_version=0.174.0`): HTTP 200. In Codex's order, the backend listed `gpt-6.2-sol`,
  `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` and
  `gpt-5.6-luna`. Neither `gpt-5.6` nor `gpt-5.6-sol` is on the list, so docker-agent's catalog
  is behind the backend.

- The catalog entry `chatgpt` (`pkg/model/provider/catalog/providers.json`): `base_url`
  `https://chatgpt.com/backend-api/codex`, `default_model` `gpt-5.6`, token variable
  `CHATGPT_OAUTH_TOKEN`, Responses API. **[source]**
- The login lives in `<config dir>/chatgpt-auth.json` (`pkg/chatgpt/chatgpt.go`, owner-only,
  fields `access_token`, `refresh_token`, `id_token`, `account_id`, `email`, `plan`,
  `expires_at`, `last_refresh`). The config dir follows `--config-dir`
  (`pkg/paths/paths.go` `GetConfigDir`). **[source]**
- The default environment chain always ends with a `chatgpt-login` source that serves
  `CHATGPT_OAUTH_TOKEN` from that file and refreshes it when it expires within 5 minutes
  (`pkg/environment/default.go`, `pkg/environment/chatgpt.go`, `pkg/chatgpt/token.go`). An
  earlier source (OS environment, env file) wins. **[source]**
- The only code that creates the file is `chatgpt.Login`, called only by the interactive
  `docker-agent setup`, which exits with an error when stdin or stdout is not a terminal
  (`cmd/root/setup.go`). There is no `debug` sub-command for it. **[source]**
- The sign-in imitates Codex CLI: public client id `app_EMoamEEZ73f0CkXaXp7hrann`, issuer
  `https://auth.openai.com`, fixed callback `127.0.0.1:1455/auth/callback`, request header
  `originator: codex_cli_rs` (`pkg/chatgpt/chatgpt.go`, `login.go`). **[source]**
- A Claude subscription is reachable only through the Claude Code harness (`harness:` in an agent
  file), which starts the official `claude` CLI with `--dangerously-skip-permissions`
  (`docker-agent setup` text). **[source]**

## Builder tools (0.8 milestone 16)

Checked with the pinned binary on Linux (`.work/fact16`, `.work/fact17`) and in the source:

- A `type: mcp` toolset's `command` is **not** expanded: `command: ${env.X}` is passed as typed
  and the server does not start (`debug toolsets --json` lists no tools; `debug config` prints the
  text unchanged). Only `env` values are expanded (`pkg/tools/mcp/mcp.go` `createToolSet`). **[run]**
- A bare command name is looked up on the `PATH` of docker-agent's own environment: with a
  folder holding `factnode` prepended to `PATH`, `command: factnode` started the server and its
  four tools were listed. **[run]** So Docker Agent puts a copy of its helper named `docker-agent-desktop-mcp` on that
  `PATH` and agent files say `command: docker-agent-desktop-mcp`.
- A local MCP server inherits docker-agent's whole environment plus the toolset's `env`
  (`mergeChildEnv` = `os.Environ()` + configured), and runs in the toolset's `working_dir` or else
  the runtime's `--working-dir` (`workingdir.Resolve`). **[source]**
- `defer: true` on a toolset replaces its tools with `search_tool` and `add_tool` (category
  `deferred`); the model searches by name or description and activates a tool by name
  (`pkg/tools/builtin/deferred`). `defer` may also be a list of tool names. **[run]** for the
  listing; activation **[source]**.
- `sessions.db`: table `sessions` (`id`, `created_at`, `title`, `working_dir`, `parent_id`, …) and
  `session_items` (`session_id`, `position`, `item_type` = `message` for messages, `agent_name`,
  `message_json` with `role`, `content`, `tool_calls`, `tool_call_id`, `created_at`). Read with
  SQLite read-only (`mode=ro`) while the runtime runs. **[run]**

## Browser and computer use (0.8 milestone 18)

Checked on Linux (Debian 13) with the pinned programs (`.work/fact18`, the integration test
`test/integration/computer-use.test.ts`) and in the source of docker-agent v1.168.1:

- **agent-browser v0.45.0** (`agent-browser mcp`, stdio): 33 tools in the default profile, all
  named `agent_browser_*` (`open`, `snapshot`, `click`, `fill`, `type`, `press`, `read`,
  `get_text`, `get_url`, `get_title`, `screenshot`, `tab_list`, `close`, …). `mcp` takes no
  `--session` flag; the session comes from `AGENT_BROWSER_SESSION` (each tool also accepts an
  optional `session` argument). **[run]**
- `agent-browser install` puts Chrome for Testing into `$HOME/.agent-browser/browsers/chrome-<version>/`
  (on Linux the program is `chrome`); with `HOME` pointed under `DOCKER_AGENT_DESKTOP_HOME/engine/browser` nothing
  goes into the user's home folder, Chrome's own `~/.config` and `~/.cache` included.
  `AGENT_BROWSER_EXECUTABLE_PATH` names the Chrome to start. Without `AGENT_BROWSER_PROFILE` each
  session gets a temporary profile. **[run]** (Windows: the folder layout is checked on the lab
  machine.)
- The CLI snapshot lists interactive elements as `button "Change it" [ref=e1]`; actions take
  `@e1`. `agent_browser_close` ends the daemon and Chrome of the session;
  `AGENT_BROWSER_IDLE_TIMEOUT_MS` makes an idle daemon end itself. **[run]**
- The program does not contain its skills (`skills get core` reports "Skills directory not found");
  the `core` skill is `skill-data/core/SKILL.md` in its repository (Apache-2.0). **[run]**
- `agent_browser_read` with `url` fetches that address over HTTP without opening it;
  `agent_browser_screenshot` with `path` writes the image there. A screenshot also comes back as
  MCP image content. **[run]** (tool schemas)
- **agent-desktop v1.4.0** (`agent-desktop mcp`, stdio): 75 tools named `desktop_*`. Refs are
  qualified with the snapshot id (`@<snapshot id>:e1`), so a call must use a ref from the latest
  snapshot. `AGENT_DESKTOP_HOME` moves its state folder. The Linux archive holds
  `agent-desktop` and `agent-desktop-linux-clipboard-owner`. `skills get desktop` and
  `skills get platform` (also the `desktop_skills_get` tool) return its own guides as JSON.
  **[run]**
- agent-desktop works on Debian 13 (below its stated Ubuntu 24.04) over AT-SPI on X11. It needs a
  window manager: on a bare Xvfb it reports "native window type could not be proven"; with
  openbox the snapshot of a GTK window lists its button, and `desktop_click` on the ref presses it.
  **[run]** `status` reports `permissions.accessibility.state` (`granted` on a normal session).
- **docker-agent installs a missing MCP command by itself** (`pkg/toolinstall`): when `command` is
  not on `PATH` it downloads the package of that name from the aqua registry (printing
  "Installing agent-desktop (vercel-labs/agent-desktop@v1.4.0)") into `DOCKER_AGENT_TOOLS_DIR`,
  by default `~/.cagent/tools`. `DOCKER_AGENT_AUTO_INSTALL=false` turns it off. **[run]** Docker Agent
  puts its pinned programs on `PATH` first and sets `DOCKER_AGENT_TOOLS_DIR` under
  `DOCKER_AGENT_DESKTOP_HOME/engine/tools`, so nothing is written to the user's home folder.
- A toolset's `version: "false"` turns that auto-install off for one toolset: with the program
  missing from `PATH`, nothing was downloaded and no `.cagent` folder was made. **[run]** Docker Agent's
  built-in entries carry it, so only the pinned copies run.
- A toolset's `name` is **not** only a label: docker-agent puts it in front of every tool of the
  toolset (`name: browser` turned `agent_browser_open` into `browser_agent_browser_open`;
  `tools.WithName`). Docker Agent's entries have no `name`, so the allow and deny lists match. **[run]**
- `search_tool` (deferred tools) scores a fuzzy subsequence of the whole query against
  `name + " " + description` (`pkg/tools/builtin/deferred`): "desktop_snapshot" found 10 tools,
  "list apps running windows list-apps skills_get" found none. `add_tool` with an exact name
  works without a search. **[run]** with the dev model, **[source]**.
- Models fill optional arguments: the dev model sent `"path": null`, `"allowedDomains": []`,
  `"restore": "false"`, `"session": "default"`, `"app": ""`. docker-agent matches a null value as
  the text `<nil>` (`fmt.Sprintf("%v")`), so a deny rule `path=*` refused a plain screenshot; Docker Agent's
  rules use `[^<]*` (a value not starting with `<`). agent-browser rejects `allowedDomains: []`
  and `modifiers: []`, and fails every later `open` of a session that was opened with a restore
  setting. **[run]**
- MCP image content reaches the `tool_call_response` event as `result.images`
  (`[{data, mimeType}]`, base64; `pkg/tools/tools.go`); only docker-agent's own TUI drops it
  (`WithoutPayload`). **[source]**
- Permission patterns (`pkg/permissions/permissions.go`): deny is checked first, then allow, then
  ask; a pattern may add `:arg=glob` conditions, but cannot say that an argument is absent. A
  deny rule such as `agent_browser_read:url=[^<]*` therefore refuses only the calls that carry the
  argument with a value, while `agent_browser_read` alone in `allow` runs without asking. **[source]**, and
  **[run]** in the integration test. Deferred tools added with `add_tool` keep their names, so
  `allow` and `deny` apply to them. **[run]**
- Inline skills (`skills: [local, {name, description, instructions}]`) are listed by
  `debug skills --json` without `path`, for each member that names them. **[run]**

## SearXNG (0.8 milestone 19)

Checked against SearXNG from its official repository (commit `44427d4`, 2026-12-03), run on
`127.0.0.1` from `.work/searxng-src` with `use_default_settings: true`:

- `GET <url>/search?q=…&format=json` answers 200 with a JSON object: `query`, `results`,
  `answers`, `corrections`, `infoboxes`, `suggestions`, `unresponsive_engines`. Each result has
  `title`, `url`, `content` (the snippet), `engine`, `engines` (all engines that found it),
  `publishedDate` (often null), `category` and more. An answer is an object `{answer, url,
  engine}`. A query returned about 25 results on page 1. **[run]** The trimmed answer is
  `bridge/testdata/searxng.json`; its infobox (`{infobox, id, content, urls[{title, url}],
  engine}`) follows SearXNG's documented shape, because the default engines returned none.
- With `search.formats` lacking `json` (the default is `[html]`), the same request answers
  **403 Forbidden** with an HTML page. **[run]**
- `categories`, `time_range` (day, week, month, year), `language` and `pageno` are query
  parameters. **[run]**
- With the limiter off, SearXNG logs "X-Forwarded-For nor X-Real-IP header is set!" for direct
  requests and still answers. Docker Agent does not set these headers. **[run]**

## Shell and deny rules (0.8 milestone 25)

Checked on 2026-12-04 in the pinned source and with the real runtime
(an integration test of the 0.8 cycle, since removed with Canvas):

- On Linux the `shell` tool runs `$SHELL`, else `/bin/sh` (`pkg/shellpath/shellpath.go`
  `DetectUnixShell`), and its description names it: with `SHELL=/bin/sh` the model received
  "Executes the given shell command with sh on Linux." A user whose login shell is fish therefore
  got fish, and models write POSIX commands; Docker Agent sets `SHELL` for the runtime (architecture
  section 6). **[run]**
- A rule `tool:arg=glob` in `permissions.deny` refuses the call before any approval card, with the
  result text "Tool '<name>' is denied by permissions configuration." and an error flag; deny is
  checked before allow. **[run]**
- The glob (`pkg/permissions/permissions.go` `matchGlob`) is case-insensitive, and `*` and `?` also
  match `/`, `\` and line breaks; a pattern that ends in `*` with no other glob character is a plain
  prefix match. **[source]** **[run]**

## Sub-agent transfers (0.8 milestone 26)

**[run]** (0.8 cycle) and source in `pkg/runtime` of the pinned tag:
a `transfer_task` starts a fresh session for the sub-agent. Its system text ends with "You are a
member of a team of agents…" and the `<task>` and `<expected_output>`; its only user message is
"Please proceed." (it does not see the parent's conversation). It uses its own agent's toolsets and
inherits the parent's approvals and permissions. Delegation depth is capped at 10 and cycles are
refused. Several `transfer_task` calls in one batch run in parallel, and `stream_started` of a
sub-session carries no parent session id: Docker Agent matches it to the running `transfer_task` call that
names its agent.

- **Two delegates that wait for approval at once get mixed up.** **[run]** v1.168.1 and v1.171.0, 12 of 12 runs
  stuck, 11 of 12 with the wrong call run: two parallel `transfer_task` calls whose sub-agents each called
  `write_file`; one was approved, the other one ran, and the second prompt stayed open. The confirmation lock is per
  dispatcher (`pkg/runtime/toolexec/confirm.go`), the resume channel is one per runtime (`runtime.go`
  `resumeChan`), and neither the event nor the resume names the call. The built-in agents therefore start one delegate
  at a time, except read-only ones.
- `readonly: true` on an agent also removes `fetch` (it is not marked read-only). **[run]**

## Windows

- Release assets include `docker-agent-windows-amd64.exe` (raw binary, about 140 MB). There is no
  checksum file among the assets; the digest comes from the GitHub release API. **[source]**
- The shell tool uses `pwsh.exe`, then `powershell.exe`, then `cmd.exe`
  (`pkg/shellpath/shellpath.go:51`). Agent instructions must not assume bash. **[source]**
- The child process tree of the shell tool is killed through a Job Object. **[source]**

## Bumping the pin

The pin changes only by a deliberate change in this repository, never by itself (there is no
update check and no CI). To move to a new tag:

1. `node scripts/fetch-runtime.mjs --tag <tag> --write-lock` — downloads the Linux binary into
   `.work/runtime/<tag>/` and writes `src/runtime.lock.json` with both assets (names, URLs, sizes
   and SHA-256 digests from the GitHub release API). The pin itself is `src/runtime.lock.json`.
2. `node scripts/verify-facts.mjs` — re-checks every **[run]** fact of this file against the new
   binary (server facts directly, the rest through the integration suites). For each failure, read
   the source at the new tag, correct the fact (with its new evidence) and the code that relies on
   it.
3. Check out the upstream repository at the tag and run
   `node scripts/sync-sdk.mjs <checkout> <tag>` — copies `sdk/typescript/src/generated/*.ts` (not
   `toolArgs.ts`) into `src/sdk/generated/`, updates `PROVENANCE.json`, regenerates
   `src/client/known-types.generated.ts`. Add a new upstream module to `src/sdk/index.ts` by hand.
   Point "Pinned version" at the top of this file and the source paths at the new checkout.
4. `npm run typecheck`, `npm test`, `go vet ./... && go test ./...` in `bridge/`, the integration
   suites, `npm run build`; then release as usual. Every installed copy downloads the new binary
   (140–162 MB) on its next start.
