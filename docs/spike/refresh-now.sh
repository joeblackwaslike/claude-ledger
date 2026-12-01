#!/bin/bash
# Claude Ledger phase 0 token-refresh check, fast version. Run as test-user only.
# Marks Claude Code's stored token as expired, lets Claude Code refresh it, then checks the service still reads it.
set -u
DIR=/Users/Shared/ClaudeLedgerTest
OUT="$DIR/refresh-now-$(date +%Y%m%d-%H%M%S).txt"
SOCK="$HOME/Library/Application Support/Claude Ledger/ledger.sock"
SVC='Claude Code-credentials'
export PATH="$HOME/.local/bin:$PATH"

log() { echo "$*" | tee -a "$OUT"; }
creds() { security find-generic-password -s "$SVC" -w 2>/dev/null; }
timed_quota() {
  local t0=$(date +%s) q
  q=$(curl -s --max-time 10 --unix-socket "$SOCK" http://x/quota | sed -E 's/"resetsAt":"[^"]*"/"resetsAt":"…"/g')
  echo "${q:-no answer within 10s} (took $(( $(date +%s) - t0 ))s)"
}

[ "$(id -un)" = test-user ] || { echo "Run this as test-user only."; exit 1; }
touch "$OUT"; chmod 644 "$OUT"
log "user=$(id -un) start=$(date)"
before=$(creds)
[ -z "$before" ] && { log "ERROR: no Claude Code credentials in the Keychain"; exit 1; }
acct=$(security find-generic-password -s "$SVC" 2>/dev/null | sed -nE 's/.*"acct"<blob>="(.*)"/\1/p')
[ -z "$acct" ] && { log "ERROR: could not read the Keychain item's account name"; exit 1; }
old_token=$(echo "$before" | /usr/bin/jq -r '.claudeAiOauth.accessToken')

security add-generic-password -U -s "$SVC" -a "$acct" -w "$(echo "$before" | /usr/bin/jq -c '.claudeAiOauth.expiresAt = 0')"
log "marked token expired"
claude -p "Reply with the single word ok" >>"$OUT" 2>&1
new_token=$(creds | /usr/bin/jq -r '.claudeAiOauth.accessToken')
log "Claude Code refreshed the token: $([ "$new_token" != "$old_token" ] && echo yes || echo NO)"
log "quota right after refresh: $(timed_quota)"
sleep 35
log "quota 35s later: $(timed_quota)"
echo
read -r -p "Did ANY password or Keychain dialog appear? [y/n] " a
log "ANSWER: dialog during refresh -> $a"
echo "Done. Results saved to $OUT"
