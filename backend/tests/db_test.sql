-- Run against a fresh database with the migration applied.
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on

create or replace function pg_temp.assert(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond,false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;

insert into settings (title, closes_at, max_bid) values ('Test', now() + interval '1 hour', 5000);
insert into artworks (id, title, artist, min_bid, step) values
  (1, 'Fog', 'Nadia', 100, 10),
  (2, 'Neon', 'Katya', 50, 5),
  (3, 'Hidden', 'X', 10, 1);
update artworks set visible = false where id = 3;

-- Basic flow
select pg_temp.assert((place_bid(1, 90, 'Ann Smith', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'too_low', 'below min bid rejected');
select pg_temp.assert((place_bid(1, 100, 'Ann Smith', 'Ann', 'ANN@Example.com ', '+31612345678')->>'ok')::bool, 'min bid accepted, email lowercased');
select pg_temp.assert((select email from bidders) = 'ann@example.com', 'email stored lowercase');
select pg_temp.assert((place_bid(1, 105, 'Bob Jones', 'Bob', 'bob@example.com', '+31687654321')->>'next_min')::numeric = 110, 'step enforced, next_min reported');
select pg_temp.assert((place_bid(1, 110, 'Bob Jones', 'Bob', 'bob@example.com', '+31687654321')->'outbid'->>'email') = 'ann@example.com', 'outbid returns previous top bidder');
select pg_temp.assert((place_bid(1, 120, 'Bob Jones', 'Bob', 'bob@example.com', '+31687654321')->'outbid') = 'null'::jsonb, 'raising own bid: no outbid notice');
select pg_temp.assert((place_bid(1, 120.005, 'Ann Smith', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'bad_amount', 'fractional cents rejected');
select pg_temp.assert((place_bid(1, 6000, 'Ann Smith', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'too_high', 'max bid cap');
select pg_temp.assert((place_bid(3, 50, 'Ann Smith', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'not_found', 'hidden lot not biddable');
select pg_temp.assert((place_bid(99, 50, 'Ann Smith', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'not_found', 'unknown lot');

-- Input validation in the DB layer
select pg_temp.assert((place_bid(2, 50, 'Ann Smith', 'Ann', 'asdfgh', '+31612345678')->>'error') = 'bad_email', 'gibberish email');
select pg_temp.assert((place_bid(2, 50, 'Ann Smith', 'Ann', 'a@b', '+31612345678')->>'error') = 'bad_email', 'email without TLD');
select pg_temp.assert((place_bid(2, 50, 'Ann Smith', 'Ann', 'ann@example.com', '0612345678')->>'error') = 'bad_phone', 'non-E.164 phone');
select pg_temp.assert((place_bid(2, 50, 'A', 'Ann', 'ann@example.com', '+31612345678')->>'error') = 'bad_name', 'too-short name');
select pg_temp.assert((place_bid(2, 50, 'Ann Smith', '   ', 'ann@example.com', '+31612345678')->>'error') = 'bad_display_name', 'blank display name');

-- Email OR phone
select pg_temp.assert((place_bid(2, 50, 'Eva Klein', 'Eva', 'eva@example.com', null)->>'ok')::bool, 'email only accepted');
select pg_temp.assert((place_bid(2, 55, 'Finn Berg', 'Finn', null, '+31644445555')->>'ok')::bool, 'phone only accepted');
select pg_temp.assert((place_bid(2, 60, 'Gus Day', 'Gus', '', '  ')->>'error') = 'no_contact', 'neither email nor phone rejected');
select pg_temp.assert((place_bid(2, 60, 'Finn Berg', 'Finn', 'finn@example.com', '+31644445555')->>'ok')::bool, 'phone-only bidder adds email later');
select pg_temp.assert((select count(*) from bidders where phone = '+31644445555') = 1 and (select email from bidders where phone = '+31644445555') = 'finn@example.com', 'same person recognised by phone, email filled in');
select pg_temp.assert((place_bid(2, 65, 'Eva Klein', 'Eva', 'eva@example.com', null)->'outbid'->>'phone') = '+31644445555', 'outbid carries the phone of a phone-first bidder');
delete from bids where artwork_id = 2; delete from bidders where email in ('eva@example.com','finn@example.com');

-- Rate limit: Carl places 5 quick bids, the 6th is refused
select place_bid(2, 50 + n*5, 'Carl Day', 'Carl', 'carl@example.com', '+31611111111') from generate_series(0,4) n;
select pg_temp.assert((place_bid(2, 100, 'Carl Day', 'Carl', 'carl@example.com', '+31611111111')->>'error') = 'rate_limited', 'rate limit after 5 bids/min');

-- Status view
select pg_temp.assert((select top_amount from artwork_status where id = 1) = 120, 'status shows top amount');
select pg_temp.assert((select top_name from artwork_status where id = 1) = 'Bob', 'status shows display name only');
select pg_temp.assert((select next_min from artwork_status where id = 1) = 130, 'status next_min');
select pg_temp.assert((select count(*) from artwork_status where id = 3) = 0, 'hidden lot not in status');

-- Backup list: one row per person per lot, ordered
select pg_temp.assert((select string_agg(email, ',' order by amount desc) from backup_list where artwork_id = 1) = 'bob@example.com,ann@example.com', 'backup list: Bob first, then Ann');

-- Closing time
update artworks set closes_at = now() - interval '1 second' where id = 2;
select pg_temp.assert((place_bid(2, 500, 'Dana Lee', 'Dana', 'dana@example.com', '+31622222222')->>'error') = 'closed', 'closed lot rejects bids');

-- Permissions as anon
set role anon;
select pg_temp.assert((select count(*) from artwork_status) = 2, 'anon reads status');
select pg_temp.assert((select count(*) from bids) > 0, 'anon reads bids');
reset role;
do $$ begin
  set local role anon;
  begin perform 1 from bidders; raise exception 'FAIL: anon read bidders';
  exception when insufficient_privilege then raise notice 'ok: anon cannot read bidders'; end;
  begin perform 1 from backup_list; raise exception 'FAIL: anon read backup_list';
  exception when insufficient_privilege then raise notice 'ok: anon cannot read backup_list'; end;
  begin perform place_bid(1, 500, 'Eve X', 'Eve', 'eve@example.com', '+31633333333'); raise exception 'FAIL: anon called place_bid';
  exception when insufficient_privilege then raise notice 'ok: anon cannot call place_bid'; end;
  begin insert into bids (artwork_id, bidder_id, display_name, amount) select 1, id, 'x', 9999 from (select gen_random_uuid() id) s; raise exception 'FAIL: anon inserted bid';
  exception when insufficient_privilege then raise notice 'ok: anon cannot insert bids'; end;
  begin update artworks set min_bid = 1; raise exception 'FAIL: anon updated artworks';
  exception when insufficient_privilege then raise notice 'ok: anon cannot update artworks'; end;
end $$;

-- Erase contacts
select erase_contacts();
select pg_temp.assert((select count(*) from bidders where email like '%@example.com') = 0, 'contacts erased');
select pg_temp.assert((select count(*) from bids) = 8, 'bids kept after erase');
select pg_temp.assert((select count(*) from bidders where phone is not null) = 0, 'phones erased');

select 'ALL DB TESTS PASSED';
