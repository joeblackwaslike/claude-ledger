#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
stubs="$(mktemp -d)"
trap 'rm -rf "$stubs"' EXIT

for tool in codesign ditto spctl; do
  printf '#!/bin/sh\nexit 0\n' > "$stubs/$tool"
done
cat > "$stubs/xcrun" <<'EOF'
#!/bin/sh
case "$2" in
  history) exit 0 ;;
  submit) printf '  id: abc-123\n  status: Invalid\n'; exit 1 ;;
  log) echo "LOG_CALLED $3"; exit 0 ;;
esac
exit 0
EOF
chmod +x "$stubs"/*

rc=0
out="$(PATH="$stubs:$PATH" "$root/spike/scripts/sign-notarize.sh" 2>&1)" || rc=$?

(( rc == 1 )) || { echo "FAIL: expected exit 1, got $rc"; echo "$out"; exit 1; }
grep -q 'status: Invalid' <<<"$out" || { echo "FAIL: submit result not echoed"; echo "$out"; exit 1; }
grep -q 'LOG_CALLED abc-123' <<<"$out" || { echo "FAIL: notarytool log not called"; echo "$out"; exit 1; }
echo "PASS: failed submission exits 1 and prints the log"
