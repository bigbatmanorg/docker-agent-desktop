# Architecture

Docker Agent (this repository: `docker-agent-desktop`) is a desktop window around the official
`docker-agent` engine. The engine does all agent work: models, tools, sessions, skills, MCP, hooks.
The app starts it, talks to its HTTP API through a small helper, and shows chats, approvals,
history and settings. Linux x86_64 and Windows x86_64 only.

Engine facts this design relies on are in `docs/DOCKER-AGENT-FACTS.md`. The two feature
specifications still in force are `docs/ACTIVITY-VIEW.md` and `docs/GENERATIVE-UI.md`.

## Processes

```
docker-agent-desktop (Neutralino host + webview)        one per window
  └─ docker-agent-desktop-bridge serve (Go helper)      one per folder in use; dies with the window
       └─ docker-agent serve api --working-dir <folder> started by its helper; dies with it
```

- One engine per folder, because the engine takes `AGENTS.md`, the session database and the agent
  folder per process.
- The webview cannot call the engine directly (it answers 403 to requests with an `Origin`), so the
  helper proxies the engine's API on `127.0.0.1` with a per-start bearer token.
- Background service (opt-in setting "Run agents in the background service"): the folder's helper
  runs as `docker-agent-desktop-bridge serve-managed`, started detached by `managed-launch`
  (Linux: its own `systemd-run --user --scope` and session; Windows: a detached process group). It
  owns runs independently of the window: closing the window only detaches, reopening attaches and
  replays the run's journal once. The window finds it through `managed-endpoint.json` (0600) beside
  the session database. Details and states: `README.md`, "Background service".
- Each session database has one owner: windows take a shared lock, the service an exclusive one
  (`sessions.db.owner.lock`), so a window and a service never run two engines on one database.

## The helper (`bridge/`)

One Go binary, standard library plus `golang.org/x/sys`. Every stdout line is one ASCII JSON object.
Its subcommands are listed at the top of `bridge/main.go`. Main groups:

- `serve`, `serve-managed`, `managed-launch`, `managed-stop`: run and proxy the engine; the managed
  run ledger and journals are in `bridge/managed/`.
- `fetch`, `write-private`, `copy-self`, `browser-install`: verified downloads, 0600 files, the MCP
  copy of itself, Chrome for Testing for browser use.
- `open`, `git`, `check-agent`, `list-models`, `memory`, `title`, `doctor`, `aliases`, `toolsets`,
  `skills`, `oauth`, `chatgpt`, `search-test`: one-shot requests from the window.
- `update-check`, `update-start`: the update check against this repository's latest GitHub release,
  and starting the installed installer detached for an update (`docs/DISTRIBUTION-PLAN.md`). A
  background service started with `updateHome` also runs the daily check.
- MCP servers and hooks the engine starts through a copy named `docker-agent-desktop-mcp` on its
  `PATH`: `agent-tools` (the builder agent), `web-search` (SearXNG), `instructions` (turn_start
  hook), `instruction-tools`.

## Data

`DOCKER_AGENT_DESKTOP_HOME`, default `~/.docker-agent-desktop` (`%USERPROFILE%\.docker-agent-desktop`):

```
settings.json            window settings (providers, theme, workspace folders, switches)
.env                     provider keys, 0600 (Windows: the profile's ACL)
engine/config|data|cache the engine's own config folder (unless the CLI configuration is used)
memory/memory.db         shared memory of the built-in agents
runtime/<tool>-<version> pinned engine, agent-browser, agent-desktop (SHA-256 checked)
bin/                     extracted helper and its MCP copy, named by content hash
agents/                  the user's global agents
projects/<key>/          per folder: sessions.db, chats.json, instructions.json, runtime.log,
                         managed-runs/ and managed-endpoint.json (background service)
update-check.json        last update check (schema 1); update-check.lock while a service checks
updates/                 the installer copy and update.log of the last in-app update
```

The app itself is installed by `installers/install.sh` (`~/.local/opt/docker-agent-desktop`) or
`installers/install.ps1` (`%LOCALAPPDATA%\Programs\Docker Agent Desktop`), which also update, uninstall
and purge. Each install folder holds `install-info.json`, its own installer and the app log.

A folder may hold `docker-agent.yaml`/`.yml`/`.hcl` (native project configuration, loaded in place
after a trust prompt) and `.docker-agent-desktop/` (project agents and the app's project rules).
The app never writes `~/.config/cagent`; with "Use the Docker Agent CLI configuration" on it hands
that folder to the engine read-only.

## Agents

Without a native configuration the folder runs the built-in agents in `resources/agents/`
(`assistant`, `team`, `builder`), staged with `_desktop/` instruction files and the user's and the
project's agents (a later layer wins). Instruction files come in four layers (Everywhere, Docker
Agent everywhere, this repository's `AGENTS.md`, Docker Agent in this project), resolved at every
runtime start and passed to the agents on each turn by the `instructions` hook.

## Frontend (`src/`)

- `platform/`: the only code that calls Neutralino (files, processes, dialogs, paths).
- `provision/`: helper extraction and pinned downloads (`runtime.lock.json`, `tools.lock.json`).
- `runtime/`: supervisor of a folder's helper and engine, managed supervisor, native source
  selection, providers, instructions, builder, memory, skills.
- `client/`: the engine API and SSE stream, the turn reducer, managed run transport.
- `platform/window.ts` and `ui/TitleBar.tsx`: the window is frameless; the app draws its own title
  bar and resize grips (per-platform details in `window.ts`).
- `stores/`: zustand state; `ui/`: React screens; `openui/`: the OpenUI component library;
  `sdk/`: types generated from the pinned engine (do not edit).

## Security rules

- Everything listens on `127.0.0.1` only, with a token per start.
- Provider keys live only in `.env`; logs and tool output are redacted.
- A native configuration runs hooks and MCP commands, so it is loaded only after the user trusts
  that file (SHA-256 per folder); a changed file asks again.
- Tool calls follow the chat's permission mode; nothing is approved automatically except what the
  built-in agents' `allow` lists name (memory, web search, look-only tools).
- Install and update only from this repository's GitHub releases over HTTPS, each archive checked
  against the release's `SHA256SUMS`; the app installs an update only after the user presses
  **Update and restart**. No telemetry: the helper sets `TELEMETRY_ENABLED=false`.
- OpenUI blocks in chat render only registered components, with no tool provider.
