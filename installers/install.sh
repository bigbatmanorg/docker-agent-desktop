#!/bin/sh
# Docker Agent Desktop installer for Linux x86_64: install, update, uninstall (docs/DISTRIBUTION-PLAN.md).
#
#   curl -fsSL https://github.com/bigbatmanorg/docker-agent-desktop/releases/latest/download/install.sh | sh
#   curl -fsSL …/install.sh | sh -s -- --uninstall
#
# Options:
#   --version <x.y.z>   install that release (default: the release this script came from)
#   --latest            install the newest release (asks the GitHub API)
#   --from <dir>        install from local release files (an archive and SHA256SUMS), no download
#   --wait-pid <pid>    wait for that process (the running app) to exit before replacing the app
#   --relaunch          start the app after installing
#   --uninstall         remove the app; keep settings, keys and chats
#   --purge             remove the app and all its data (asks first; --yes skips the question)
#   --yes               answer yes to the purge question
#
# Installing over an existing install updates it: the new files are prepared first, then the old
# folder is swapped out in one rename and restored if anything fails. User data is never touched
# except by --purge. Every archive is checked against SHA256SUMS of its own release.
set -eu

VERSION='@VERSION@'
REPO='bigbatmanorg/docker-agent-desktop'
NAME='Docker Agent'

say() { printf '%s\n' "Docker Agent installer: $*"; }
fail() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] || fail 'Linux x86_64 is required.'
[ -n "${HOME:-}" ] || fail 'HOME is not set.'

DATA=${XDG_DATA_HOME:-"$HOME/.local/share"}
CACHE=${XDG_CACHE_HOME:-"$HOME/.cache"}
APP="$HOME/.local/opt/docker-agent-desktop"
EXE_NAME='docker-agent-desktop-app'
EXE="$APP/$EXE_NAME"
# WebKit keeps the window's storage in $DATA/<executable name>. Installs before 1.0.0 also put the
# app files there; those files are moved out, the storage stays.
WEBKIT="$DATA/$EXE_NAME"
LEGACY_EXE="$WEBKIT/$EXE_NAME"
BIN="$HOME/.local/bin/docker-agent-desktop"
DESKTOP="$DATA/applications/docker-agent-desktop.desktop"
ICONS="$DATA/icons/hicolor"
USERDATA=${DOCKER_AGENT_DESKTOP_HOME:-"$HOME/.docker-agent-desktop"}
# Purge deletes this folder: it must be an absolute path of its own, never the home folder or /.
while [ "${USERDATA%/}" != "$USERDATA" ] && [ "$USERDATA" != / ]; do USERDATA=${USERDATA%/}; done
case "$USERDATA" in /?*) ;; *) fail "DOCKER_AGENT_DESKTOP_HOME must be an absolute folder (got '$USERDATA')." ;; esac
case "$USERDATA" in *'/..'*|*'/./'*|*/.) fail "DOCKER_AGENT_DESKTOP_HOME must not contain . or .. ($USERDATA)." ;; esac
[ "$USERDATA" != "${HOME%/}" ] || fail 'DOCKER_AGENT_DESKTOP_HOME must not be the home folder itself.'
SIZES='16 24 32 48 64 128 256 512'
# KDE Plasma on Wayland draws its own title bar over the app's: the toolkit asks KWin for one when
# the window first appears and cannot take that back later (docs/LOCAL-VERIFICATION.md). A KWin
# window rule for this app only turns it off; uninstall removes the rule again.
KWIN_RULES="${XDG_CONFIG_HOME:-"$HOME/.config"}/kwinrulesrc"
KWIN_RULE='docker-agent-desktop-frame'
WAIT_SECONDS=${DOCKER_AGENT_DESKTOP_WAIT_SECONDS:-120}

# Release location. Tests point these at a loopback server; anything else must be GitHub over HTTPS.
BASE=${DOCKER_AGENT_DESKTOP_RELEASE_BASE:-"https://github.com/$REPO/releases/download"}
API=${DOCKER_AGENT_DESKTOP_RELEASE_API:-"https://api.github.com/repos/$REPO/releases/latest"}
# No user part, dot segments, query or odd characters: "http://127.0.0.1:1@host/" or
# "https://github.com/<repo>/../other" would leave this repository.
release_address_ok() {
  case "$1" in *@*|*..*|*\\*|*' '*|*'?'*|*'#'*|*'%'*) return 1 ;; esac
  case "$1" in "https://github.com/$REPO/"*|"https://api.github.com/repos/$REPO/"*) return 0 ;; esac
  rest=${1#http://127.0.0.1:}
  [ "$rest" != "$1" ] || rest=${1#http://localhost:}
  [ "$rest" != "$1" ] || return 1
  port=${rest%%/*}
  case "$port" in ''|*[!0-9]*) return 1 ;; esac
}
for u in "$BASE" "$API"; do
  release_address_ok "$u" || fail "Refusing release address $u (only this repository on GitHub)."
done

ACTION=install FROM='' WANT='' LATEST=0 WAIT_PID='' RELAUNCH=0 YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || fail '--version needs a value.'; WANT=${2#v}; shift 2 ;;
    --latest) LATEST=1; shift ;;
    --from) [ $# -ge 2 ] || fail '--from needs a folder.'; FROM=$2; shift 2 ;;
    --wait-pid) [ $# -ge 2 ] || fail '--wait-pid needs a process id.'; WAIT_PID=$2; shift 2 ;;
    --relaunch) RELAUNCH=1; shift ;;
    --uninstall) ACTION=uninstall; shift ;;
    --purge) ACTION=purge; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,21p' "$0" 2>/dev/null || true; exit 0 ;;
    *) fail "Unknown option $1 (see --help)." ;;
  esac
done
case "$WAIT_PID" in ''|*[!0-9]*) [ -z "$WAIT_PID" ] || fail "--wait-pid must be a number." ;; esac

valid_version() { printf '%s' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; }

# Processes running the app executable (current or pre-1.0.0 location), by their /proc exe link.
app_pids() {
  for p in /proc/[0-9]*; do
    e=$(readlink "$p/exe" 2>/dev/null) || continue
    e=${e% (deleted)}
    if [ "$e" = "$EXE" ] || [ "$e" = "$LEGACY_EXE" ]; then printf '%s ' "${p#/proc/}"; fi
  done
}

# Processes started from the data folder (the helper and its background services).
data_pids() {
  for p in /proc/[0-9]*; do
    e=$(readlink "$p/exe" 2>/dev/null) || continue
    case "$e" in "$USERDATA"/*) printf '%s ' "${p#/proc/}" ;; esac
  done
}

wait_for_exit() {
  if [ -n "$WAIT_PID" ]; then
    # Another window would make the swap fail after the waiting window has closed: refuse now,
    # while that window can still show the error.
    others=''
    for p in $(app_pids); do [ "$p" = "$WAIT_PID" ] || others="$others$p "; done
    [ -z "$others" ] || fail "Another $NAME window is open (pid ${others% }). Close it and try the update again."
    say "READY: waiting for $NAME (pid $WAIT_PID) to close"
    n=0
    while kill -0 "$WAIT_PID" 2>/dev/null; do
      n=$((n + 1))
      [ "$n" -le "$((WAIT_SECONDS * 5))" ] || fail "$NAME (pid $WAIT_PID) did not close within $WAIT_SECONDS s."
      sleep 0.2
    done
  fi
  running=$(app_pids)
  [ -z "$running" ] || fail "$NAME is running (pid ${running% }). Close every $NAME window and run the command again."
}

# KDE's own config tools (present wherever KWin is); without them there is no KWin to configure.
kde_tools() {
  for v in 6 5; do
    if command -v "kwriteconfig$v" >/dev/null 2>&1 && command -v "kreadconfig$v" >/dev/null 2>&1; then
      KWRITE="kwriteconfig$v" KREAD="kreadconfig$v"
      return 0
    fi
  done
  return 1
}

# The list of rule names in [General] rules, without ours; the count follows the list.
kwin_rules_without_ours() {
  "$KREAD" --file "$KWIN_RULES" --group General --key rules 2>/dev/null | tr ',' '\n' | grep -vx -e "$KWIN_RULE" -e '' | paste -sd ',' -
}

kwin_reload() {
  command -v dbus-send >/dev/null 2>&1 || return 0
  dbus-send --session --type=method_call --dest=org.kde.KWin /KWin org.kde.KWin.reconfigure >/dev/null 2>&1 || true
}

add_kwin_rule() {
  kde_tools || return 0
  mkdir -p "$(dirname -- "$KWIN_RULES")"
  w() { "$KWRITE" --file "$KWIN_RULES" --group "$KWIN_RULE" --key "$1" "$2"; }
  w Description "$NAME draws its own title bar" && w wmclass "$EXE_NAME" && w wmclassmatch 1 &&
    w wmclasscomplete false && w noborder true && w noborderrule 2 || { say "note: could not add the KWin rule to $KWIN_RULES"; return 0; }
  others=$(kwin_rules_without_ours)
  list=${others:+"$others,"}$KWIN_RULE
  "$KWRITE" --file "$KWIN_RULES" --group General --key rules "$list" &&
    "$KWRITE" --file "$KWIN_RULES" --group General --key count "$(printf '%s' "$list" | tr ',' '\n' | grep -c .)" ||
    say "note: could not add the KWin rule to $KWIN_RULES"
  kwin_reload
}

remove_kwin_rule() {
  [ -f "$KWIN_RULES" ] && kde_tools || return 0
  grep -qF "[$KWIN_RULE]" "$KWIN_RULES" || return 0
  for k in Description wmclass wmclassmatch wmclasscomplete noborder noborderrule; do
    "$KWRITE" --file "$KWIN_RULES" --group "$KWIN_RULE" --key "$k" --delete || true
  done
  others=$(kwin_rules_without_ours)
  if [ -n "$others" ]; then
    "$KWRITE" --file "$KWIN_RULES" --group General --key rules "$others" || true
  else
    "$KWRITE" --file "$KWIN_RULES" --group General --key rules --delete || true
  fi
  "$KWRITE" --file "$KWIN_RULES" --group General --key count "$(printf '%s' "$others" | tr ',' '\n' | grep -c . || true)" || true
  kwin_reload
}

remove_shell_integration() {
  remove_kwin_rule
  rm -f -- "$BIN" "$DESKTOP"
  for n in $SIZES; do rm -f -- "$ICONS/${n}x$n/apps/docker-agent-desktop.png"; done
  # Pre-1.0.0 installs: their files beside the WebKit storage.
  rm -f -- "$LEGACY_EXE" "$WEBKIT/resources.neu" "$WEBKIT/docker-agent.png"
  refresh_menus
}

refresh_menus() {
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$DATA/applications" 2>/dev/null || true
  # No icon cache in the user's own icon folder (a stale one would hide other apps' icons); a newer
  # folder time makes GTK and KDE look at the files again.
  [ ! -d "$ICONS" ] || touch "$ICONS" 2>/dev/null || true
}

if [ "$ACTION" = uninstall ] || [ "$ACTION" = purge ]; then
  wait_for_exit
  if [ "$ACTION" = purge ]; then
    services=$(data_pids)
    [ -z "$services" ] || fail "Background services of $NAME are running (pid ${services% }). Stop them in Settings, or close the app and end them, then run the command again."
    say 'Purge deletes the app and ALL its data:'
    for d in "$USERDATA" "$WEBKIT" "$CACHE/$EXE_NAME"; do [ ! -e "$d" ] || printf '  %s\n' "$d"; done
    if [ "$YES" -ne 1 ]; then
      ( : < /dev/tty ) 2>/dev/null || fail 'No terminal to confirm the purge; run again with --yes.'
      printf 'Type "delete" to continue: ' > /dev/tty
      read -r answer < /dev/tty || answer=''
      [ "$answer" = delete ] || fail 'Purge cancelled; nothing was deleted.'
    fi
  fi
  remove_shell_integration
  rm -rf -- "$APP"
  if [ "$ACTION" = purge ]; then
    rm -rf -- "$USERDATA" "$WEBKIT" "$CACHE/$EXE_NAME"
    say 'Removed the app and its data.'
    say 'Kept: the docker-agent command line program and ~/.config/cagent. Agents of this app listed there no longer run (docker-agent alias remove <name>).'
  else
    say "Removed the app; settings, keys and chats are kept in $USERDATA."
  fi
  exit 0
fi

# ---- install or update ----
need() { command -v "$1" >/dev/null 2>&1 || fail "$1 is required."; }
need tar; need sha256sum
WORK=$(mktemp -d "${TMPDIR:-/tmp}/docker-agent-desktop-install.XXXXXX")
STAGE='' OLD=''
cleanup() {
  rm -rf -- "$WORK"
  [ -z "$STAGE" ] || rm -rf -- "$STAGE"
  # Stopped (signal, error) between moving the old install aside and putting the new one in place.
  if [ -n "$OLD" ] && [ -d "$OLD" ] && [ ! -e "$APP" ]; then mv -- "$OLD" "$APP" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

download() { # url file
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1" || fail "Download failed: $1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 20 -O "$2" "$1" || fail "Download failed: $1"
  else
    fail 'curl or wget is required.'
  fi
}

# Local release files: --from, or the folder of this script when it sits beside them.
if [ -z "$FROM" ] && [ -z "$WANT" ] && [ "$LATEST" -eq 0 ] && [ -f "$0" ]; then
  here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
  [ ! -f "$here/SHA256SUMS" ] || [ ! -f "$here/docker-agent-desktop-$VERSION-linux-x64.tar.gz" ] || FROM=$here
fi

if [ "$LATEST" -eq 1 ]; then
  download "$API" "$WORK/latest.json"
  tag=$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$WORK/latest.json" | head -n 1)
  WANT=${tag#v}
  [ -n "$WANT" ] || fail "No release found at $API."
fi
[ -n "$WANT" ] || WANT=$VERSION
[ "$WANT" != '@VERSION@' ] || fail 'This installer comes from the source tree: use --from <release folder>, --version or --latest.'
valid_version "$WANT" || fail "Invalid version $WANT."

ARCHIVE="docker-agent-desktop-$WANT-linux-x64.tar.gz"
if [ -n "$FROM" ]; then
  [ -f "$FROM/$ARCHIVE" ] && [ -f "$FROM/SHA256SUMS" ] || fail "$FROM has no $ARCHIVE and SHA256SUMS."
  cp -- "$FROM/SHA256SUMS" "$FROM/$ARCHIVE" "$WORK/"
else
  say "downloading $NAME $WANT"
  download "$BASE/v$WANT/SHA256SUMS" "$WORK/SHA256SUMS"
  download "$BASE/v$WANT/$ARCHIVE" "$WORK/$ARCHIVE"
fi
expected=$(awk -v f="$ARCHIVE" '$2 == f { print $1 }' "$WORK/SHA256SUMS")
printf '%s' "$expected" | grep -Eq '^[0-9a-f]{64}$' || fail "SHA256SUMS has no entry for $ARCHIVE."
actual=$(sha256sum "$WORK/$ARCHIVE" | cut -d ' ' -f 1)
[ "$actual" = "$expected" ] || fail "Checksum mismatch for $ARCHIVE (expected $expected, got $actual). Nothing was changed."

# Only plain relative names inside the archive.
tar -tzf "$WORK/$ARCHIVE" > "$WORK/list" || fail "$ARCHIVE is not a valid archive."
if grep -Eq '^/|(^|/)\.\.(/|$)' "$WORK/list"; then fail "$ARCHIVE contains unsafe paths."; fi

mkdir -p "$(dirname -- "$APP")"
STAGE=$(mktemp -d "$APP.new.XXXXXX")
tar -xzf "$WORK/$ARCHIVE" -C "$STAGE" --no-same-owner || fail "Could not extract $ARCHIVE."
for f in "$EXE_NAME" resources.neu install.sh; do [ -f "$STAGE/$f" ] || fail "$ARCHIVE has no $f."; done
chmod 755 "$STAGE/$EXE_NAME"
chmod 700 "$STAGE"
printf '{"schema":1,"version":"%s","installedAt":"%s","source":"%s"}\n' "$WANT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$([ -n "$FROM" ] && echo local || echo github)" > "$STAGE/install-info.json"

wait_for_exit

# Swap: the old folder is renamed aside, the new one renamed into place, the old one restored on failure.
OLD=''
if [ -e "$APP" ]; then
  OLD="$APP.old.$$"
  [ ! -e "$OLD" ] || rm -rf -- "$OLD"
  mv -- "$APP" "$OLD" || fail "Could not move the old install aside ($APP)."
fi
if ! mv -- "$STAGE" "$APP"; then
  [ -z "$OLD" ] || mv -- "$OLD" "$APP"
  fail "Could not put the new version in place; the previous install was restored."
fi
STAGE=''
# The app log stays with the app (docker-agent-desktop.log beside the executable).
for src in "$OLD" "$WEBKIT"; do
  [ -n "$src" ] || continue
  # A log that cannot be moved is lost, not a reason to stop after the swap.
  for f in "$src"/docker-agent-desktop.log*; do [ ! -f "$f" ] || mv -f -- "$f" "$APP/" 2>/dev/null || true; done
done
[ -z "$OLD" ] || rm -rf -- "$OLD"
OLD=''
rm -f -- "$LEGACY_EXE" "$WEBKIT/resources.neu" "$WEBKIT/docker-agent.png"

# Launcher. Neutralino looks for resources.neu beside the path it was started as, so a symlink would
# fail; the wrapper runs the executable by its absolute path and handles the installer options.
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
mkdir -p "$(dirname -- "$BIN")" "$DATA/applications"
{
  printf '#!/bin/sh\n# Docker Agent launcher, written by install.sh.\n'
  printf 'case "${1:-}" in\n'
  printf '  --uninstall|--purge) exec sh %s "$@" ;;\n' "$(sq "$APP/install.sh")"
  printf '  --update) shift; exec sh %s --latest "$@" ;;\n' "$(sq "$APP/install.sh")"
  printf 'esac\n'
  printf 'exec %s "$@"\n' "$(sq "$EXE")"
} > "$BIN.tmp"
chmod 755 "$BIN.tmp"
mv -f -- "$BIN.tmp" "$BIN"

for n in $SIZES; do
  if [ -f "$APP/icons/hicolor/$n.png" ]; then
    mkdir -p "$ICONS/${n}x$n/apps"
    cp -f -- "$APP/icons/hicolor/$n.png" "$ICONS/${n}x$n/apps/docker-agent-desktop.png"
  fi
done

# Desktop Entry values escape backslashes, quotes, backquotes, dollars and percent signs.
esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/`/\\`/g; s/\$/\\$/g; s/%/%%/g'; }
printf '[Desktop Entry]\nType=Application\nName=Docker Agent\nComment=Desktop client for Docker Agent\nExec="%s" %%f\nIcon=docker-agent-desktop\nStartupWMClass=%s\nTerminal=false\nCategories=Development;Utility;\n' "$(esc "$EXE")" "$EXE_NAME" > "$DESKTOP.tmp"
mv -f -- "$DESKTOP.tmp" "$DESKTOP"
refresh_menus
add_kwin_rule

case ":${PATH:-}:" in *":$HOME/.local/bin:"*) ;; *) say "note: $HOME/.local/bin is not on PATH; start $NAME from the menu or add it to PATH." ;; esac
say "DONE: installed $NAME $WANT ($BIN)"

if [ "$RELAUNCH" -eq 1 ]; then
  if command -v setsid >/dev/null 2>&1; then
    setsid "$EXE" </dev/null >/dev/null 2>&1 &
  else
    nohup "$EXE" </dev/null >/dev/null 2>&1 &
  fi
fi
