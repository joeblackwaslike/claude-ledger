#!/bin/bash
# Claude Ledger phase 0 clean-account check. Run as test-user: bash /Users/Shared/ClaudeLedgerTest/check.sh
set -u
DIR=/Users/Shared/ClaudeLedgerTest
OUT="$DIR/results-$(date +%Y%m%d-%H%M%S).txt"
SOCK="$HOME/Library/Application Support/Claude Ledger/ledger.sock"
APP="$HOME/Applications/Claude Ledger.app"
LABEL=com.joeblackwaslike.ClaudeLedger.service
export PATH="$HOME/.local/bin:$PATH"

log() { echo "$*" | tee -a "$OUT"; }
ask() { local a; read -r -p "$1 [y/n] " a; log "ANSWER: $1 -> $a"; }
wait_enter() { read -r -p "$1 (press Enter when done) " _; }
quota_state() { curl -s --max-time 10 --unix-socket "$SOCK" http://x/quota | sed -E 's/"resetsAt":"[^"]*"/"resetsAt":"…"/g'; }
snapshot() {
  log "--- snapshot: $1"
  log "health: $(curl -s --max-time 3 --unix-socket "$SOCK" http://x/health || echo 'no answer')"
  log "quota: $(quota_state || echo 'no answer')"
  log "service process: $(pgrep -fl claude-ledger-service || echo none)"
  log "launchd: $(launchctl print "gui/$(id -u)/$LABEL" 2>&1 | grep -E 'state =|program =|last exit' | tr -s ' ' | tr '\n' ';')"
}

touch "$OUT"; chmod 644 "$OUT"
log "user=$(id -un) macOS=$(sw_vers -productVersion) time=$(date)"

if ! command -v claude >/dev/null; then
  log "Installing Claude Code (official installer)…"
  curl -fsSL https://claude.ai/install.sh | bash >>"$OUT" 2>&1
fi
log "claude: $(claude --version 2>&1)"
if ! claude auth status >/dev/null 2>&1; then
  echo "Sign in to Claude Code in the browser window that opens."
  claude auth login
fi
log "auth status exit: $(claude auth status >/dev/null 2>&1; echo $?)"
log "keychain item present: $(security find-generic-password -s 'Claude Code-credentials' >/dev/null 2>&1 && echo yes || echo no)"

log "Installing the app as if downloaded…"
mkdir -p "$HOME/Applications"
rm -rf "$APP"
ditto -x -k "$DIR/Claude Ledger.zip" "$HOME/Applications"
xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$APP"
log "gatekeeper: $(spctl -a -vv -t exec "$APP" 2>&1 | tr '\n' ' ')"
open "$APP"
echo
echo "1. If macOS asks whether to open an app downloaded from the internet, click Open."
wait_enter "2. Click the Claude Ledger item in the menu bar, then 'Register service'. If it says 'Approve in Login Items', click 'Open Login Items settings' and turn it on."
sleep 5
snapshot "after register"
ask "Did ANY password or Keychain dialog appear so far (other than 'open downloaded app' and Login Items)?"
ask "Does the menu bar title show a percentage (like 'wk 21%' or '5h 11%')?"
wait_enter "3. Click the menu bar item, then 'Open dashboard'. Look at the page."
ask "Does the dashboard show both 'GET ok' and 'POST ok'?"

echo
echo "Now the Sign in test. This signs Claude Code out in this test account only."
claude auth logout >>"$OUT" 2>&1
sleep 2
log "quota after logout: $(quota_state)"
wait_enter "4. Click the menu bar item, then 'Sign in', and finish signing in in the browser (if it asks for a code, paste it into the app's field)."
sleep 5
log "auth status exit after app sign-in: $(claude auth status >/dev/null 2>&1; echo $?)"
snapshot "after app sign-in"
ask "Did the Sign in button complete the login?"
ask "Did ANY password or Keychain dialog appear during sign-in?"

echo
echo "Done. Results saved to $OUT"
echo "Leave this account logged in (fast user switch back to joe) so the token-refresh check can run later."
