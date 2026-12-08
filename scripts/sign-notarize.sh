#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
build="${DIST_DIR:-$root/dist}"
app="$build/Claude Ledger.app"
zip="$build/Claude Ledger.zip"
identity="Developer ID Application: Joseph Black (67884GXE6F)"
profile="claude-ledger-notary"
sign_only=0
[[ "${1:-}" == "--sign-only" ]] && sign_only=1

[[ -n "${DIST_DIR:-}" ]] || CL_RELEASE=1 bash "$root/scripts/build-app.sh" >&2

[[ -d "$app" ]] || { echo "missing $app" >&2; exit 1; }

bundle_id="$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")"
[[ "$bundle_id" == com.joeblackwaslike.ClaudeLedger ]] || { echo "$app is not a release bundle (CFBundleIdentifier=$bundle_id); build with CL_RELEASE=1" >&2; exit 1; }

screen_locked() {
  [[ "$(ioreg -n Root -d1 -a | plutil -extract IOConsoleUsers.0.CGSSessionScreenIsLocked raw - 2>/dev/null)" == true ]]
}

if (( ! sign_only )) && ! profile_check="$(xcrun notarytool history --keychain-profile "$profile" 2>&1)"; then
  if [[ "$profile_check" == *"User interaction is not allowed"* ]] || { [[ "$profile_check" == *"No Keychain password item found"* ]] && screen_locked; }; then
    echo "notarytool can't load profile '$profile' because the keychain needs user interaction: the screen is locked, or this is running over SSH or from a background job." >&2
    echo "Unlock the Mac or run it from a logged-in session; the profile doesn't need to be stored again." >&2
  elif [[ "$profile_check" == *"No Keychain password item found"* ]]; then
    echo "notarytool keychain profile '$profile' is missing. Run:" >&2
    echo "  xcrun notarytool store-credentials $profile --key <p8> --key-id <ID> --issuer <UUID>" >&2
  else
    echo "notarytool couldn't use profile '$profile':" >&2
    printf '%s\n' "$profile_check" >&2
  fi
  echo "or pass --sign-only to sign and verify without notarizing." >&2
  exit 1
fi

service="$app/Contents/MacOS/claude-ledger-service"
codesign --force --timestamp --options runtime --entitlements "$root/entitlements/service.plist" --sign "$identity" "$service"
codesign --force --timestamp --options runtime --entitlements "$root/entitlements/app.plist" --sign "$identity" "$app"
codesign --verify --strict --verbose=2 "$service"
codesign --verify --strict --verbose=2 "$app"

if (( sign_only )); then
  spctl -a -vv -t exec "$app" || echo "spctl rejected (expected before notarization)"
  exit 0
fi

rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
rc=0
result="$(xcrun notarytool submit "$zip" --keychain-profile "$profile" --wait 2>&1)" || rc=$?
echo "$result"
if (( rc != 0 )) || ! grep -qE '^ *status: Accepted$' <<<"$result"; then
  id="$(awk '/^ *id:/ {print $2; exit}' <<<"$result")"
  if [[ -n "$id" ]]; then
    xcrun notarytool log "$id" --keychain-profile "$profile" || true
  fi
  echo "notarization failed (exit $rc)" >&2
  exit 1
fi

xcrun stapler staple "$app"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
final="$(spctl -a -vv -t exec "$app" 2>&1)" || true
echo "$final"
grep -q 'source=Notarized Developer ID' <<<"$final" || { echo "app is not accepted as Notarized Developer ID" >&2; exit 1; }
