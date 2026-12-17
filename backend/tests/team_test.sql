-- Team catalogue access (migration 20261217000000). Runs after db_test.sql on the same DB.
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on

create function public.t_assert(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
-- True if the statement raises (permission denied, RLS violation, …).
create function public.t_fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;
-- Number of rows an UPDATE touched (RLS can silently filter rows to 0).
create function public.t_count(stmt text) returns integer language plpgsql as $$
declare n integer; begin execute stmt; get diagnostics n = row_count; return n; end $$;
grant execute on function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text) to anon, authenticated;

insert into team_members (email) values ('marie@example.com');
insert into submissions (artist_name, email, title, medium, sale_type, price, delivery, attending, ip_hash)
values ('Lena', 'lena@example.com', 'Dune', 'Ink on paper', 'auction', 80, 'bring', 'yes', 'hash');

-- ── Anonymous visitor: unchanged ──────────────────────────────────────
begin;
set local role anon;
select t_assert((select count(*) from artworks) = 2, 'anon sees only visible lots');
select t_assert(t_fails($$insert into artworks (id, title, artist, min_bid) values (50, 'x', 'y', 10)$$), 'anon cannot add lots');
select t_assert(t_fails($$select title from submissions$$), 'anon cannot read submissions');
select t_assert(t_fails($$select public.is_team()$$), 'anon cannot call is_team');
rollback;

-- ── Signed in, but not on the team ────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"stranger@example.com"}';
select t_assert(not public.is_team(), 'stranger is not team');
select t_assert((select count(*) from artworks) = 2, 'stranger sees only visible lots');
select t_assert(t_fails($$insert into artworks (id, title, artist, min_bid) values (50, 'x', 'y', 10)$$), 'stranger cannot add lots');
select t_assert(t_count($$update artworks set title = 'hacked' where id = 1$$) = 0, 'stranger cannot edit lots');
select t_assert((select count(*) from submissions) = 0, 'stranger sees no submissions');
select t_assert(t_fails($$select * from team_members$$), 'team list not readable');
rollback;

-- ── Team member ───────────────────────────────────────────────────────
begin;
set local role authenticated;
set local request.jwt.claims = '{"email":"Marie@Example.com"}';
select t_assert(public.is_team(), 'team member recognised, email case-insensitive');
select t_assert((select count(*) from artworks) = 3, 'team sees hidden lots too');
select t_assert(not t_fails($$insert into artworks (id, title, artist, min_bid, step, visible)
                              values (4, 'Dune', 'Lena', 80, 10, false)$$), 'team adds a lot');
select t_assert(t_count($$update artworks set visible = true, title = 'Dune II' where id = 4$$) = 1, 'team edits and shows a lot');
select t_assert(t_fails($$update artworks set id = 40 where id = 4$$), 'lot number cannot be changed');
select t_assert(t_fails($$delete from artworks where id = 4$$), 'team cannot delete lots');
select t_assert((select title from submissions) = 'Dune', 'team reads submission details');
select t_assert(t_fails($$select email from submissions$$), 'artist email stays private');
select t_assert(t_fails($$select ip_hash from submissions$$), 'ip hash stays private');
select t_assert(t_count($$update submissions set status = 'accepted', lot_id = 4$$) = 1, 'team links submission to lot');
select t_assert(t_fails($$update submissions set title = 'changed'$$), 'team cannot rewrite submissions');
commit;

select t_assert((select lot_id from submissions) = 4, 'link persisted');
select t_assert((select count(*) from artwork_status where id = 4) = 1, 'shown lot is public');

drop function public.t_assert(boolean, text), public.t_fails(text), public.t_count(text);
select 'ALL TEAM TESTS PASSED';
