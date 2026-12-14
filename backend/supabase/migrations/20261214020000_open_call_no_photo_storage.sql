-- Open call: photos are no longer stored, only emailed to the team. Keep how many there were.
alter table public.submissions drop column photos;
alter table public.submissions add column photo_count smallint not null default 0 check (photo_count between 0 and 5);

-- Remove the (empty) private photo bucket. Supabase may refuse direct deletes from storage tables;
-- then delete it in the dashboard (Storage → submissions → Delete bucket). Skipped outside Supabase.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    begin
      delete from storage.buckets where id = 'submissions'
        and not exists (select 1 from storage.objects where bucket_id = 'submissions');
    exception when others then
      raise notice 'could not delete bucket "submissions": %', sqlerrm;
    end;
  end if;
end $$;
