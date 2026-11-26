-- Bidders give an email OR a mobile number (or both); at least one is required.
-- A returning bidder is recognised by email first, then by phone.

alter table public.bidders alter column email drop not null;
alter table public.bidders alter column phone drop not null;
alter table public.bidders add constraint bidders_contact_required check (email is not null or phone is not null);
create unique index bidders_phone_unique on public.bidders (phone) where phone is not null;

-- Backups are one row per person: key on bidder, not email (email may be empty now).
drop view if exists public.backup_list;
create view public.backup_list as
select * from (
  select r.*, row_number() over (partition by r.artwork_id, r.bidder_id order by r.amount desc) as per_person
  from (
    select b.artwork_id, a.title,
           row_number() over (partition by b.artwork_id order by b.amount desc, b.id asc) as rank,
           b.amount, bd.name, bd.email, bd.phone, b.display_name, b.created_at, b.bidder_id
    from public.bids b
    join public.bidders bd on bd.id = b.bidder_id
    join public.artworks a on a.id = b.artwork_id
  ) r
) x where per_person = 1;
revoke all on public.backup_list from anon, authenticated;

create or replace function public.place_bid(
  p_artwork_id   integer,
  p_amount       numeric,
  p_name         text,
  p_display_name text,
  p_email        text,
  p_phone        text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_art      public.artworks%rowtype;
  v_set      public.settings%rowtype;
  v_closes   timestamptz;
  v_top      record;
  v_min      numeric(10,2);
  v_bidder   uuid;
  v_bid_id   bigint;
  v_email    text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_phone    text := nullif(btrim(coalesce(p_phone, '')), '');
  v_name     text := btrim(p_name);
  v_display  text := btrim(p_display_name);
  v_recent   int;
begin
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    return jsonb_build_object('ok', false, 'error', 'bad_amount');
  end if;
  if v_email is null and v_phone is null then
    return jsonb_build_object('ok', false, 'error', 'no_contact');
  end if;
  if v_email is not null and v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$' then
    return jsonb_build_object('ok', false, 'error', 'bad_email');
  end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    return jsonb_build_object('ok', false, 'error', 'bad_phone');
  end if;
  if length(v_name) < 2 or length(v_name) > 100 then
    return jsonb_build_object('ok', false, 'error', 'bad_name');
  end if;
  if length(v_display) < 1 or length(v_display) > 40 then
    return jsonb_build_object('ok', false, 'error', 'bad_display_name');
  end if;

  select * into v_set from public.settings where id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;
  if p_amount > v_set.max_bid then
    return jsonb_build_object('ok', false, 'error', 'too_high', 'max', v_set.max_bid);
  end if;

  select * into v_art from public.artworks where id = p_artwork_id and visible for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  v_closes := coalesce(v_art.closes_at, v_set.closes_at);
  if v_set.opens_at is not null and now() < v_set.opens_at then
    return jsonb_build_object('ok', false, 'error', 'not_open', 'opens_at', v_set.opens_at);
  end if;
  if now() >= v_closes then
    return jsonb_build_object('ok', false, 'error', 'closed');
  end if;

  select b.amount, b.bidder_id, bd.name, bd.email, bd.phone
    into v_top
    from public.bids b join public.bidders bd on bd.id = b.bidder_id
   where b.artwork_id = p_artwork_id
   order by b.amount desc, b.id asc
   limit 1;

  v_min := coalesce(v_top.amount + v_art.step, v_art.min_bid);
  if p_amount < v_min then
    return jsonb_build_object('ok', false, 'error', 'too_low', 'next_min', v_min);
  end if;

  -- Find the returning bidder: by email first, then by phone. Fill in, never blank out.
  if v_email is not null then
    select id into v_bidder from public.bidders where email = v_email;
  end if;
  if v_bidder is null and v_phone is not null then
    select id into v_bidder from public.bidders where phone = v_phone;
  end if;
  if v_bidder is null then
    insert into public.bidders (email, phone, name) values (v_email, v_phone, v_name)
    returning id into v_bidder;
  else
    update public.bidders
       set name = v_name,
           email = coalesce(v_email, email),
           phone = case
                     when v_phone is null then phone
                     when exists (select 1 from public.bidders o where o.phone = v_phone and o.id <> v_bidder) then phone
                     else v_phone end,
           updated_at = now()
     where id = v_bidder;
  end if;

  select count(*) into v_recent from public.bids
   where bidder_id = v_bidder and created_at > now() - interval '1 minute';
  if v_recent >= 5 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  insert into public.bids (artwork_id, bidder_id, display_name, amount)
  values (p_artwork_id, v_bidder, v_display, p_amount)
  returning id into v_bid_id;

  return jsonb_build_object(
    'ok', true,
    'bid_id', v_bid_id,
    'amount', p_amount,
    'next_min', p_amount + v_art.step,
    'artwork_title', v_art.title,
    'outbid', case
      when v_top.bidder_id is not null and v_top.bidder_id <> v_bidder then
        jsonb_build_object('bidder_id', v_top.bidder_id, 'name', v_top.name,
                           'email', v_top.email, 'phone', v_top.phone, 'amount', v_top.amount)
      else null end
  );
end;
$$;
revoke all on function public.place_bid(integer, numeric, text, text, text, text) from public, anon, authenticated;
grant execute on function public.place_bid(integer, numeric, text, text, text, text) to service_role;

create or replace function public.erase_contacts() returns void
language sql security definer set search_path = public as $$
  update public.bidders
     set email = 'erased-' || id || '@invalid.invalid', phone = null, name = 'erased', updated_at = now()
   where true;
$$;
revoke all on function public.erase_contacts() from public, anon, authenticated;
