-- Keep sale details private. The public reads `artworks` directly (row-level security shows
-- visible lots, all columns), so paid_via / sold_by / sale_note on that table were readable
-- by anyone. They move to `sales`, which only the desk and admins can read. Whether an item
-- is sold (artworks.sold_at) stays public for the Sold badge.

create table public.sales (
  artwork_id integer primary key references public.artworks(id) on delete cascade,
  paid_via   text not null check (paid_via in ('cash', 'tikkie', 'card', 'other')),
  sold_by    text not null check (length(sold_by) between 1 and 60),
  sale_note  text check (length(sale_note) <= 200),
  created_at timestamptz not null default now()
);
alter table public.sales enable row level security;
revoke all on public.sales from anon, authenticated;
grant select on public.sales to authenticated;
create policy "desk read sales" on public.sales for select to authenticated using ((select public.is_desk()));

insert into public.sales (artwork_id, paid_via, sold_by, sale_note, created_at)
select id, paid_via, sold_by, sale_note, sold_at from public.artworks where sold_at is not null;

alter table public.artworks drop constraint artworks_sale_record;
alter table public.artworks drop column paid_via, drop column sold_by, drop column sale_note;

-- Same behaviour as before; the details now go to `sales`. Writes only happen here, so
-- artworks.sold_at is set exactly when a sales row exists.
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

  -- Lock the lot: two phones at the desk can't sell the same piece twice.
  select * into v_art from public.artworks where id = p_lot for update;
  if not found or v_art.sale_type <> 'fixed' then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_art.sold_at is not null then
    select * into v_sale from public.sales where artwork_id = p_lot;
    return jsonb_build_object('ok', false, 'error', 'already_sold',
      'sold_by', v_sale.sold_by, 'paid_via', v_sale.paid_via, 'sold_at', v_art.sold_at);
  end if;

  update public.artworks set sold_at = now() where id = p_lot;
  insert into public.sales (artwork_id, paid_via, sold_by, sale_note)
  values (p_lot, p_paid_via, v_by, nullif(btrim(coalesce(p_note, '')), ''))
  on conflict (artwork_id) do update
    set paid_via = excluded.paid_via, sold_by = excluded.sold_by, sale_note = excluded.sale_note, created_at = now();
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
  update public.artworks set sold_at = null where id = p_lot and sale_type = 'fixed';
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  delete from public.sales where artwork_id = p_lot;
  return jsonb_build_object('ok', true);
end $$;
