-- Silent auction: schema, row-level security and the bid function.
-- Public (anon) can read artworks, settings and bids (display name + amount only).
-- Contact details live in `bidders`, which only the service role can read.
-- Bids are placed ONLY through the `place-bid` edge function, which calls
-- `place_bid` with the service role after validating email and phone.

-- ─── Settings (one row) ──────────────────────────────────────────────
create table public.settings (
  id          boolean primary key default true check (id),
  title       text not null default 'Silent auction',
  opens_at    timestamptz,                       -- null = open now
  closes_at   timestamptz not null,              -- auction end for all lots
  max_bid     numeric(10,2) not null default 10000 check (max_bid > 0),
  currency    text not null default 'EUR'
);

-- ─── Artworks ────────────────────────────────────────────────────────
create table public.artworks (
  id          integer primary key check (id > 0), -- lot number shown on the QR card
  title       text not null check (length(title) between 1 and 200),
  artist      text not null check (length(artist) between 1 and 200),
  description text check (length(description) <= 2000),
  medium      text check (length(medium) <= 200),
  size        text check (length(size) <= 100),
  image_url   text check (image_url is null or image_url ~ '^https://'),
  min_bid     numeric(10,2) not null check (min_bid > 0),
  step        numeric(10,2) not null default 10 check (step > 0),
  closes_at   timestamptz,                        -- overrides settings.closes_at for this lot
  visible     boolean not null default true,
  created_at  timestamptz not null default now()
);

-- ─── Bidders (private) ───────────────────────────────────────────────
create table public.bidders (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email) and length(email) <= 254),
  phone       text not null check (phone ~ '^\+[1-9][0-9]{6,14}$'),   -- E.164
  name        text not null check (length(name) between 2 and 100),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ─── Bids (public, append-only) ──────────────────────────────────────
create table public.bids (
  id            bigint generated always as identity primary key,
  artwork_id    integer not null references public.artworks(id) on delete cascade,
  bidder_id     uuid not null references public.bidders(id) on delete cascade,
  display_name  text not null check (length(display_name) between 1 and 40),
  amount        numeric(10,2) not null check (amount > 0),
  created_at    timestamptz not null default now()
);
create index bids_artwork_amount on public.bids (artwork_id, amount desc, id);
create index bids_bidder_time    on public.bids (bidder_id, created_at desc);

-- ─── Notification log (private) ──────────────────────────────────────
create table public.notifications (
  id          bigint generated always as identity primary key,
  bid_id      bigint not null references public.bids(id) on delete cascade,
  artwork_id  integer references public.artworks(id) on delete cascade,
  bidder_id   uuid references public.bidders(id) on delete cascade,
  channel     text not null check (channel in ('email','sms')),
  status      text not null check (status in ('sent','failed','skipped')),
  detail      text,
  created_at  timestamptz not null default now()
);
create index notifications_recent on public.notifications (bidder_id, artwork_id, channel, created_at desc);

-- ─── Public status view ──────────────────────────────────────────────
create view public.artwork_status
with (security_invoker = true) as
select a.id, a.title, a.artist, a.description, a.medium, a.size, a.image_url,
       a.min_bid, a.step,
       coalesce(a.closes_at, s.closes_at)                    as closes_at,
       s.opens_at,
       top.amount                                            as top_amount,
       top.display_name                                      as top_name,
       coalesce(top.amount + a.step, a.min_bid)              as next_min,
       (select count(*) from public.bids b where b.artwork_id = a.id) as bid_count
from public.artworks a
cross join public.settings s
left join lateral (
  select b.amount, b.display_name
  from public.bids b
  where b.artwork_id = a.id
  order by b.amount desc, b.id asc
  limit 1
) top on true
where a.visible;

-- ─── Team view: every bid ranked per lot, with contacts (backups!) ───
create view public.ranking_with_contacts as
select b.artwork_id, a.title,
       row_number() over (partition by b.artwork_id order by b.amount desc, b.id asc) as rank,
       b.amount, bd.name, bd.email, bd.phone, b.display_name, b.created_at
from public.bids b
join public.bidders bd on bd.id = b.bidder_id
join public.artworks a on a.id = b.artwork_id;
-- Only one row per person per lot is useful as a backup: their highest bid.
create view public.backup_list as
select * from (
  select r.*, row_number() over (partition by r.artwork_id, r.email order by r.amount desc) as per_person
  from public.ranking_with_contacts r
) x where per_person = 1;

-- ─── Row-level security ──────────────────────────────────────────────
alter table public.settings      enable row level security;
alter table public.artworks      enable row level security;
alter table public.bidders       enable row level security;
alter table public.bids          enable row level security;
alter table public.notifications enable row level security;

create policy "public read settings" on public.settings for select to anon, authenticated using (true);
create policy "public read artworks" on public.artworks for select to anon, authenticated using (visible);
create policy "public read bids"     on public.bids     for select to anon, authenticated using (true);
-- No policies on bidders / notifications: anon and authenticated get nothing.

revoke all on public.bidders, public.notifications from anon, authenticated;
revoke insert, update, delete on public.bids, public.artworks, public.settings from anon, authenticated;
revoke all on public.ranking_with_contacts, public.backup_list from anon, authenticated;
grant select on public.artwork_status to anon, authenticated;

-- ─── place_bid ───────────────────────────────────────────────────────
-- Returns jsonb. On success: {ok:true, bid_id, amount, next_min, artwork_title,
--   outbid: {bidder_id, name, email, phone, amount} | null}
-- On failure: {ok:false, error:<code>, ...}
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
  v_email    text := lower(btrim(p_email));
  v_name     text := btrim(p_name);
  v_display  text := btrim(p_display_name);
  v_recent   int;
begin
  -- Defence in depth: the edge function validates these too.
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    return jsonb_build_object('ok', false, 'error', 'bad_amount');
  end if;
  if v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$' then
    return jsonb_build_object('ok', false, 'error', 'bad_email');
  end if;
  if p_phone !~ '^\+[1-9][0-9]{6,14}$' then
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

  -- Lock the lot: concurrent bids on the same artwork are serialised here.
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

  -- Upsert bidder by email; latest name/phone win.
  insert into public.bidders (email, phone, name)
  values (v_email, p_phone, v_name)
  on conflict (email) do update
     set phone = excluded.phone, name = excluded.name, updated_at = now()
  returning id into v_bidder;

  -- Rate limit: max 5 bids per person per minute.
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

-- ─── After the auction: erase contact details ───────────────────────
-- select public.erase_contacts();  -- keeps bids (amounts, display names), drops emails/phones
create or replace function public.erase_contacts() returns void
language sql security definer set search_path = public as $$
  update public.bidders
     set email = 'erased-' || id || '@invalid.invalid', phone = '+10000000', name = 'erased', updated_at = now()
   where true;  -- explicit: Supabase can refuse UPDATE without WHERE
$$;
revoke all on function public.erase_contacts() from public, anon, authenticated;

-- ─── Realtime: push new bids to open pages ───────────────────────────
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.bids;
  end if;
end $$;
