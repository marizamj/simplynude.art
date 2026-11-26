-- Example setup. Edit and run in the Supabase SQL editor.
-- Times are Amsterdam local: the auction closes at 22:00 on the party night.
insert into settings (title, opens_at, closes_at, max_bid)
values ('Art auction for Nadia', '2026-12-13 12:00 Europe/Amsterdam', '2026-12-20 22:00 Europe/Amsterdam', 5000)
on conflict (id) do update set title = excluded.title, opens_at = excluded.opens_at,
  closes_at = excluded.closes_at, max_bid = excluded.max_bid;

-- One row per work. id = lot number on the QR card. image_url: a public https link
-- (e.g. from a public Supabase Storage bucket called "art").
insert into artworks (id, title, artist, medium, size, description, image_url, min_bid, step) values
  (1, 'Title', 'Artist', 'Photograph, giclée print', '40 × 50 cm', 'One or two lines about the work.', null, 100, 10)
on conflict (id) do update set title = excluded.title, artist = excluded.artist, medium = excluded.medium,
  size = excluded.size, description = excluded.description, image_url = excluded.image_url,
  min_bid = excluded.min_bid, step = excluded.step;
