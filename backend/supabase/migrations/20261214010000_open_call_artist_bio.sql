-- Open call: optional short bio of the artist, for the catalogue.
alter table public.submissions add column artist_bio text check (length(artist_bio) <= 1500);
