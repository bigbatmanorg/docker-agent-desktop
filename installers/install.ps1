# Docker Agent Desktop installer for Windows x86_64 (PowerShell 5.1+): install, update, uninstall.
# docs/DISTRIBUTION-PLAN.md
#
#   irm https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.ps1))) -Uninstall
#
#   -Version <x.y.z>   install that release (default: the release this script came from)
#   -Latest            install the newest release (asks the GitHub API)
#   -From <folder>     install from local release files (an archive and SHA256SUMS), no download
#   -WaitPid <pid>     wait for that process (the running app) to exit before replacing the app
#   -Relaunch          start the app after installing
#   -Uninstall         remove the app; keep settings, keys and chats
#   -Purge             remove the app and all its data (asks first; -Yes skips the question)
#
# Installing over an existing install updates it: the new files are prepared first, then the old
# folder is swapped out and restored if anything fails. Every archive is checked against SHA256SUMS
# of its own release. Per-user install, no administrator rights.
param(
  [string]$Version = '',
  [switch]$Latest,
  [string]$From = '',
  [int]$WaitPid = 0,
  [switch]$Relaunch,
  [switch]$Uninstall,
  [switch]$Purge,
  [switch]$Yes
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$BakedVersion = '@VERSION@'
$Repo = 'bigbatmanorg/docker-agent-desktop'
$Name = 'Docker Agent'

function Say([string]$m) { Write-Output "Docker Agent installer: $m" }
function Fail([string]$m) { Write-Output "ERROR: $m"; throw $m }

if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') { Fail 'Windows x86_64 is required.' }

$AppDir = Join-Path $env:LOCALAPPDATA 'Programs\Docker Agent Desktop'
$ExeName = 'docker-agent-desktop.exe'
$Exe = Join-Path $AppDir $ExeName
$Shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Docker Agent.lnk'
$UninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DockerAgentDesktop'
# WebView2 keeps the window's browser data (cache, storage) in a folder named after the exe.
$WebViewData = Join-Path $env:APPDATA $ExeName
$UserData = if ($env:DOCKER_AGENT_DESKTOP_HOME) { $env:DOCKER_AGENT_DESKTOP_HOME } else { Join-Path $env:USERPROFILE '.docker-agent-desktop' }
# Purge deletes this folder: it must be an absolute path of its own, never the profile or a drive root.
$UserData = $UserData.TrimEnd('\', '/')
if (-not [IO.Path]::IsPathRooted($UserData) -or $UserData -notmatch '^([A-Za-z]:\\|\\\\)' -or $UserData -match '(^|[\\/])\.{1,2}([\\/]|$)') { Fail "DOCKER_AGENT_DESKTOP_HOME must be an absolute folder without . or .. (got '$UserData')." }
if ($UserData -match '^[A-Za-z]:$' -or $UserData -ieq $env:USERPROFILE.TrimEnd('\')) { Fail 'DOCKER_AGENT_DESKTOP_HOME must not be a drive root or the profile folder itself.' }
$WaitSeconds = if ($env:DOCKER_AGENT_DESKTOP_WAIT_SECONDS) { [int]$env:DOCKER_AGENT_DESKTOP_WAIT_SECONDS } else { 120 }

$Base = if ($env:DOCKER_AGENT_DESKTOP_RELEASE_BASE) { $env:DOCKER_AGENT_DESKTOP_RELEASE_BASE } else { "https://github.com/$Repo/releases/download" }
$Api = if ($env:DOCKER_AGENT_DESKTOP_RELEASE_API) { $env:DOCKER_AGENT_DESKTOP_RELEASE_API } else { "https://api.github.com/repos/$Repo/releases/latest" }
# No user part, dot segments, query or odd characters: "http://127.0.0.1:1@host/" or
# "https://github.com/<repo>/../other" would leave this repository.
foreach ($u in @($Base, $Api)) {
  $clean = $u -notmatch '[@\\\s?#%]|\.\.'
  if (-not ($clean -and ($u.StartsWith("https://github.com/$Repo/") -or $u.StartsWith("https://api.github.com/repos/$Repo/") -or $u -match '^http://(127\.0\.0\.1|localhost):\d+(/|$)'))) {
    Fail "Refusing release address $u (only this repository on GitHub)."
  }
}
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function AppProcesses { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -ieq $Exe) }) }
function DataProcesses { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($UserData + '\', [StringComparison]::OrdinalIgnoreCase) }) }

function WaitForExit {
  if ($WaitPid -gt 0) {
    # Another window would make the swap fail after the waiting window has closed: refuse now,
    # while that window can still show the error.
    $others = @(AppProcesses | Where-Object { $_.Id -ne $WaitPid })
    if ($others.Count -gt 0) { Fail "Another $Name window is open (pid $(($others | ForEach-Object Id) -join ' ')). Close it and try the update again." }
    Say "READY: waiting for $Name (pid $WaitPid) to close"
    $deadline = (Get-Date).AddSeconds($WaitSeconds)
    while (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) {
      if ((Get-Date) -gt $deadline) { Fail "$Name (pid $WaitPid) did not close within $WaitSeconds s." }
      Start-Sleep -Milliseconds 200
    }
  }
  $running = AppProcesses
  if ($running.Count -gt 0) { Fail "$Name is running (pid $(($running | ForEach-Object Id) -join ' ')). Close every $Name window and run the command again." }
}

# Windows keeps a file busy for a moment after a process ends (and while antivirus scans it).
function Retry([scriptblock]$Action, [string]$What) {
  for ($i = 1; ; $i++) {
    try { & $Action; return } catch {
      if ($i -ge 40) { Fail "$What failed: $($_.Exception.Message)" }
      Start-Sleep -Milliseconds 250
    }
  }
}

if ($Uninstall -or $Purge) {
  # The uninstall entry runs the copy inside the app folder; run from a temporary copy so the folder can go.
  if ($PSCommandPath -and $PSCommandPath.StartsWith($AppDir + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $copy = Join-Path ([IO.Path]::GetTempPath()) "docker-agent-desktop-uninstall-$([guid]::NewGuid().ToString('N')).ps1"
    Copy-Item -LiteralPath $PSCommandPath -Destination $copy
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $copy)
    if ($Purge) { $argList += '-Purge' } else { $argList += '-Uninstall' }
    if ($Yes) { $argList += '-Yes' }
    & powershell.exe @argList
    $code = $LASTEXITCODE
    Remove-Item -LiteralPath $copy -Force -ErrorAction SilentlyContinue
    exit $code
  }
  WaitForExit
  if ($Purge) {
    $svc = DataProcesses
    if ($svc.Count -gt 0) { Fail "Background services of $Name are running (pid $(($svc | ForEach-Object Id) -join ' ')). Stop them in Settings, then run the command again." }
    Say 'Purge deletes the app and ALL its data:'
    foreach ($d in @($UserData, $WebViewData, $AppDir)) { if (Test-Path -LiteralPath $d) { Write-Output "  $d" } }
    if (-not $Yes) {
      $answer = Read-Host 'Type "delete" to continue'
      if ($answer -ne 'delete') { Fail 'Purge cancelled; nothing was deleted.' }
    }
  }
  Remove-Item -LiteralPath $Shortcut -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $UninstallKey -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $AppDir) { Retry { Remove-Item -LiteralPath $AppDir -Recurse -Force } "Removing $AppDir" }
  if ($Purge) {
    foreach ($d in @($UserData, $WebViewData)) {
      if (Test-Path -LiteralPath $d) { Retry { Remove-Item -LiteralPath $d -Recurse -Force } "Removing $d" }
    }
    Say 'Removed the app and its data.'
    Say 'Kept: the docker-agent command line program and .config\cagent. Agents of this app listed there no longer run (docker-agent alias remove <name>).'
  } else {
    Say "Removed the app; settings, keys and chats are kept in $UserData."
  }
  return
}

# ---- install or update ----
$work = Join-Path ([IO.Path]::GetTempPath()) "docker-agent-desktop-install-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $work | Out-Null
$stage = $null
$old = $null
try {
  function Download([string]$Url, [string]$Out) {
    try { Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Out -TimeoutSec 300 } catch { Fail "Download failed: $Url ($($_.Exception.Message))" }
  }

  if (-not $From -and -not $Version -and -not $Latest -and $PSScriptRoot) {
    if ((Test-Path -LiteralPath (Join-Path $PSScriptRoot 'SHA256SUMS')) -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot "docker-agent-desktop-$BakedVersion-windows-x64.zip"))) { $From = $PSScriptRoot }
  }
  $want = $Version.TrimStart('v')
  if ($Latest) {
    try { $rel = Invoke-RestMethod -UseBasicParsing -Uri $Api -TimeoutSec 30 } catch { Fail "No release found at $Api ($($_.Exception.Message))" }
    $want = ([string]$rel.tag_name).TrimStart('v')
  }
  if (-not $want) { $want = $BakedVersion }
  if ($want -eq '@VERSION@') { Fail 'This installer comes from the source tree: use -From <release folder>, -Version or -Latest.' }
  if ($want -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { Fail "Invalid version $want." }

  $archive = "docker-agent-desktop-$want-windows-x64.zip"
  if ($From) {
    foreach ($f in @($archive, 'SHA256SUMS')) { if (-not (Test-Path -LiteralPath (Join-Path $From $f))) { Fail "$From has no $f." } }
    Copy-Item -LiteralPath (Join-Path $From $archive), (Join-Path $From 'SHA256SUMS') -Destination $work
  } else {
    Say "downloading $Name $want"
    Download "$Base/v$want/SHA256SUMS" (Join-Path $work 'SHA256SUMS')
    Download "$Base/v$want/$archive" (Join-Path $work $archive)
  }
  $expected = $null
  foreach ($line in Get-Content -LiteralPath (Join-Path $work 'SHA256SUMS')) {
    if ($line -match '^([0-9a-f]{64})  (.+)$' -and $Matches[2] -eq $archive) { $expected = $Matches[1] }
  }
  if (-not $expected) { Fail "SHA256SUMS has no entry for $archive." }
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $work $archive)).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { Fail "Checksum mismatch for $archive (expected $expected, got $actual). Nothing was changed." }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $work $archive))
  try {
    foreach ($e in $zip.Entries) {
      if ($e.FullName -match '(^[\\/])|(^[a-zA-Z]:)|((^|[\\/])\.\.([\\/]|$))') { Fail "$archive contains unsafe paths." }
    }
  } finally { $zip.Dispose() }

  $parent = Split-Path -Parent $AppDir
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  $stage = "$AppDir.new-$([guid]::NewGuid().ToString('N'))"
  Expand-Archive -LiteralPath (Join-Path $work $archive) -DestinationPath $stage
  foreach ($f in @($ExeName, 'resources.neu', 'install.ps1')) { if (-not (Test-Path -LiteralPath (Join-Path $stage $f))) { Fail "$archive has no $f." } }
  $source = if ($From) { 'local' } else { 'github' }
  $info = @{ schema = 1; version = $want; installedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); source = $source } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $stage 'install-info.json'), $info + "`n")

  WaitForExit

  $old = $null
  if (Test-Path -LiteralPath $AppDir) {
    $old = "$AppDir.old-$([guid]::NewGuid().ToString('N'))"
    Retry { Move-Item -LiteralPath $AppDir -Destination $old } "Moving the old install aside ($AppDir)"
  }
  try {
    Retry { Move-Item -LiteralPath $stage -Destination $AppDir } 'Putting the new version in place'
  } catch {
    if ($old) { Move-Item -LiteralPath $old -Destination $AppDir }
    Fail 'Could not put the new version in place; the previous install was restored.'
  }
  $stage = $null
  if ($old) {
    # A log that cannot be moved is lost, not a reason to stop after the swap.
    Get-ChildItem -LiteralPath $old -Filter 'docker-agent-desktop.log*' -File | ForEach-Object { try { Move-Item -LiteralPath $_.FullName -Destination $AppDir -Force } catch {} }
    Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
  }

  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($Shortcut)
  $link.TargetPath = $Exe
  $link.WorkingDirectory = $AppDir
  $link.IconLocation = "$Exe,0"
  $link.Description = 'Desktop client for Docker Agent'
  $link.Save()

  New-Item -Path $UninstallKey -Force | Out-Null
  $size = [int]((Get-ChildItem -LiteralPath $AppDir -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1KB)
  $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$AppDir\install.ps1`""
  $values = @{
    DisplayName = $Name; DisplayVersion = $want; Publisher = 'bigbatman.org'; DisplayIcon = "$Exe,0"
    InstallLocation = $AppDir; UninstallString = "$cmd -Uninstall"; QuietUninstallString = "$cmd -Uninstall"
    URLInfoAbout = "https://github.com/$Repo"
  }
  foreach ($k in $values.Keys) { New-ItemProperty -Path $UninstallKey -Name $k -Value $values[$k] -PropertyType String -Force | Out-Null }
  foreach ($k in @('NoModify', 'NoRepair')) { New-ItemProperty -Path $UninstallKey -Name $k -Value 1 -PropertyType DWord -Force | Out-Null }
  New-ItemProperty -Path $UninstallKey -Name 'EstimatedSize' -Value $size -PropertyType DWord -Force | Out-Null

  $wv = 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  $hasWebView = $false
  foreach ($k in $wv) { foreach ($hive in 'HKLM:', 'HKCU:') { $p = Get-ItemProperty -Path "$hive\$k" -Name pv -ErrorAction SilentlyContinue; if ($p -and $p.pv -and $p.pv -ne '0.0.0.0') { $hasWebView = $true } } }
  if (-not $hasWebView) { Say 'note: Microsoft Edge WebView2 Runtime was not found; install it from https://developer.microsoft.com/microsoft-edge/webview2/ if the window stays empty.' }

  Say "DONE: installed $Name $want ($Exe)"
  if ($Relaunch) { Start-Process -FilePath $Exe -WorkingDirectory $AppDir }
} finally {
  # Stopped (Ctrl+C, error) between moving the old install aside and putting the new one in place.
  if ($old -and (Test-Path -LiteralPath $old) -and -not (Test-Path -LiteralPath $AppDir)) { Move-Item -LiteralPath $old -Destination $AppDir -ErrorAction SilentlyContinue }
  if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
