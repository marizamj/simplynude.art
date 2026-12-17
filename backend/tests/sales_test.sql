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
select t_assert((record_sale(20, 'cash', 'Ben')->>'error') = 'already_sold', 'cannot sell twice');
select t_assert((record_sale(20, 'cash', 'Ben')->>'sold_by') = 'Anna', 'double sale reports who sold it');
select t_assert((record_sale(1, 'cash', 'Ben')->>'error') = 'not_found', 'auction lot cannot be sold at the desk');
select t_assert((undo_sale(20)->>'ok')::bool, 'desk undoes a sale');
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
select t_assert((undo_sale(20)->>'error') = 'forbidden', 'stranger cannot undo sales');
select t_assert((select count(*) from artworks where id = 21) = 0, 'stranger does not see hidden items');
select t_assert((select count(*) from sales) = 0, 'stranger sees no sale details');
rollback;

-- ── Admin can use the desk too ───────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert((record_sale(21, 'cash', 'Marie')->>'ok')::bool, 'admin records a sale');
rollback;

select t_assert((select count(*) from artworks where sold_at is not null) = (select count(*) from sales), 'every sold item has its sale details');

-- ── The exact writes admin.html sends ────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"marie@example.com"}';
select t_assert(not t_fails($$insert into artworks (id, title, artist, medium, size, description, image_url, visible, sale_type, min_bid, step, price)
  values (40, 'A', 'B', null, null, null, null, false, 'auction', 50, 10, null)$$), 'admin page: new auction lot');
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

drop function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text);
select 'ALL SALES DESK TESTS PASSED';
