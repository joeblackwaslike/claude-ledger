#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data
MIDNIGHT=$(date -j -f '%Y-%m-%d %H:%M:%S' "$(date +%F) 00:00:00" +%s)
FROM="${1:-$(date -u -r "$MIDNIGHT" +%Y-%m-%dT%H:%M:%SZ)}"
TO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
sqlite3 "$HOME/Library/Application Support/Claude Ledger/ledger.db" ".backup 'data/ledger.db'"
bun timeline.ts data/ledger.db "$FROM" "$TO" ALL > data/timeline.json
bun sess-meta.ts "$HOME/.claude/projects" data/timeline.json > /dev/null
bun agent-detail.ts "$HOME/.claude/projects" data/timeline.json data/agents-detail.json
bun gen-timeline.ts base.html data/timeline.json timeline.html data/agents-detail.json
echo "wrote $(pwd)/timeline.html"
