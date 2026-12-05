#!/usr/bin/env bash
set -euo pipefail
out="${1:?usage: build-web.sh <outdir>}"
cd "$(dirname "$0")/.."
mkdir -p "$out"
bun build web/src/main.ts --target browser --minify --outfile "$out/app.js"
cp web/index.html web/app.css "$out/"
