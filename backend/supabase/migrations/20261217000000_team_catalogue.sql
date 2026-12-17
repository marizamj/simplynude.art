-- Team catalogue: people on the team sign in on admin.html (email link) and can add,
-- edit, hide and show lots, and turn open-call submissions into lots.
-- Who is on the team is decided here, by email, not by who manages to sign in:
-- anyone can request a sign-in link, but only emails in team_members get any access.
--
--   insert into team_members (email) values ('someone@example.com');
--   delete from team_members where email = 'someone@example.com';

create table public.team_members (
  email      text primary key check (email = lower(email) and email like '%@%'),
  added_at   timestamptz not null default now()
);
alter table public.team_members enable row level security;
-- No policies: the list itself is not readable from the browser.
revoke all on public.team_members from anon, authenticated;

-- True when the signed-in user's email is on the team list.
create or replace function public.is_team()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke all on function public.is_team() from public, anon;
grant execute on function public.is_team() to authenticated;

-- ─── Artworks: team reads every lot (hidden ones too), adds and edits ─
-- No delete: hide a lot instead (deleting would also delete its bids).
create policy "team read artworks"   on public.artworks for select to authenticated using (public.is_team());
create policy "team insert artworks" on public.artworks for insert to authenticated with check (public.is_team());
create policy "team update artworks" on public.artworks for update to authenticated
  using (public.is_team()) with check (public.is_team());

grant insert (id, title, artist, description, medium, size, image_url, min_bid, step, visible)
  on public.artworks to authenticated;
grant update (title, artist, description, medium, size, image_url, min_bid, step, visible)
  on public.artworks to authenticated;

-- ─── Submissions: team reads the work details and links them to lots ─
-- Contact email, IP hash and email delivery logs stay dashboard-only.
grant select (id, created_at, artist_name, instagram, city, artist_bio, title, medium, size, year,
              description, sale_type, price, in_catalogue, delivery, attending, notes, photo_count,
              status, lot_id)
  on public.submissions to authenticated;
grant update (status, lot_id) on public.submissions to authenticated;

create policy "team read submissions"   on public.submissions for select to authenticated using (public.is_team());
create policy "team update submissions" on public.submissions for update to authenticated
  using (public.is_team()) with check (public.is_team());
