truncate notifications, bids, bidders, artworks, settings restart identity cascade;
insert into settings (title, closes_at) values ('Test', now() + interval '2 hours');
insert into artworks (id, title, artist, medium, size, description, min_bid, step) values
 (7, 'Fog over the IJ', 'Nadia', 'Photograph, giclée print', '40 × 50 cm', 'Taken at dawn from the NDSM ferry.', 100, 10),
 (8, 'Neon cats', 'Katya', 'LED, acrylic', '60 × 30 cm', null, 80, 5),
 (9, 'Not yet', 'X', null, null, null, 10, 1);
update artworks set visible = false where id = 9;
insert into artworks (id, title, artist, medium, sale_type, price, min_bid, quantity, sold_count, sold_at) values
 (10, 'Goat mug', 'Ivo', 'Ceramic', 'fixed', 25, null, 5, 2, null),
 (11, 'Small print', 'Nadia', 'Print', 'fixed', 40, null, 1, 1, now());
insert into sales (artwork_id, paid_via, sold_by, amount) values (10, 'cash', 'Anna', 25), (10, 'tikkie', 'Ben', 25), (11, 'cash', 'Anna', 40);
update artworks set image_url = 'https://example.test/fog-1.jpg', images = '{https://example.test/fog-2.jpg,https://example.test/fog-3.jpg}' where id = 7;
