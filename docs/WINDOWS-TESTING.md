# Testing on Windows

How to check a build on the Windows lab machine. Facts observed on 2026-12-10 unless dated otherwise.

## The machine

- Connect with `ssh -o BatchMode=yes "$DOCKER_AGENT_DESKTOP_WIN_HOST"` (user@host of the Windows test
  machine; key login, no password). `BatchMode` makes a broken key fail instead of prompting.
- Windows Server 2022 Standard x64, Windows PowerShell 5.1 as the SSH shell (`;` chains commands,
  `&&` does not). WebView2 is installed. Go, Python and PowerShell 7 are not.
- A user is normally logged on through RDP (`query user` shows an active `rdp-tcp` session). Other
  projects' windows may be open on that desktop: never send keyboard or mouse input to it.

## Running scripts

`scripts/win/run.sh` copies a PowerShell script (plus `run-interactive.ps1`, `screenshot.ps1`) to
`C:\docker-agent-test\` and runs it with `-File`:

```bash
scripts/win/run.sh .work/win/check.ps1                 # in the SSH session (session 0)
scripts/win/run.sh --desktop .work/win/check.ps1 300   # on the logged-on desktop, timeout 300 s
```

- `--desktop` runs the script as a one-off scheduled task (`LogonType Interactive`). The app must be
  started that way while a user is logged on; started from SSH (session 0) it crashed with
  `0xc0000005` (2026-12-03).
- Copy `scripts/win/uia.ps1` along (`scp`), then `. C:\docker-agent-test\uia.ps1` in the script.
  Copy the package to `C:\docker-agent-test\release\` the same way.
- Output reaches you only through the script's own output. Wrap the script in
  `try { … } catch { "ERROR at line $($_.InvocationInfo.ScriptLineNumber): $_" }`, or a terminating
  error silently ends the output.
- Windows PowerShell reads a script without BOM as ANSI: write non-ASCII as `[char]0x2026`.

## Installing and starting the app

- Install the package under test: `& C:\docker-agent-test\release\install.ps1` (app in
  `%LOCALAPPDATA%\Programs\Docker Agent Desktop`, Start-menu shortcut `Docker Agent`). Upgrade:
  `install.ps1 -Uninstall`, then `install.ps1`; the data home is kept.
- The app log is `docker-agent-desktop.log` **in the install folder**, not in the data home.
- A private data home: `$env:DOCKER_AGENT_DESKTOP_HOME = 'C:\docker-agent-test\home'` in the script, then
  `Start-Process <app>\docker-agent-desktop.exe -ArgumentList C:\docker-agent-test\proj -PassThru`.
  Never use the account's real `%USERPROFILE%\.docker-agent-desktop` unless the check needs the
  Start-menu shortcut (below), and delete it afterwards.
- **Task Scheduler puts the task's processes in a job object.** An app started by the script
  inherits it, so the background service cannot break away and is reported as
  `service: started pid=… (not detached: it ends with this app)`. This is a harness artifact. To
  check the background service as a user starts it, start the app from the Start-menu shortcut:
  copy the test profile to `%USERPROFILE%\.docker-agent-desktop` (the shortcut passes no environment),
  run `Start-Process explorer.exe -ArgumentList '"<Programs>\Docker Agent.lnk"'`, and expect
  `service: started pid=…` without "not detached". The desktop's own `explorer.exe` is in no job.
- Close the window with UI Automation (`WindowPattern.Close()`) and wait for the process to exit.
  `Process.CloseMainWindow()` from the scheduled task did not close it. Before starting the app
  again, check that no `docker-agent-desktop` process is left: a second start opens a second window,
  and a check may then drive the old one.
- Stop a background service of a test with
  `'{"endpointFile":"<home>\projects\<id>\managed-endpoint.json"}' | <home>\bin\docker-agent-desktop-bridge-<sha>.exe managed-stop`.

## Driving the window

The task cannot give a window keyboard focus, so use UI Automation through WebView2's accessibility
tree (`scripts/win/uia.ps1`): `$w = Get-AppWindow $p.Id; Invoke-Named $w 'Save'; Set-Named $w 'Message' '…'`.

- Names match whole: `Test-Text $w 'hello'` does not find a paragraph containing "hello". For
  message text, walk `FindAll(Descendants, TrueCondition)` and use `Name.Contains(...)`.
- Buttons with `aria-pressed` (for example `Runs: 1 open, 1 waiting for you`) expose Toggle, not
  Invoke: `Invoke-Like` does not find them.
- Send a message with `Set-Named $w 'Message' '…'` and `Invoke-Named $w 'Send'`.
- Native dialogs: list the windows of `docker-agent-desktop.exe`, take a screenshot, close them with
  `WM_CLOSE`. The file dialog's controls are panes without patterns: set the path with
  `WM_SETTEXT` on the `Edit` with AutomationId `1148` and post `BM_CLICK` to the button with
  AutomationId `1` (2026-12-03).
- `& C:\docker-agent-test\screenshot.ps1 -Out C:\docker-agent-test\x.png` captures the whole
  desktop; fetch it with `scp` and read it.

## A real model

The LAN LiteLLM gateway is reachable from the machine (`Test-NetConnection <host> -Port 4000`).
Copy the private env file with the gateway URL, key and model to `C:\docker-agent-test\` (never
commit it), read it in the script, and delete `C:\docker-agent-test` and any copied data home when
done. Then check that no file under `%USERPROFILE%` still holds the key.

## After every check

No `docker-agent*` process left (`Get-CimInstance Win32_Process`), the test folder and any copied data
home deleted, the uninstaller run if the install was only for the test.
