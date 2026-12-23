-- Sales desk (migration 20261217020000). Runs after fixed_test.sql on the same DB.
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

insert into team_members (email, role) values ('desk@example.com', 'desk');
insert into artworks (id, title, artist, sale_type, price, visible) values (20, 'Tote', 'Mo', 'fixed', 15, true), (21, 'Zine', 'Mo', 'fixed', 8, false);
select t_assert((select role from team_members where email = 'marie@example.com') = 'admin', 'existing team member became admin');

-- ── Desk account ─────────────────────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"desk@example.com"}';
select t_assert(public.is_desk() and not public.is_team(), 'desk is desk, not admin');
select t_assert((select count(*) from artworks where id = 21) = 1, 'desk sees hidden fixed items');
select t_assert(t_fails($$insert into artworks (id, title, artist, sale_type, price) values (30, 'x', 'y', 'fixed', 5)$$), 'desk cannot add lots');
select t_assert(t_count($$update artworks set price = 1 where id = 20$$) = 0 or t_fails($$update artworks set price = 1 where id = 20$$), 'desk cannot edit lots');
select t_assert(t_count($$update artworks set visible = false where id = 20$$) = 0 or t_fails($$update artworks set visible = false where id = 20$$), 'desk cannot hide lots');
select t_assert((select count(*) from submissions) = 0, 'desk sees no submissions');
select t_assert((record_sale(20, 'bitcoin', 'Anna')->>'error') = 'bad_payment', 'unknown payment method rejected');
select t_assert((record_sale(20, 'tikkie', '  ')->>'error') = 'bad_name', 'handler name required');
select t_assert((record_sale(20, 'tikkie', ' Anna ', '')->>'ok')::bool, 'desk records a sale');
select t_assert((select s.paid_via = 'tikkie' and s.sold_by = 'Anna' and s.sale_note is null and a.sold_at is not null from artworks a join sales s on s.artwork_id = a.id where a.id = 20), 'sale details stored, name trimmed');
select t_assert((select count(*) from sales) >= 1, 'desk reads sale details');
select t_assert((record_sale(20, 'cash', 'Ben')->>'error') = 'sold_out', 'cannot sell more than there are');
select t_assert((record_sale(20, 'cash', 'Ben')->>'sold_by') = 'Anna', 'double sale reports who sold it');
select t_assert((record_sale(1, 'cash', 'Ben')->>'error') = 'not_found', 'auction lot cannot be sold at the desk');
select t_assert((undo_sale((select id from sales where artwork_id = 20))->>'ok')::bool, 'desk undoes a sale');
select t_assert((select sold_at is null from artworks where id = 20) and not exists (select 1 from sales where artwork_id = 20), 'undo clears details');
select t_assert((record_sale(20, 'other', 'Ben', 'paid by card reader at the bar')->>'ok')::bool, 'other with a note');
commit;

-- ── Public and strangers ─────────────────────────────────────────────
begin;
set local role anon;
select t_assert(t_fails($$select record_sale(20, 'cash', 'x')$$), 'anon cannot record sales');
select t_assert(t_fails($$select sold_by from artwork_status$$), 'public view has no handler name');
select t_assert(t_fails($$select * from sales$$), 'public cannot read sale details');
select t_assert(t_fails($$select sold_by from artworks$$) and t_fails($$select paid_via from artworks$$), 'sale details are not on the public artworks table');
select t_assert((select sold_at is not null from artwork_status where id = 20), 'public sees it sold');
rollback;
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"stranger@example.com"}';
select t_assert((record_sale(21, 'cash', 'x')->>'error') = 'forbidden', 'stranger cannot record sales');
select t_assert((undo_sale((select max(id) from sales))->>'error') = 'forbidden', 'stranger cannot undo sales');
select t_assert((select count(*) from artworks where id = 21) = 0, 'stranger does not see hidden items');
select t_assert((select count(*) from sales) = 0, 'stranger sees no sale details');
rollback;

-- ── Admin can use the desk too ───────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert((record_sale(21, 'cash', 'Marie')->>'ok')::bool, 'admin records a sale');
rollback;

select t_assert((select sum(sold_count) from artworks) = (select sum(count) from sales), 'every piece counted');

-- ── The exact writes admin.html sends ────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert(not t_fails($$insert into artworks (id, title, artist, medium, size, description, image_url, visible, sale_type, images, min_bid, step, price, quantity)
  values (40, 'A', 'B', null, null, null, null, false, 'auction', '{https://x.test/2.jpg,https://x.test/3.jpg}', 50, 10, null, 1)$$), 'admin page: new auction lot with extra photos');
select t_assert(t_fails($$insert into artworks (id, title, artist, min_bid, images) values (42, 'A', 'B', 10, array_fill('https://x.test/a.jpg'::text, array[13]))$$), 'at most 12 extra photos');
select t_assert(not t_fails($$insert into artworks (id, title, artist, medium, size, description, image_url, visible, sale_type, price, min_bid)
  values (41, 'C', 'D', null, null, null, null, false, 'fixed', 12.5, null)$$), 'admin page: new fixed item');
select t_assert(t_count($$update artworks set title = 'A2', artist = 'B', medium = null, size = null, description = null, image_url = null,
  visible = true, sale_type = 'auction', min_bid = 60, step = 5, price = null where id = 40$$) = 1, 'admin page: edit auction lot');
select t_assert(t_count($$update artworks set title = 'C2', artist = 'D', medium = null, size = null, description = null, image_url = null,
  visible = true, sale_type = 'fixed', price = 15, min_bid = null where id = 41$$) = 1, 'admin page: edit fixed item');
select t_assert(t_count($$update artworks set visible = false where id = 40$$) = 1, 'admin page: hide');
select t_assert((select count(*) from artworks where id in (40, 41)) = 2, 'admin reads hidden lots');
rollback;
begin;
set local role anon;
select t_assert((select count(*) from artworks where not visible) = 0, 'anon still sees only visible lots');
rollback;


-- ── Quantity ─────────────────────────────────────────────────────────
insert into artworks (id, title, artist, sale_type, price, quantity, visible) values (25, 'Print', 'Lu', 'fixed', 20, 3, true);
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"desk@example.com"}';
select t_assert((record_sale(25, 'cash', 'Anna')->>'left')::int = 2, 'first of 3 sold, 2 left');
select t_assert((select sold_count = 1 and sold_at is null from artworks where id = 25), 'still available after one sale');
select t_assert((record_sale(25, 'tikkie', 'Ben')->>'left')::int = 1, 'second sold, 1 left');
select t_assert((record_sale(25, 'card', 'Anna')->>'left')::int = 0, 'last one sold');
select t_assert((select sold_count = 3 and sold_at is not null from artworks where id = 25), 'sold out');
select t_assert((record_sale(25, 'cash', 'Cy')->>'error') = 'sold_out', 'no fourth sale');
select t_assert((select count(*) from sales where artwork_id = 25) = 3 and (select sum(amount) from sales where artwork_id = 25) = 60, 'three sales rows with amounts');
select t_assert((undo_sale((select max(id) from sales where artwork_id = 25))->>'ok')::bool, 'undo one');
select t_assert((select sold_count = 2 and sold_at is null from artworks where id = 25), 'available again after undo');
commit;

-- Several pieces at once
insert into artworks (id, title, artist, sale_type, price, quantity, visible) values (27, 'Stickers', 'Lu', 'fixed', 2.5, 10, true);
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"desk@example.com"}';
select t_assert((record_sale(27, 'cash', 'Anna', null, 4)->>'left')::int = 6, '4 sold at once, 6 left');
select t_assert((select count = 4 and amount = 10 from sales where artwork_id = 27), 'one sale row: count 4, amount 4 x price');
select t_assert((select sold_count from artworks where id = 27) = 4, 'sold_count up by 4');
select t_assert((record_sale(27, 'cash', 'Anna', null, 7)->>'error') = 'not_enough', 'cannot sell more than are left');
select t_assert((record_sale(27, 'cash', 'Anna', null, 7)->>'left')::int = 6, 'not_enough says how many are left');
select t_assert((record_sale(27, 'cash', 'Anna', null, 0)->>'error') = 'bad_count', 'count must be at least 1');
select t_assert((record_sale(27, 'tikkie', 'Ben', null, 6)->>'left')::int = 0, 'the rest in one go');
select t_assert((select sold_at is not null from artworks where id = 27), 'sold out');
select t_assert((undo_sale((select id from sales where artwork_id = 27 and count = 4))->>'count')::int = 4, 'undo takes the whole purchase back');
select t_assert((select sold_count = 6 and sold_at is null from artworks where id = 27), '4 back in stock');
commit;
begin;
set local role anon;
select t_assert((select quantity - sold_count from artwork_status where id = 25) = 1, 'public sees how many are left');
rollback;
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert(t_fails($$update artworks set quantity = 1 where id = 25$$), 'quantity cannot go below what is sold');
select t_assert(t_count($$update artworks set quantity = 2 where id = 25$$) = 1, 'team lowers quantity');
select t_assert((select sold_at is not null from artworks where id = 25), 'lowering quantity to what is sold makes it sold out');
select t_assert(t_count($$update artworks set quantity = 5 where id = 25$$) = 1, 'team raises quantity');
select t_assert((select sold_at is null from artworks where id = 25), 'raising quantity makes it available');
select t_assert(t_fails($$update artworks set sold_count = 0 where id = 25$$), 'sold_count only changes through sales');
select t_assert(t_fails($$update artworks set sale_type = 'auction', min_bid = 10, price = null, quantity = 1 where id = 25$$), 'item with sales cannot become an auction lot');
select t_assert(t_fails($$insert into artworks (id, title, artist, min_bid, quantity) values (26, 'A', 'B', 10, 3)$$), 'auction lots have quantity 1');
rollback;

drop function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text);
select 'ALL SALES DESK TESTS PASSED';
