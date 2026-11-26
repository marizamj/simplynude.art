#!/usr/bin/env bash
# Runs every test: DB unit tests, concurrency, validation/notification unit tests, integration.
# Needs: a local Postgres 15+ where you can `su postgres`, and Deno (npx deno works).
set -euo pipefail
cd "$(dirname "$0")/.."
echo "── DB tests";            ./tests/run_db_tests.sh 2>&1 | grep -E "FAIL|PASSED|ERROR"
echo "── Concurrency";         ./tests/concurrency_test.sh
echo "── Fresh DB for integration"
./tests/run_db_tests.sh >/dev/null 2>&1 || true
su postgres -c "psql -qtA -d auction_test -c 'truncate notifications, bids, bidders, artworks, settings restart identity cascade'"
echo "── Deno tests";          npx deno test -A tests/ 2>&1 | grep -E "^\S.*(ok|FAILED)|passed|failed" | sed 's/\x1b\[[0-9;]*m//g'
