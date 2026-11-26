#!/usr/bin/env bash
# 30 people bid the same amount on the same lot at the same moment: exactly one must win.
set -euo pipefail
q() { su postgres -c "psql -qtA -d auction_test -c \"$1\""; }
q "delete from bids; delete from bidders; update settings set closes_at = now() + interval '1 hour'; update artworks set closes_at = null, min_bid = 100, step = 10 where id = 1;"
out=$(mktemp); chmod 666 "$out"
for i in $(seq 1 30); do
  su postgres -c "psql -qtA -d auction_test -c \"select place_bid(1, 100, 'Person $i', 'P$i', 'p$i@example.com', '+3161234$(printf %04d $i)')->>'ok'\" >> $out" &
done
wait
wins=$(grep -c true "$out" || true); losses=$(grep -c false "$out" || true)
echo "wins=$wins losses=$losses"
[ "$wins" = 1 ] && [ "$losses" = 29 ] && echo "CONCURRENCY TEST PASSED" || { echo "CONCURRENCY TEST FAILED"; exit 1; }
# Escalating parallel bids: every accepted bid must be >= previous top + step
for i in $(seq 1 30); do
  su postgres -c "psql -qtA -d auction_test -c \"select place_bid(1, $((100 + i*10)), 'Person $i', 'P$i', 'q$i@example.com', '+3162234$(printf %04d $i)')\" > /dev/null" &
done
wait
bad=$(q "select count(*) from (select amount - lag(amount) over (order by id) d from bids where artwork_id=1) x where d < 10")
echo "accepted bids violating step: $bad"; [ "$bad" = 0 ] && echo "ORDERING TEST PASSED"
