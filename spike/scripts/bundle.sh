#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
build="$root/spike/build"
app="$build/Claude Ledger.app"

[[ -x "$build/claude-ledger-service" ]] || bun build --compile "$root/spike/service/main.ts" --outfile "$build/claude-ledger-service"
swift build -c release --package-path "$root/spike/app"
bin="$(swift build -c release --package-path "$root/spike/app" --show-bin-path)/ClaudeLedgerSpike"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Library/LaunchAgents"
cp "$bin" "$app/Contents/MacOS/ClaudeLedgerSpike"
cp "$build/claude-ledger-service" "$app/Contents/MacOS/claude-ledger-service"
cp "$root/spike/app/Info.plist" "$app/Contents/Info.plist"
cp -R "$root/spike/app/Resources/web" "$app/Contents/Resources/web"
cp "$root/spike/app/Resources/com.joeblackwaslike.ClaudeLedger.service.plist" "$app/Contents/Library/LaunchAgents/"
echo "$app"
