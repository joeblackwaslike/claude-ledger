#!/usr/bin/env bash
input="$(cat)"
{ mkdir -p "$HOME/.claude/quota-ledger"; printf '%s' "$input" | jq -c '{ts: (now | todate), source: "statusline", session: .session_id, model: (.model.id // .model.display_name), rate_limits: .rate_limits}' >> "$HOME/.claude/quota-ledger/statusline.jsonl"; } 2>/dev/null || true
printf '%s' "$input" | exec bunx -y ccstatusline@latest
