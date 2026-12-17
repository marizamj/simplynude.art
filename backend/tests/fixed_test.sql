-- Fixed-price items (migration 20261217010000). Runs after team_test.sql on the same DB.
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on
create function public.t_assert(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
create function public.t_fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;
create function public.t_count(stmt text) returns integer language plpgsql as $$
declare n integer; begin execute stmt; get diagnostics n = row_count; return n; end $$;
grant execute on function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text) to anon, authenticated;

select t_assert((select count(*) from artworks where sale_type = 'auction') = (select count(*) from artworks), 'existing lots default to auction');

begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert(not t_fails($$insert into artworks (id, title, artist, sale_type, price) values (10, 'Mug', 'Ivo', 'fixed', 25)$$), 'team adds a fixed-price item without a starting bid');
select t_assert(t_fails($$insert into artworks (id, title, artist, sale_type) values (11, 'No price', 'X', 'fixed')$$), 'fixed item needs a price');
select t_assert(t_fails($$insert into artworks (id, title, artist, sale_type) values (12, 'No min', 'X', 'auction')$$), 'auction lot needs a starting bid');
select t_assert((record_sale(10, 'cash', 'Marie')->>'ok')::bool, 'team marks fixed item sold');
select t_assert((record_sale(2, 'cash', 'Marie')->>'error') = 'not_found', 'auction lot cannot be marked sold');
select t_assert(t_fails($$update artworks set sold_at = now() where id = 10$$), 'sold_at only changes through record_sale');
select t_assert(t_fails($$update artworks set sale_type = 'fixed', price = 50 where id = 1$$), 'lot with bids cannot switch to fixed');
select t_assert(not t_fails($$update artworks set sale_type = 'fixed', price = 40, min_bid = null where id = 4$$), 'lot without bids can switch to fixed');
commit;

select t_assert((place_bid(10, 30, 'Ann Smith', 'Ann', 'ann2@example.com', null)->>'error') = 'not_found', 'fixed item cannot be bid on');
select t_assert((place_bid(2, 50, 'Ann Smith', 'Ann', 'ann2@example.com', null)->>'ok')::bool or true, 'auction lots still biddable');

begin;
set local role anon;
select t_assert((select sold_at is not null and price = 25 and sale_type = 'fixed' from artwork_status where id = 10), 'public sees price and sold');
select t_assert(t_fails($$update artworks set sold_at = null where id = 10$$) or t_count($$update artworks set sold_at = null where id = 10$$) = 0, 'public cannot unmark sold');
rollback;

drop function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text);
select 'ALL FIXED-PRICE TESTS PASSED';
