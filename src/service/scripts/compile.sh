#!/usr/bin/env bash
set -euo pipefail
service="$(cd "$(dirname "$0")/.." && pwd)"
out="${1:?usage: compile.sh <outfile>}"
[[ "$(bun --version)" == "1.4.4" ]] || { echo "bun 1.4.4 required, found $(bun --version)" >&2; exit 1; }
bun build --compile "$service/src/main.ts" --outfile "$out"
