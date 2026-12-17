-- Two taps on Undo for the same sale could both succeed and lower sold_count twice.
-- Delete the sale first and only touch the counter if this call actually removed it.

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
  update public.artworks set sold_count = sold_count - 1, sold_at = null where id = v_sale.artwork_id;
  return jsonb_build_object('ok', true);
end $$;
