#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
PGPASSWORD=test psql -q -h 127.0.0.1 -U postgres -d auction_test -f tests/e2e_seed.sql
npx deno run -A tests/e2e_server.ts > /tmp/e2e_server.log 2>&1 &
srv=$!; trap "kill $srv 2>/dev/null" EXIT
for i in $(seq 1 60); do grep -q ready /tmp/e2e_server.log && break; sleep 1; done
NODE_PATH=${NODE_PATH:-/opt/npm-tools/node_modules} node tests/e2e.mjs
