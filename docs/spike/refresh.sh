#!/bin/bash
# Claude Ledger phase 0 token-refresh check. Run as test-user: bash /Users/Shared/ClaudeLedgerTest/refresh.sh
# Waits until Claude Code's access token expires, lets Claude Code refresh it, then checks the service still reads it.
set -u
DIR=/Users/Shared/ClaudeLedgerTest
OUT="$DIR/refresh-$(date +%Y%m%d-%H%M%S).txt"
SOCK="$HOME/Library/Application Support/Claude Ledger/ledger.sock"
export PATH="$HOME/.local/bin:$PATH"

log() { echo "$*" | tee -a "$OUT"; }
expires_ms() { security find-generic-password -s 'Claude Code-credentials' -w 2>/dev/null | /usr/bin/jq -r '.claudeAiOauth.expiresAt // empty'; }
quota() { curl -s --max-time 10 --unix-socket "$SOCK" http://x/quota | sed -E 's/"resetsAt":"[^"]*"/"resetsAt":"…"/g'; }

touch "$OUT"; chmod 644 "$OUT"
log "user=$(id -un) start=$(date)"
before=$(expires_ms)
[ -z "$before" ] && { log "ERROR: no expiresAt in the Keychain item"; exit 1; }
wait_s=$(( before / 1000 - $(date +%s) + 60 ))
log "token expires at $(date -r $((before / 1000)))"
log "quota before: $(quota)"
if [ "$wait_s" -gt 0 ]; then
  echo "Waiting about $((wait_s / 60)) minutes for the token to expire. Leave this window open and switch back to joe."
  sleep "$wait_s"
fi
log "expired; running claude -p so Claude Code refreshes the token"
claude -p "Reply with the single word ok" >>"$OUT" 2>&1
after=$(expires_ms)
log "expiresAt changed: $([ "$after" != "$before" ] && echo yes || echo no) (new expiry $(date -r $((after / 1000))))"
start=$(date +%s)
log "quota after refresh: $(quota) (took $(( $(date +%s) - start ))s)"
sleep 300
log "quota 5 min later: $(quota)"
echo
read -r -p "Did ANY password or Keychain dialog appear while you were away? [y/n] " a
log "ANSWER: dialog during refresh -> $a"
echo "Done. Results saved to $OUT"
