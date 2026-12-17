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
# Sales desk: 20 phones sell the same 3-piece item at once: exactly 3 sales, never more.
desk="set role authenticated; set request.jwt.claims = '{\\\"email\\\":\\\"desk@example.com\\\"}';"
q "insert into team_members (email, role) values ('desk@example.com', 'desk') on conflict do nothing; delete from sales where artwork_id = 70; delete from artworks where id = 70; insert into artworks (id, title, artist, sale_type, price, quantity) values (70, 'Prints', 'X', 'fixed', 10, 3);"
out=$(mktemp); chmod 666 "$out"
for i in $(seq 1 20); do
  su postgres -c "psql -qtA -d auction_test -c \"$desk select record_sale(70, 'cash', 'P$i')->>'ok'\" >> $out" &
done
wait
sold=$(grep -c true "$out" || true); state=$(q "select sold_count || '/' || (select count(*) from sales where artwork_id = 70) || '/' || (sold_at is not null) from artworks where id = 70")
echo "desk sales accepted=$sold state=$state"
[ "$sold" = 3 ] && [ "$state" = "3/3/true" ] && echo "DESK SALES TEST PASSED" || { echo "DESK SALES TEST FAILED"; exit 1; }
# 10 taps on Undo for the same sale at once: it's undone exactly once.
sale=$(q "select max(id) from sales where artwork_id = 70")
out=$(mktemp); chmod 666 "$out"
for i in $(seq 1 10); do
  su postgres -c "psql -qtA -d auction_test -c \"$desk select undo_sale($sale)->>'ok'\" >> $out" &
done
wait
undone=$(grep -c true "$out" || true); state=$(q "select sold_count || '/' || (select count(*) from sales where artwork_id = 70) || '/' || (sold_at is not null) from artworks where id = 70")
echo "undos accepted=$undone state=$state"
[ "$undone" = 1 ] && [ "$state" = "2/2/false" ] && echo "DESK UNDO TEST PASSED" || { echo "DESK UNDO TEST FAILED"; exit 1; }
# 10 phones each sell 2 of a 5-piece item at once: 2 + 2 go through, nobody oversells.
q "delete from sales where artwork_id = 71; delete from artworks where id = 71; insert into artworks (id, title, artist, sale_type, price, quantity) values (71, 'Mugs', 'X', 'fixed', 10, 5);"
out=$(mktemp); chmod 666 "$out"
for i in $(seq 1 10); do
  su postgres -c "psql -qtA -d auction_test -c \"$desk select record_sale(71, 'cash', 'P$i', null, 2)->>'ok'\" >> $out" &
done
wait
ok2=$(grep -c true "$out" || true); state=$(q "select sold_count || '/' || (select sum(count) from sales where artwork_id = 71) from artworks where id = 71")
echo "multi-piece sales accepted=$ok2 state=$state"
[ "$ok2" = 2 ] && [ "$state" = "4/4" ] && echo "DESK MULTI-PIECE TEST PASSED" || { echo "DESK MULTI-PIECE TEST FAILED"; exit 1; }
