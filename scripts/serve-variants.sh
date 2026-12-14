#!/usr/bin/env bash
# Serves the design variants on 127.0.0.1 from a folder of symlinks that holds only what the pages load, so the
# project root (with .env) is never served. Usage: bash scripts/serve-variants.sh [port], default 8765.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
port="${1:-8765}"
serve="${TMPDIR:-/tmp}/gerlines-variants-root"
maplibre="$root/apps/web/node_modules/maplibre-gl"

if [[ ! -d "$maplibre" ]]; then
  echo "FAIL  $maplibre not found. Run: pnpm install"
  exit 1
fi

rm -rf "$serve"
mkdir -p "$serve/apps/web/node_modules"
ln -s "$root/design" "$serve/design"
ln -s "$root/apps/web/public" "$serve/apps/web/public"
ln -s "$(cd "$maplibre" && pwd -P)" "$serve/apps/web/node_modules/maplibre-gl"

echo "Design variants: http://127.0.0.1:$port/design/variants/index.html"
cd "$serve"
exec python3 -m http.server "$port" --bind 127.0.0.1
