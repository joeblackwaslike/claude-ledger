#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dist="$root/dist"
app="$dist/Claude Ledger.app"

mkdir -p "$dist"
bash "$root/service/scripts/compile.sh" "$dist/claude-ledger-service"
swift build -c release --package-path "$root/app"
bin="$(swift build -c release --package-path "$root/app" --show-bin-path)/ClaudeLedger"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Library/LaunchAgents"
cp "$bin" "$app/Contents/MacOS/ClaudeLedger"
cp "$dist/claude-ledger-service" "$app/Contents/MacOS/claude-ledger-service"
cp "$root/app/Info.plist" "$app/Contents/Info.plist"
cp "$root/app/Resources/PRIVACY.md" "$app/Contents/Resources/PRIVACY.md"
cp "$root/app/LaunchAgents/com.joeblackwaslike.ClaudeLedger.service.plist" "$app/Contents/Library/LaunchAgents/"
echo "$app"
