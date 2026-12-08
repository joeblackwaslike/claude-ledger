#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
source "$root/scripts/lib/bundle-ids.sh"
dist="$root/dist"
app="$dist/Claude Ledger.app"

mkdir -p "$dist"
bash "$root/src/service/scripts/compile.sh" "$dist/claude-ledger-service"
swift build -c release --package-path "$root/src/app"
bin="$(swift build -c release --package-path "$root/src/app" --show-bin-path)/ClaudeLedger"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Library/LaunchAgents"
cp "$bin" "$app/Contents/MacOS/ClaudeLedger"
cp "$dist/claude-ledger-service" "$app/Contents/MacOS/claude-ledger-service"
cp "$root/src/app/Resources/PRIVACY.md" "$app/Contents/Resources/PRIVACY.md"
cp "$root/THIRD_PARTY_NOTICES.md" "$app/Contents/Resources/THIRD_PARTY_NOTICES.md"
bash "$root/src/service/scripts/build-web.sh" "$app/Contents/Resources/web"
[[ -s "$app/Contents/Resources/web/app.js" ]] || { echo "web build produced an empty app.js" >&2; exit 1; }
write_bundle_plists "$root" "$app/Contents" "$([[ "${CL_RELEASE:-}" == 1 ]] && echo release || echo dev)"
echo "$app"
