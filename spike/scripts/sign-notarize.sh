#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
build="$root/spike/build"
app="$build/Claude Ledger.app"
zip="$build/Claude Ledger.zip"
identity="Developer ID Application: Joseph Black (67884GXE6F)"
profile="claude-ledger-notary"
sign_only=0
[[ "${1:-}" == "--sign-only" ]] && sign_only=1

[[ -d "$app" ]] || { echo "missing $app, run spike/scripts/bundle.sh first" >&2; exit 1; }

if (( ! sign_only )) && ! xcrun notarytool history --keychain-profile "$profile" >/dev/null 2>&1; then
  echo "notarytool keychain profile '$profile' is missing. Run:" >&2
  echo "  xcrun notarytool store-credentials $profile --key <p8> --key-id <ID> --issuer <UUID>" >&2
  echo "or pass --sign-only to sign and verify without notarizing." >&2
  exit 1
fi

service="$app/Contents/MacOS/claude-ledger-service"
codesign --force --timestamp --options runtime --entitlements "$root/spike/entitlements/service.plist" --sign "$identity" "$service"
codesign --force --timestamp --options runtime --entitlements "$root/spike/entitlements/app.plist" --sign "$identity" "$app"
codesign --verify --strict --verbose=2 "$service"
codesign --verify --strict --verbose=2 "$app"

if (( sign_only )); then
  spctl -a -vv -t exec "$app" || echo "spctl rejected (expected before notarization)"
  exit 0
fi

rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
result="$(xcrun notarytool submit "$zip" --keychain-profile "$profile" --wait 2>&1)"
echo "$result"
if ! grep -q "status: Accepted" <<<"$result"; then
  id="$(awk '/^ *id:/ {print $2; exit}' <<<"$result")"
  xcrun notarytool log "$id" --keychain-profile "$profile" || true
  echo "notarization not accepted" >&2
  exit 1
fi

xcrun stapler staple "$app"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
spctl -a -vv -t exec "$app"
