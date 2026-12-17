-- Team (admin) can delete lots and open-call submissions from admin.html.
-- A lot with bids can't be deleted: its bids are the winner and backup list, and deleting
-- the lot would delete them too. Hide it instead. A sold fixed-price item can't be deleted
-- either (undo the sale on the desk first), so the sales record stays complete.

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
  if v_art.sold_at is not null then
    return jsonb_build_object('ok', false, 'error', 'sold');
  end if;
  -- submissions.lot_id is set to null by its foreign key, so the submission shows up again.
  delete from public.artworks where id = p_lot;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_submission(p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_team() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  delete from public.submissions where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.delete_lot(integer), public.delete_submission(uuid) from public, anon;
grant execute on function public.delete_lot(integer), public.delete_submission(uuid) to authenticated;
