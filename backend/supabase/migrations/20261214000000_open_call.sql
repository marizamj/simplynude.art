-- Open call: artists submit works for the benefit auction.
-- Submissions and their photos are private: only the service role (the
-- submit-work edge function, and you in the dashboard) can read them.
-- Each submission is also emailed to the team (see functions/submit-work).

create table public.submissions (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  -- the artist
  artist_name   text not null check (length(artist_name) between 2 and 100),
  email         text not null check (email = lower(email) and length(email) <= 254),
  instagram     text check (length(instagram) <= 200),       -- @handle or website
  city          text check (length(city) <= 100),
  -- the work
  title         text not null check (length(title) between 1 and 200),
  medium        text not null check (length(medium) between 1 and 200),
  size          text check (length(size) <= 100),
  year          text check (length(year) <= 20),
  description   text check (length(description) <= 2000),
  sale_type     text not null check (sale_type in ('auction', 'fixed', 'either')),
  price         numeric(10,2) check (price is null or (price > 0 and price <= 100000)), -- suggested min bid / fixed price
  in_catalogue  boolean not null default true,                 -- false = leave out of the online catalogue
  delivery      text not null check (delivery in ('bring', 'pickup', 'unsure')),
  attending     text not null check (attending in ('yes', 'maybe', 'no')),
  notes         text check (length(notes) <= 2000),
  photos        text[] not null default '{}',                  -- paths in the private "submissions" bucket
  -- for the team
  status        text not null default 'new' check (status in ('new', 'accepted', 'declined', 'withdrawn')),
  lot_id        integer references public.artworks(id) on delete set null, -- set once it's in the auction
  team_notes    text,
  ip_hash       text,                                          -- for rate limiting only
  team_email    text,                                          -- sent / failed: … / skipped: …
  artist_email  text
);
create index submissions_email_time on public.submissions (email, created_at desc);
create index submissions_ip_time    on public.submissions (ip_hash, created_at desc);

alter table public.submissions enable row level security;
-- No policies: anon and authenticated get nothing.
revoke all on public.submissions from anon, authenticated;

-- Private photo bucket (skipped outside Supabase, e.g. in the local test DB).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('submissions', 'submissions', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do nothing;
  end if;
end $$;
