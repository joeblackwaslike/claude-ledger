#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stubs="$work/stubs"
mkdir -p "$stubs" "$work/dist/Claude Ledger.app/Contents/MacOS"

for tool in codesign ditto; do
  printf '#!/bin/sh\nexit 0\n' > "$stubs/$tool"
done
cat > "$stubs/spctl" <<'SH'
#!/bin/sh
echo "$3: accepted"
echo "source=Notarized Developer ID"
exit 0
SH
cat > "$stubs/ioreg" <<'SH'
#!/bin/sh
if [ "${STUB_LOCKED:-absent}" = absent ]; then
  printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>IOConsoleUsers</key><array><dict/></array></dict></plist>'
else
  printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>IOConsoleUsers</key><array><dict><key>CGSSessionScreenIsLocked</key><%s/></dict></array></dict></plist>' "$STUB_LOCKED"
fi
SH
cat > "$stubs/xcrun" <<'SH'
#!/bin/sh
case "$2" in
  history)
    case "${STUB_HISTORY:-ok}" in
      locked) echo "Error: An error occurred while accessing the keychain. User interaction is not allowed." >&2; exit 69 ;;
      missing) echo "Error: No Keychain password item found for profile: claude-ledger-notary" >&2; exit 69 ;;
      offline) echo "Error: The Internet connection appears to be offline." >&2; exit 1 ;;
    esac
    exit 0 ;;
  submit) printf '  id: abc-123\n  status: %s\n' "${STUB_STATUS:-Invalid}"; [ "${STUB_STATUS:-Invalid}" = Accepted ] && exit 0 || exit 1 ;;
  log) echo "LOG_CALLED $3"; exit 0 ;;
  staple) echo "STAPLE_CALLED"; exit 0 ;;
esac
exit 0
SH
chmod +x "$stubs"/*
info="$work/dist/Claude Ledger.app/Contents/Info.plist"
set_bundle_id() { printf '{"CFBundleIdentifier":"%s"}' "$1" | plutil -convert xml1 -o "$info" -; }
set_bundle_id com.joeblackwaslike.ClaudeLedger

run() { DIST_DIR="$work/dist" PATH="$stubs:$PATH" "$root/scripts/sign-notarize.sh" 2>&1; }

rc=0
out="$(STUB_HISTORY=locked run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: locked keychain should stop, got $rc"; echo "$out"; exit 1; }
grep -q 'screen is locked' <<<"$out" || { echo "FAIL: locked keychain not named"; echo "$out"; exit 1; }
grep -q 'store-credentials' <<<"$out" && { echo "FAIL: locked keychain told to re-store credentials"; echo "$out"; exit 1; }
grep -q 'is missing' <<<"$out" && { echo "FAIL: locked keychain called missing"; echo "$out"; exit 1; }
echo "PASS: a locked keychain says so instead of 'missing'"

rc=0
out="$(STUB_HISTORY=missing STUB_LOCKED=true run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: locked screen should stop, got $rc"; echo "$out"; exit 1; }
grep -q 'screen is locked' <<<"$out" || { echo "FAIL: 'not found' on a locked screen not blamed on the lock"; echo "$out"; exit 1; }
grep -q 'store-credentials' <<<"$out" && { echo "FAIL: locked screen told to re-store credentials"; echo "$out"; exit 1; }
echo "PASS: 'not found' while the screen is locked names the lock"

rc=0
out="$(STUB_HISTORY=offline STUB_LOCKED=true run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: other error while locked should stop, got $rc"; echo "$out"; exit 1; }
grep -q 'appears to be offline' <<<"$out" || { echo "FAIL: other error hidden behind the lock message"; echo "$out"; exit 1; }
grep -q 'screen is locked' <<<"$out" && { echo "FAIL: other error blamed on the lock"; echo "$out"; exit 1; }
echo "PASS: other errors while locked are shown as is"

rc=0
out="$(STUB_HISTORY=missing run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: missing profile should stop, got $rc"; echo "$out"; exit 1; }
grep -q 'is missing' <<<"$out" || { echo "FAIL: missing profile not named"; echo "$out"; exit 1; }
grep -q 'store-credentials' <<<"$out" || { echo "FAIL: no store-credentials hint"; echo "$out"; exit 1; }
grep -q 'screen is locked' <<<"$out" && { echo "FAIL: missing profile blamed on a locked screen"; echo "$out"; exit 1; }
echo "PASS: a missing profile says how to create it"

rc=0
out="$(STUB_HISTORY=offline run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: other notarytool errors should stop, got $rc"; echo "$out"; exit 1; }
grep -q 'appears to be offline' <<<"$out" || { echo "FAIL: notarytool error not shown"; echo "$out"; exit 1; }
echo "PASS: other notarytool errors are shown as is"

set_bundle_id com.joeblackwaslike.ClaudeLedger.dev
rc=0
out="$(STUB_STATUS=Accepted run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: dev bundle should be refused, got $rc"; echo "$out"; exit 1; }
grep -q 'STAPLE_CALLED' <<<"$out" && { echo "FAIL: dev bundle was stapled"; exit 1; }
grep -q 'not a release bundle' <<<"$out" || { echo "FAIL: no refusal message"; echo "$out"; exit 1; }
echo "PASS: development bundle is refused"
set_bundle_id com.joeblackwaslike.ClaudeLedger

rc=0
out="$(STUB_STATUS=Invalid run)" || rc=$?
(( rc == 1 )) || { echo "FAIL: expected exit 1, got $rc"; echo "$out"; exit 1; }
grep -q 'status: Invalid' <<<"$out" || { echo "FAIL: submit result not echoed"; echo "$out"; exit 1; }
grep -q 'LOG_CALLED abc-123' <<<"$out" || { echo "FAIL: notarytool log not called"; echo "$out"; exit 1; }
echo "PASS: failed submission exits 1 and prints the log"

rc=0
out="$(STUB_STATUS=Accepted run)" || rc=$?
(( rc == 0 )) || { echo "FAIL: expected exit 0, got $rc"; echo "$out"; exit 1; }
grep -q 'STAPLE_CALLED' <<<"$out" || { echo "FAIL: stapler not called"; echo "$out"; exit 1; }
grep -q 'source=Notarized Developer ID' <<<"$out" || { echo "FAIL: spctl result not shown"; echo "$out"; exit 1; }
echo "PASS: accepted submission staples and verifies"
