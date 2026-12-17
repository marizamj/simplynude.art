-- Two team accounts: "admin" (full catalogue access, admin.html) and "desk" (desk.html:
-- only records and undoes sales of fixed-price items at the party).
-- Each sale keeps when, how it was paid, who handled it, and an optional note.
--
--   insert into team_members (email, role) values ('desk@simplynude.art', 'desk');

alter table public.team_members
  add column role text not null default 'admin' check (role in ('admin', 'desk'));

-- Full catalogue access: admins only.
create or replace function public.is_team()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'admin'
  );
$$;

-- Sales desk access: desk and admins.
create or replace function public.is_desk()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', '')) and role in ('admin', 'desk')
  );
$$;
revoke all on function public.is_desk() from public, anon;
grant execute on function public.is_desk() to authenticated;

-- ─── Sale details ────────────────────────────────────────────────────
alter table public.artworks
  add column paid_via  text check (paid_via in ('cash', 'tikkie', 'card', 'other')),
  add column sold_by   text check (length(sold_by) between 1 and 60),
  add column sale_note text check (length(sale_note) <= 200);
alter table public.artworks add constraint artworks_sale_record check (
  (sold_at is null and paid_via is null and sold_by is null and sale_note is null)
  or (sold_at is not null and paid_via is not null and sold_by is not null)
);

-- Sales only go through record_sale / undo_sale, so every sale has its details.
revoke update (sold_at) on public.artworks from authenticated;

-- The desk can read every lot (hidden ones too), including sale details. The public view
-- (artwork_status) still shows only sale_type, price and sold_at.
create policy "desk read artworks" on public.artworks for select to authenticated using (public.is_desk());

create or replace function public.record_sale(p_lot integer, p_paid_via text, p_sold_by text, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_art public.artworks%rowtype;
  v_by  text := btrim(coalesce(p_sold_by, ''));
begin
  if not public.is_desk() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_paid_via is null or p_paid_via not in ('cash', 'tikkie', 'card', 'other') then
    return jsonb_build_object('ok', false, 'error', 'bad_payment');
  end if;
  if length(v_by) < 1 or length(v_by) > 60 then
    return jsonb_build_object('ok', false, 'error', 'bad_name');
  end if;
  if length(coalesce(p_note, '')) > 200 then
    return jsonb_build_object('ok', false, 'error', 'bad_note');
  end if;

  -- Lock the lot: two phones at the desk can't sell the same piece twice.
  select * into v_art from public.artworks where id = p_lot for update;
  if not found or v_art.sale_type <> 'fixed' then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_art.sold_at is not null then
    return jsonb_build_object('ok', false, 'error', 'already_sold',
      'sold_by', v_art.sold_by, 'paid_via', v_art.paid_via, 'sold_at', v_art.sold_at);
  end if;

  update public.artworks
     set sold_at = now(), paid_via = p_paid_via, sold_by = v_by, sale_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_lot;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.undo_sale(p_lot integer)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_desk() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  update public.artworks
     set sold_at = null, paid_via = null, sold_by = null, sale_note = null
   where id = p_lot and sale_type = 'fixed';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.record_sale(integer, text, text, text), public.undo_sale(integer) from public, anon;
grant execute on function public.record_sale(integer, text, text, text), public.undo_sale(integer) to authenticated;
