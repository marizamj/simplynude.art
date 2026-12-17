-- Deleting lots and submissions (migration 20261217050000). Runs last on the same DB.
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on
create function public.t_assert(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
create function public.t_fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;
grant execute on function public.t_assert(boolean, text), public.t_fails(text) to anon, authenticated;

insert into artworks (id, title, artist, min_bid, step) values (60, 'Spare', 'X', 10, 1);
insert into artworks (id, title, artist, sale_type, price, quantity, sold_count) values (61, 'Mugs', 'Y', 'fixed', 5, 4, 1);
insert into sales (artwork_id, paid_via, sold_by, amount) values (61, 'cash', 'Anna', 5);
insert into submissions (id, artist_name, email, title, medium, sale_type, delivery, attending, lot_id)
values ('00000000-0000-0000-0000-000000000060', 'Zed', 'zed@example.com', 'Spare', 'Ink', 'auction', 'bring', 'yes', 60),
       ('00000000-0000-0000-0000-000000000061', 'Spam', 'spam@example.com', 'Junk', 'Ink', 'auction', 'bring', 'no', null);

-- Desk and strangers can't delete anything
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"desk@example.com"}';
select t_assert((delete_lot(60)->>'error') = 'forbidden', 'desk cannot delete lots');
select t_assert((delete_submission('00000000-0000-0000-0000-000000000061')->>'error') = 'forbidden', 'desk cannot delete submissions');
set local request.jwt.claims = '{"email":"stranger@example.com"}';
select t_assert((delete_lot(60)->>'error') = 'forbidden', 'stranger cannot delete lots');
rollback;
begin;
set local role anon;
select t_assert(t_fails($$select delete_lot(60)$$), 'public cannot delete lots');
select t_assert(t_fails($$delete from artworks where id = 60$$), 'public cannot delete rows directly');
rollback;

-- Team
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert((delete_lot(1)->>'error') = 'has_bids', 'lot with bids cannot be deleted');
select t_assert((delete_lot(61)->>'error') = 'sold', 'item with sales cannot be deleted');
select t_assert((delete_lot(999)->>'error') = 'not_found', 'unknown lot');
select t_assert((delete_lot(60)->>'ok')::bool, 'team deletes a lot without bids');
select t_assert(t_fails($$delete from artworks where id = 2$$), 'no direct deletes, only through delete_lot');
commit;
select t_assert((select lot_id is null from submissions where id = '00000000-0000-0000-0000-000000000060'), 'linked submission is unlinked, not deleted');
select t_assert((select count(*) from bids where artwork_id = 1) > 0, 'bids untouched');

begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert((delete_submission('00000000-0000-0000-0000-000000000061')->>'ok')::bool, 'team deletes a submission');
select t_assert((delete_submission('00000000-0000-0000-0000-000000000061')->>'error') = 'not_found', 'already deleted');
commit;
select t_assert(not exists (select 1 from submissions where id = '00000000-0000-0000-0000-000000000061'), 'submission gone');

drop function public.t_assert(boolean, text), public.t_fails(text);
select 'ALL DELETE TESTS PASSED';
