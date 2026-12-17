-- Tidy the artworks read policies: one policy per role instead of three overlapping ones
-- (Supabase's "multiple permissive policies" advisor), and wrap the team checks in
-- (select …) so Postgres evaluates them once per query, not once per row.
-- Who can see and do what is unchanged.

drop policy "public read artworks" on public.artworks;
drop policy "team read artworks"   on public.artworks;
drop policy "desk read artworks"   on public.artworks;
create policy "public read artworks"    on public.artworks for select to anon using (visible);
create policy "signed-in read artworks" on public.artworks for select to authenticated
  using (visible or (select public.is_desk()));   -- is_desk() is true for admins too

alter policy "team insert artworks" on public.artworks with check ((select public.is_team()));
alter policy "team update artworks" on public.artworks
  using ((select public.is_team())) with check ((select public.is_team()));
alter policy "team read submissions" on public.submissions using ((select public.is_team()));
alter policy "team update submissions" on public.submissions
  using ((select public.is_team())) with check ((select public.is_team()));
