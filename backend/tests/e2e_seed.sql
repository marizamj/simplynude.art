truncate notifications, bids, bidders, artworks, settings restart identity cascade;
insert into settings (title, closes_at) values ('Test', now() + interval '2 hours');
insert into artworks (id, title, artist, medium, size, description, min_bid, step) values
 (7, 'Fog over the IJ', 'Nadia', 'Photograph, giclée print', '40 × 50 cm', 'Taken at dawn from the NDSM ferry.', 100, 10),
 (8, 'Neon cats', 'Katya', 'LED, acrylic', '60 × 30 cm', null, 80, 5),
 (9, 'Not yet', 'X', null, null, null, 10, 1);
update artworks set visible = false where id = 9;
