#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
source "$root/scripts/lib/bundle-ids.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

check() {
  local mode="$1" id="$2" name="$3" contents="$work/$1/Contents"
  mkdir -p "$contents/Library/LaunchAgents"
  write_bundle_plists "$root" "$contents" "$mode"
  local plist="$contents/Library/LaunchAgents/$id.service.plist"
  [[ -f "$plist" ]] || { echo "FAIL($mode): missing $plist"; exit 1; }
  [[ "$(ls "$contents/Library/LaunchAgents" | wc -l | tr -d ' ')" == 1 ]] || { echo "FAIL($mode): stray LaunchAgent files"; exit 1; }
  eq() { [[ "$1" == "$2" ]] || { echo "FAIL($mode): $3 expected '$2' got '$1'"; exit 1; }; }
  eq "$(plutil -extract CFBundleIdentifier raw "$contents/Info.plist")" "$id" CFBundleIdentifier
  eq "$(plutil -extract CFBundleName raw "$contents/Info.plist")" "$name" CFBundleName
  eq "$(plutil -extract Label raw "$plist")" "$id.service" Label
  eq "$(plutil -extract BundleProgram raw "$plist")" "Contents/MacOS/claude-ledger-service" BundleProgram
  echo "PASS: $mode build ids"
}

check dev com.joeblackwaslike.ClaudeLedger.dev "Claude Ledger Dev"
check release com.joeblackwaslike.ClaudeLedger "Claude Ledger"
