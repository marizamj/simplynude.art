#!/usr/bin/env bash
# Creates a scratch DB that mimics Supabase roles, applies the migration, runs tests.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp=$(mktemp -d); cp -r "$here/supabase" "$here/tests" "$tmp/"; chmod -R a+rX "$tmp"
su postgres -c "psql -q -v ON_ERROR_STOP=1 -f $tmp/tests/setup_roles.sql" 2>&1 | grep -v NOTICE || true
for m in "$tmp"/supabase/migrations/*.sql; do su postgres -c "psql -q -v ON_ERROR_STOP=1 -d auction_test -f $m"; done
su postgres -c "psql -q -d auction_test -f $tmp/tests/db_test.sql" 2>&1
su postgres -c "psql -q -d auction_test -f $tmp/tests/team_test.sql" 2>&1
su postgres -c "psql -q -d auction_test -f $tmp/tests/fixed_test.sql" 2>&1
su postgres -c "psql -q -d auction_test -f $tmp/tests/sales_test.sql" 2>&1
su postgres -c "psql -q -d auction_test -f $tmp/tests/delete_test.sql" 2>&1
