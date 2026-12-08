#!/usr/bin/env bash
# Install a signed build into /Applications and restart the app and its service.
# Usage: scripts/install-local.sh [path/to/Claude Ledger.app]   (default: dist/Claude Ledger.app)
# Needs no sudo: /Applications is writable by the admin group.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
src="${1:-$root/dist/Claude Ledger.app}"
dest="/Applications/Claude Ledger.app"
bundle_id="com.joeblackwaslike.ClaudeLedger"
uid="$(id -u)"

die() { echo "install: $*" >&2; exit 1; }

wait_until() {
  local tries=$1; shift
  for _ in $(seq "$tries"); do "$@" && return 0; sleep 0.5; done
  return 1
}

app_running() { pgrep -u "$uid" -x ClaudeLedger >/dev/null; }
app_gone() { ! app_running; }
service_pid() { pgrep -u "$uid" -x claude-ledger-service || true; }

[[ -d "$src" ]] || die "no app at $src"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$src/Contents/Info.plist")" == "$bundle_id" ]] \
  || die "$src is not Claude Ledger"
codesign --verify --deep --strict "$src" || die "signature check failed"
spctl --assess --type execute "$src" || die "Gatekeeper rejects $src"

pkill -TERM -u "$uid" -x ClaudeLedger || true
wait_until 20 app_gone || die "app did not quit; nothing replaced"

staging="/Applications/.Claude Ledger.app.new"
rm -rf "$staging"
ditto "$src" "$staging"
if [[ -d "$dest" ]]; then
  mv "$dest" "$HOME/.Trash/Claude Ledger $(date +%Y%m%d-%H%M%S).app"
fi
mv "$staging" "$dest"
echo "installed $dest (previous copy in Trash)"

old="$(service_pid)"
if [[ -n "$old" ]]; then
  kill -HUP "$old"
  new_service() { local p; p="$(service_pid)"; [[ -n "$p" && "$p" != "$old" ]]; }
  wait_until 40 new_service || die "launchd did not respawn the service after SIGHUP"
  echo "service restarted (pid $(service_pid))"
fi

open "$dest"
wait_until 20 app_running || die "app did not start"
echo "app running (pid $(pgrep -u "$uid" -x ClaudeLedger))"
