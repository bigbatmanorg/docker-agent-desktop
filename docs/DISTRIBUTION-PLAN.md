# Distribution: public releases, install, update, uninstall, icon

Status: **implemented 2026-12-10** (M1–M6, M8); M7 (the first public release and the check against
real GitHub) waits for the owner's go to publish. Evidence: `docs/LOCAL-VERIFICATION.md`, section
"Distribution". How to make a release: `docs/RELEASING.md`.

## Goal

A user on Linux x86_64 or Windows x86_64 installs Docker Agent with one command, gets told when a new
version exists, updates from inside the app, and uninstalls with one command or from the system's app
list. All of these keep the user's data. The app shows its own icon in the window, taskbar, menu, Start
menu, Explorer and "Installed apps".

## Decisions (2026-12-10, by the user)

| # | Decision | Effect |
| --- | --- | --- |
| D1 | The repository becomes **public** under the **MIT** licence, copyright **bigbatman.org**. First public version **1.0.0**. | `LICENSE`, `"license": "MIT"`, `THIRD_PARTY_NOTICES.md` in every package. |
| D2 | **Remote install is allowed.** The old "no remote installer" rules in AGENTS.md and ACCEPTANCE.md are dropped. | Replaced by: install and update only from this repository's GitHub releases over HTTPS with `SHA256SUMS`. |
| D3 | **Update check:** with the background service on, the service checks **once a day**; otherwise the app checks **at start**. | Visible in About, can be switched off. |
| D4 | **No signing keys.** Trust comes from the release being on the owner's GitHub repository, fetched over HTTPS; `SHA256SUMS` of the same release catches corrupt or partial downloads. No code-signing certificate. | Windows SmartScreen may warn on a browser-downloaded exe (accepted). |
| D5 | The app icon is the owner's `docker-agent-desktop.png` (1254×1254 RGBA). | Source kept as `assets/icon/docker-agent-desktop.png`; `scripts/gen-icons.mjs` makes the sizes. |
| D6 | Releases are GitHub Releases of `bigbatmanorg/docker-agent-desktop`, built on the owner's machine with `gh`. No CI. | `npm run release` uploads a **draft**; a person publishes it. |

Out of scope (backlog): macOS and ARM; .deb, .rpm, AppImage, Flatpak, Snap, MSI, winget and Scoop
packages; delta updates; automatic installs without a click.

## Design as built

### Release assets

`docker-agent-desktop-<v>-linux-x64.tar.gz`, `docker-agent-desktop-<v>-windows-x64.zip`, `install.sh`,
`install.ps1` (version written in by `scripts/package.mjs`) and `SHA256SUMS`. The Linux archive is
reproducible (sorted entries, owner 0, mtime of the last commit, `gzip -n`).

### Install folders

| | Linux | Windows |
| --- | --- | --- |
| App | `~/.local/opt/docker-agent-desktop` (exe `docker-agent-desktop-app`) | `%LOCALAPPDATA%\Programs\Docker Agent Desktop` |
| Launcher / menu | `~/.local/bin/docker-agent-desktop`, `~/.local/share/applications/docker-agent-desktop.desktop`, hicolor icons; with KDE's config tools present, a KWin rule `docker-agent-desktop-frame` in `~/.config/kwinrulesrc` (no KWin title bar for this app; removed on uninstall) | Start-menu `Docker Agent.lnk`, `HKCU\…\Uninstall\DockerAgentDesktop` |
| Data (kept by uninstall) | `~/.docker-agent-desktop` | `%USERPROFILE%\.docker-agent-desktop` |
| Window browser data | `~/.local/share/docker-agent-desktop-app` (WebKitGTK) | `%APPDATA%\docker-agent-desktop.exe` (WebView2) |

Before 1.0.0 the Linux app lived in `~/.local/share/docker-agent-desktop-app`, which is also WebKitGTK's
data folder; the installer moves an old install's log over and deletes its program files there.

### One installer per OS: install, update, uninstall, purge

`install.sh` (POSIX sh) and `install.ps1` (PowerShell 5.1):

1. Pick the version: the one written in the script, `--version`, `--latest` (GitHub API), or local files
   (`--from <folder>`, or the script's own folder when it holds the archive and `SHA256SUMS`).
2. Download `SHA256SUMS` and the archive, check the checksum, refuse entries with absolute paths or `..`,
   unpack into a staging folder beside the app and check the required files are there; write
   `install-info.json` (schema 1: version, installedAt, source).
3. With `--wait-pid <pid>`: refuse when another window is open, print `READY:`, wait for that process
   (default 120 s). Without it: refuse while the app runs.
4. Swap: move the old folder aside, move the new one in, put the old one back on failure. Keep the app
   log. Write the launcher, menu entry or shortcut, icons and (Windows) the uninstall entry.
5. Print `DONE: installed Docker Agent <v>`; with `--relaunch`, start the app. Errors print `ERROR: …`.

`--uninstall` removes the app and keeps the data. `--purge` also removes the data and the window browser
data; it refuses while a background service runs, lists the folders, and asks for `delete` (or `--yes`).
The Windows uninstall entry runs the installed `install.ps1 -Uninstall` from a temporary copy.

Overrides for tests only, limited to this repository on GitHub or `http://127.0.0.1:<port>`/`localhost`
(no user part, `..`, query or escapes): `DOCKER_AGENT_DESKTOP_RELEASE_BASE`,
`DOCKER_AGENT_DESKTOP_RELEASE_API`; also `DOCKER_AGENT_DESKTOP_WAIT_SECONDS`. `DOCKER_AGENT_DESKTOP_HOME`
must be an absolute folder of its own (not the home folder or a drive root), since purge deletes it.

### Update check

- In the helper (`bridge/update.go`): `GET api.github.com/repos/bigbatmanorg/docker-agent-desktop/releases/latest`,
  no token, 15 s timeout, `If-None-Match`. Only `v<semver>` tags of published releases count; notes are
  capped at 20,000 characters. The result goes atomically to `~/.docker-agent-desktop/update-check.json`
  (schema 1: checkedAt, latest, url, notes, etag, lastError, by). A failure keeps the last known release
  and records `lastError`; it never blocks anything.
- `update-check` (the window) prints the same state it saves.
- Background service (`serve-managed` with `updateHome`): checks at start and then hourly whether a day
  has passed (an hour after a failed check); a service started without `updateHome` is restarted
  when no run is open; an exclusive `update-check.lock` (stale after 10 min) means many services make one request.
  The service reads `updates.check` from `settings.json` each time.
- The window (`src/stores/updates.ts`): with the check on, it reads the file when the background service
  is on and the file is less than a day old (an hour after a failed check), otherwise it checks itself.
  It re-reads the file hourly.
- About → **Check for updates** (switch, default on), **Check now**, last result. A newer version shows
  **Docker Agent <v> is available** in the sidebar; the dialog has the release notes, **Release page**,
  **Skip this version** (stored in settings), **Later** and **Update and restart**.

### Applying an update

1. **Update and restart**: when a run is open in the window, the app asks first.
2. The helper's `update-start` copies the installed `install.sh`/`install.ps1` to
   `~/.docker-agent-desktop/updates/` and starts it detached with `--version <v> --wait-pid <app pid>
   --relaunch`, output to `updates/update.log` (Windows: a hidden console; PowerShell 5.1 started with
   no console at all exits without running). It refuses while the installer it started last
   (`updates/installer.pid`, at most 30 minutes old) still runs.
3. The window reads the log: on `READY` or `DONE` it closes; on `ERROR` it shows the message and offers
   **Try again**.
4. The installer swaps the folders and starts the new version. If the update failed after the window
   closed, the next start shows the error from `update.log` once.

Deviation from the first plan: the installed installer downloads the new version (not a separate helper
download step), so download, checksum and swap are written once, in the installers. A bug in an old
installer is therefore not fixed by a newer release; the one-line install command always works.

### Icon

`scripts/gen-icons.mjs` (ImageMagick) makes `resources/icons/appIcon.png` (256 px, window and taskbar;
`neu build` also writes it into the Windows exe with the name, author and copyright) and the hicolor sizes
16–512 for Linux menus.

## Milestones

| Milestone | Status |
| --- | --- |
| M0 Phase Zero: GitHub API reply, rate limit and ETag behaviour, Neutralino exe metadata, install paths | Done (fixture `bridge/testdata/github/`) |
| M1 Licence, rules, notices | Done |
| M2 Icon | Done; checked on Linux (window icon pixel-identical) and Windows (exe, shortcut, title bar) |
| M3 Packaging and release script | Done; `npm run release` not run (it uploads) |
| M4 Installers | Done; Linux tests, Linux and Windows lab checks |
| M5 Update check | Done |
| M6 Applying an update | Done; real update 1.0.0 → 1.0.1 on Linux and Windows against a local fake GitHub |
| M7 First public release, check against real GitHub | **Waiting** for the owner's go (repository public, publish v1.0.0) |
| M8 Docs and review | Done |

## Risks

- **SmartScreen:** an unsigned exe may show "Windows protected your PC" when downloaded with a browser
  (accepted, D4). Files fetched by `irm` carry no Mark-of-the-Web. Not verified on a desktop edition.
- **GitHub API limit:** 60 unauthenticated requests an hour per IP. One check per start or per day is
  far below. GitHub answered a repeated ETag with 200, not 304, when unauthenticated; that only costs
  a full reply.
- **First-install trust:** the first install trusts HTTPS and the GitHub account; a compromised account
  could publish a harmful release.
