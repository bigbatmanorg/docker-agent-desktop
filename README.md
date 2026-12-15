# Docker Agent Desktop

A local desktop app for the upstream [Docker Agent](https://github.com/docker/docker-agent) engine. It is
shown as **Docker Agent**. It runs the pinned engine (v1.168.1, SHA-256 checked on download) on your own
computer; it does not replace or change the `docker-agent` CLI. Linux x86_64 and Windows x86_64.
MIT licence (`LICENSE`); third-party licences are in `THIRD_PARTY_NOTICES.md` inside each package.

## Install

Linux (no root needed):

```sh
curl -fsSL https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.sh | sh
```

Installs to `~/.local/opt/docker-agent-desktop`, with the launcher `~/.local/bin/docker-agent-desktop`
and a "Docker Agent" menu entry. Start it from the menu, or `docker-agent-desktop <folder>`.

Windows (PowerShell, no administrator rights needed):

```powershell
irm https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.ps1 | iex
```

Installs to `%LOCALAPPDATA%\Programs\Docker Agent Desktop`, with a "Docker Agent" Start-menu shortcut and
an entry in Settings → Apps. Needs the Microsoft Edge WebView2 Runtime (part of Windows 10 and 11).

The installer downloads the release's archive and its `SHA256SUMS` from this repository's GitHub release
over HTTPS and refuses an archive whose checksum does not match. Releases are not signed with a separate
key: you trust this repository and GitHub. To install a given version, download `install.sh` or
`install.ps1` from that release, or pass `--version 1.2.3` (Windows: `-Version 1.2.3`). To install
without the network, put the release's archive, `SHA256SUMS` and installer in one folder and run the
installer from there.

## Update

The app checks this repository's latest GitHub release at start, or once a day from the background
service when that runs. When a newer version exists it shows **Docker Agent x.y.z is available** in the
sidebar. **Update and restart** downloads and checks the new version, closes the window, replaces the app
and starts it again; settings, keys and chats are kept. Nothing is installed without your click. About →
**Check for updates** switches the check off; **Check now** checks at once.

From a terminal (close the app first): `docker-agent-desktop --update` on Linux, or run the install
command again on either system.

## Uninstall

- Linux: `docker-agent-desktop --uninstall`. Windows: Settings → Apps → Docker Agent → Uninstall, or
  `& ([scriptblock]::Create((irm https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.ps1))) -Uninstall`.
  This removes the app and keeps your settings, keys and chats.
- To remove everything, data included: `docker-agent-desktop --purge` (Windows: the command above with
  `-Purge`). It lists what it deletes and asks you to type `delete` (`--yes` / `-Yes` skips the question).

## First start

1. The first start downloads the engine (140–160 MB, checksum-checked) and asks for a model provider. For an
   OpenAI-compatible server such as a LiteLLM gateway, choose **Custom endpoint**, enter the base URL
   (for example `http://gateway.example.test:4000/v1`) and key, press **Test** to list its models,
   pick a default model, **Save**. The key is stored only in `~/.docker-agent-desktop/.env` (0600).
   If you already use the `docker-agent` CLI, you can instead switch on **Use the Docker Agent CLI
   configuration** in Settings; the app then reads it and writes nothing there.
2. **New chat**: choose the folder (or add one with **Choose a folder…**), the agent and the model, and
   type the first message. Agents ask before changing files or running commands. Star a chat to list it
   under **Starred**; Agents, Settings, Runs and About are the buttons at the bottom of the left panel.
3. A folder with its own `docker-agent.yaml` (`.yml`, `.hcl`) runs that configuration in place, after
   you trust it; Docker Agent asks again when the file changes. Otherwise the bundled agents are used.

## In the terminal too

The app and the command line use one docker-agent. If you have none, the app installs it as Docker's
`agent` plugin (`~/.docker/cli-plugins/docker-agent`), on Linux also as `~/.local/bin/docker-agent`, and
copies your providers, keys, default model and agents to `~/.config/cagent`. In a project folder:

```bash
docker agent run team
```

Without Docker, use `docker-agent run team`. An installed docker-agent is used when it is the version this
app needs or a later 1.x, and is never replaced otherwise. Entries you wrote in `~/.config/cagent`
yourself are never changed. Settings → **Set up the command line too** turns this off.

## Built-in agents

| Agent | For |
|---|---|
| `assistant` | everyday questions, files and commands |
| `team` | changes in code: a lead with coder, reviewer, tester and researcher |
| `spec-kit` | [GitHub Spec Kit](https://github.com/github/spec-kit): `/speckit-init`, then `/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement`. Needs the `specify` program |
| `research` | web research with a fact-checker; needs a SearXNG address in Settings |
| `audit` | a codebase audit by four read-only reviewers and a tester |
| `architect` | decisions, designs and specifications before building |
| `infrastructure` | Linux hosts, Docker, Proxmox and networks; asks before it changes anything |
| `ai-models` | choosing, deploying and measuring local models |
| `builder` | creating your own agents (in the app only) |

## Background service (optional)

Settings → **Run agents in the background service**. Each folder then gets its own service on this
computer (loopback only): agents keep working when the window is closed, approvals wait until you
answer, and the **Runs** button shows open, waiting and finished runs. If the service dies, its runs are
marked interrupted and never resubmitted. Off by default.

## Data

- `~/.docker-agent-desktop` (Windows: `%USERPROFILE%\.docker-agent-desktop`): settings, provider keys,
  chats (per folder, in docker-agent's own session database), the engine and tools, and the last update
  check (`update-check.json`).
- The window's browser data: `~/.local/share/docker-agent-desktop-app` (Linux),
  `%APPDATA%\docker-agent-desktop.exe` (Windows).
- `docker-agent-desktop.log` beside the installed app: the app log, useful in bug reports.
- Network: your model provider; one-time downloads of the pinned engine and tools (checksum-checked; the
  bundled agents also fetch Chrome for Testing for browser use); and the update check, one unauthenticated
  request to `api.github.com` for this repository's latest release. The engine runs with telemetry off.

## Build from source

Needs Node `^22.22.2 || ^24.15.0`, Go 1.24 and the Neutralino build dependencies (none of them are needed
after installing):

```sh
npm ci && npm run setup && npm run build
sh dist/release/install.sh
```

On Windows: `& .\dist\release\install.ps1`. Releases are made with `npm run release` (`docs/RELEASING.md`).

## Development

```sh
npm run typecheck && npm test
(cd bridge && go test ./...)
npm run dev
```

Docs: `docs/ARCHITECTURE.md` (how it works), `docs/FEATURE-PARITY.md` (what the CLI can do that the
app can or cannot), `docs/LOCAL-VERIFICATION.md` (what was checked, and what was not),
`docs/WINDOWS-TESTING.md` (the Windows lab procedure). Rules for coding agents: `AGENTS.md`.
