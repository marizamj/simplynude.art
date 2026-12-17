-- Fixed-price items can come in a quantity (e.g. 20 prints). Each sale at the desk is one
-- row in `sales` and lowers what's left; the item is sold out (artworks.sold_at set) when
-- none are left. sold_count lives on artworks so the public can see what's left without
-- reading the private sales table.

-- ─── Columns ─────────────────────────────────────────────────────────
alter table public.artworks
  add column quantity   integer not null default 1 check (quantity between 1 and 1000),
  add column sold_count integer not null default 0 check (sold_count >= 0);
update public.artworks a set sold_count = (select count(*) from public.sales s where s.artwork_id = a.id);
alter table public.artworks add constraint artworks_quantity check (
  sold_count <= quantity and (sale_type = 'fixed' or (quantity = 1 and sold_count = 0))
);

-- Team sets the quantity; sold_count only changes through record_sale / undo_sale.
grant insert (quantity) on public.artworks to authenticated;
grant update (quantity) on public.artworks to authenticated;

-- Changing the quantity keeps "sold out" in step: lower it to what's sold and the item is
-- sold out; raise it and it's available again.
create or replace function public.artworks_sync_sold_out() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.sale_type = 'fixed' then
    new.sold_at := case when new.sold_count >= new.quantity then coalesce(old.sold_at, now()) end;
  end if;
  return new;
end $$;
create trigger artworks_sync_sold_out before update of quantity on public.artworks
  for each row execute function public.artworks_sync_sold_out();

-- ─── Sales: one row per sale, with the amount paid ───────────────────
alter table public.sales drop constraint sales_pkey;
alter table public.sales add column id bigint generated always as identity primary key;
alter table public.sales add column amount numeric(10,2);
update public.sales s set amount = a.price from public.artworks a where a.id = s.artwork_id;
alter table public.sales alter column amount set not null;
create index sales_artwork on public.sales (artwork_id, created_at desc);

-- ─── Public view: plus quantity and sold_count ───────────────────────
create or replace view public.artwork_status
with (security_invoker = true) as
select a.id, a.title, a.artist, a.description, a.medium, a.size, a.image_url,
       a.min_bid, a.step,
       coalesce(a.closes_at, s.closes_at)                    as closes_at,
       s.opens_at,
       top.amount                                            as top_amount,
       top.display_name                                      as top_name,
       coalesce(top.amount + a.step, a.min_bid)              as next_min,
       (select count(*) from public.bids b where b.artwork_id = a.id) as bid_count,
       a.sale_type, a.price, a.sold_at,
       a.quantity, a.sold_count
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
grant select on public.artwork_status to anon, authenticated;

-- ─── Recording and undoing sales ─────────────────────────────────────
create or replace function public.record_sale(p_lot integer, p_paid_via text, p_sold_by text, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_art  public.artworks%rowtype;
  v_sale public.sales%rowtype;
  v_by   text := btrim(coalesce(p_sold_by, ''));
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

  -- Lock the lot: two phones at the desk can't sell the last one twice.
  select * into v_art from public.artworks where id = p_lot for update;
  if not found or v_art.sale_type <> 'fixed' then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_art.sold_count >= v_art.quantity then
    select * into v_sale from public.sales where artwork_id = p_lot order by created_at desc, id desc limit 1;
    return jsonb_build_object('ok', false, 'error', 'sold_out',
      'sold_by', v_sale.sold_by, 'paid_via', v_sale.paid_via, 'sold_at', v_sale.created_at);
  end if;

  insert into public.sales (artwork_id, paid_via, sold_by, sale_note, amount)
  values (p_lot, p_paid_via, v_by, nullif(btrim(coalesce(p_note, '')), ''), v_art.price)
  returning * into v_sale;
  update public.artworks
     set sold_count = sold_count + 1,
         sold_at = case when sold_count + 1 >= quantity then now() end
   where id = p_lot;
  return jsonb_build_object('ok', true, 'sale_id', v_sale.id, 'left', v_art.quantity - v_art.sold_count - 1);
end $$;

-- Undo one sale (by its id): what's left goes back up and the item is available again.
drop function public.undo_sale(integer);
create function public.undo_sale(p_sale bigint)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_sale public.sales%rowtype;
begin
  if not public.is_desk() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select * into v_sale from public.sales where id = p_sale;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  perform 1 from public.artworks where id = v_sale.artwork_id for update;
  delete from public.sales where id = p_sale;
  update public.artworks set sold_count = sold_count - 1, sold_at = null where id = v_sale.artwork_id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.undo_sale(bigint) from public, anon;
grant execute on function public.undo_sale(bigint) to authenticated;

-- Deleting: a fixed-price item with any sales can't be deleted (undo them first).
create or replace function public.delete_lot(p_lot integer)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_art  public.artworks%rowtype;
  v_bids integer;
begin
  if not public.is_team() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  select * into v_art from public.artworks where id = p_lot for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  select count(*) into v_bids from public.bids where artwork_id = p_lot;
  if v_bids > 0 then
    return jsonb_build_object('ok', false, 'error', 'has_bids', 'bids', v_bids);
  end if;
  if v_art.sold_count > 0 then
    return jsonb_build_object('ok', false, 'error', 'sold', 'sold', v_art.sold_count);
  end if;
  delete from public.artworks where id = p_lot;
  return jsonb_build_object('ok', true);
end $$;
