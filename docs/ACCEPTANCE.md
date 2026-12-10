# Release acceptance checklist
Record command, outcome, environment and evidence. A skipped test is not a pass.
Status 2026-12-10; evidence in `docs/LOCAL-VERIFICATION.md` ("Final pass" and the earlier passes).

## Baseline (must pass)
- [x] Supported Node/Go; dependencies lock; TypeScript check; all applicable unit, integration and Go tests; local packaging. Final pass: tsc 0 errors, 787 unit and 106 integration tests passed, Go tests and vet (linux, windows) pass, `npm run build` exit 0.
- [x] Linux KDE Wayland real GUI launch, Windows x86_64 GUI/installer test when available. No Node runtime needed after install. Do not run GitHub Actions. KDE Wayland (second pass); Xvfb on two Linux machines and Windows Server 2022 with installers (final pass). No Actions ran.
- [x] New app launcher/name, separate data home, no old Docker Agent overwrite; upstream CLI remains intact. Launcher and menu entry "Docker Agent", data in `~/.docker-agent-desktop`; the earlier product's installs on the lab machines were left untouched. Migration from an old data home was not run (none is offered; the old data is not touched).
- [x] Configure existing LiteLLM endpoint or native provider without repeated entry; test model listing, no secrets in logs; send/stream/cancel/reopen chat. Real gateway on three machines; key only in the 0600 `.env`.
- [ ] Project YAML/YML/HCL precedence; arbitrary external YAML; relative instruction resources; native aliases/default/fallback validated against actual runtime; existing CLI config reusable; invalid explicit path reports error; user denies untrusted config safely. All Verified except "CLI alias" selection in the app (unit and component tests only; the user's CLI configuration has no aliases).
- [ ] Real tool approvals, MCP auth, skills and forked skill (if supported), Git diff, history, branch/edit, search, attachments, OpenUI rendering and actions. No Canvas or app-generation runtime exposed. Approvals, git diff, history and OpenUI rendering checked by hand; MCP auth, skills, OpenUI actions, search and attachments by integration tests only.
- [x] Failed engine startup and provider error recover without corrupting history. Bundled helper integrity validated. (Changed 2026-12-10: "no remote installer shell execution" was replaced by install and update from this repository's GitHub releases with checksums, see the Distribution section.)

## Distribution (2026-12-10, `docs/DISTRIBUTION-PLAN.md`)
- [ ] One-command install, update and uninstall on Linux and Windows from a GitHub release; every archive checked against the release's `SHA256SUMS`; data kept on update and uninstall; purge only after confirmation. Verified on Linux and Windows against a local fake GitHub (installer tests, integration test, both lab checks); open until checked against the real published release (M7).
- [x] Update check: once a day by the background service when it is on, at window start otherwise; switch in About; never installs without the user pressing Update. Go and integration tests (one request from five services, daily), GUI checks on Linux and Windows.
- [x] The app's own icon in the window, taskbar, menu, Start menu, Explorer and "Apps & features". Linux window icon pixel-identical, hicolor icons installed; Windows exe icon, shortcut, title bar and uninstall entry icon. A real KDE/GNOME menu was not looked at.

## Service (must pass before enabling managed mode by default)
Managed mode stays opt-in (off by default).
- [x] One runtime owner per DB, secure endpoint file, no public listen, token enforcement, explicit service shutdown. Go tests; KDE: "Stop service" removed the process and endpoint file.
- [x] Start turn, close desktop, continue tool calls; reopen same conversation; exact same run, missing events replayed once; no duplicate prompt or mutation. KDE and Xvfb on Linux, Windows from the Start-menu shortcut, real model.
- [ ] Approval survives UI disconnect; second client can observe run; steering/cancellation checked against native state. Approval while disconnected: Verified on Linux and Windows. Second observer: integration test. Cancel after reconnect: Verified (KDE). Queued follow-up: Verified. Steering inside a running turn and two windows on one folder: not tested by hand.
- [x] Runtime/service crash shows honest interrupted state; bounded journal storage; retention; no silent automatic replay. Final pass: service killed with SIGKILL, run `interrupted`, prompt stored once, nothing replayed, leftover commands stopped by the next service. Journal and retention limits: unit tests.

## Usability and parity
- [x] New conversation and workspace selection within 1–2 ordinary interactions, advanced settings collapsed. New chat in 2 clicks.
- [x] Contextual files/diffs, task state and approvals; terminal and editor actual functionality if shipped. Terminal and editor are not shipped.
- [x] Each upstream feature classified by engine version: GUI, CLI fallback, partial, unsupported (`docs/FEATURE-PARITY.md`).
- [x] Record precise unverified features and blockers in LOCAL-VERIFICATION.md. Do not publish without explicit permission. Nothing was published.
