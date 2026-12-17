-- Sell several pieces of a fixed-price item in one go (someone buys 3 prints).
-- One sales row per purchase: `count` pieces, `amount` = price × count. Undo takes the
-- whole purchase back.

alter table public.sales add column count integer not null default 1 check (count between 1 and 1000);

drop function public.record_sale(integer, text, text, text);
create function public.record_sale(p_lot integer, p_paid_via text, p_sold_by text, p_note text default null, p_count integer default 1)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_art  public.artworks%rowtype;
  v_sale public.sales%rowtype;
  v_by   text := btrim(coalesce(p_sold_by, ''));
  v_left integer;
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
  if p_count is null or p_count < 1 or p_count > 1000 then
    return jsonb_build_object('ok', false, 'error', 'bad_count');
  end if;

  -- Lock the lot: two phones at the desk can't sell the same pieces twice.
  select * into v_art from public.artworks where id = p_lot for update;
  if not found or v_art.sale_type <> 'fixed' then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  v_left := v_art.quantity - v_art.sold_count;
  if v_left <= 0 then
    select * into v_sale from public.sales where artwork_id = p_lot order by created_at desc, id desc limit 1;
    return jsonb_build_object('ok', false, 'error', 'sold_out',
      'sold_by', v_sale.sold_by, 'paid_via', v_sale.paid_via, 'sold_at', v_sale.created_at);
  end if;
  if p_count > v_left then
    return jsonb_build_object('ok', false, 'error', 'not_enough', 'left', v_left);
  end if;

  insert into public.sales (artwork_id, paid_via, sold_by, sale_note, amount, count)
  values (p_lot, p_paid_via, v_by, nullif(btrim(coalesce(p_note, '')), ''), v_art.price * p_count, p_count)
  returning * into v_sale;
  update public.artworks
     set sold_count = sold_count + p_count,
         sold_at = case when sold_count + p_count >= quantity then now() end
   where id = p_lot;
  return jsonb_build_object('ok', true, 'sale_id', v_sale.id, 'left', v_left - p_count);
end $$;
revoke all on function public.record_sale(integer, text, text, text, integer) from public, anon;
grant execute on function public.record_sale(integer, text, text, text, integer) to authenticated;

create or replace function public.undo_sale(p_sale bigint)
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
  delete from public.sales where id = p_sale returning * into v_sale;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  update public.artworks set sold_count = sold_count - v_sale.count, sold_at = null where id = v_sale.artwork_id;
  return jsonb_build_object('ok', true, 'count', v_sale.count);
end $$;
