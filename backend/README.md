# Silent auction (backend)

This folder holds the database, the bid function and the tests. The pages themselves live in `fundraiser/auction/`.

A small silent-auction site for the benefit party: a catalogue, one page per artwork with a live highest bid and a bid form, and a leaderboard for a screen at the venue. Every bid is kept, so if a winner disappears you go to the next person on the list.

```
fundraiser/auction/       (at the repo root) static site, served at simplynude.art/fundraiser/auction/
  index.html              catalogue
  art.html?id=N           artwork page + bid form   ← QR codes point here
  screen.html             venue leaderboard (dark, 1080p)
  admin.html              team page: add / edit / hide lots, make lots from open-call submissions
  desk.html               sales desk at the party: mark fixed-price items sold (payment method + who handled it)
  labels.html?ids=1,2     A4 label sheets (8 per page) with QR codes, opened from admin.html
  config.js               ← put your Supabase URL + anon key here
  vendor/supabase.js      supabase-js, vendored so the site needs no CDN
backend/supabase/
  migrations/…_auction.sql   tables, row-level security, place_bid(), views
  functions/place-bid/       the only way to bid: validates, calls place_bid, sends outbid email + SMS
  functions/place-bid/lib/  validation (email/phone/name) and notifications (Resend, Twilio)
  seed_example.sql           settings + artwork rows to copy from
backend/tests/            DB, concurrency, unit, integration and browser tests
```

## How it works

- **Bids only go through the edge function.** The browser can read artworks and bids (display name + amount), nothing else. Contact details sit in `bidders`, which the public key can't read.
- **`place_bid` locks the artwork row**, so two simultaneous bids can't both win. It checks the minimum (`current + step`, or `min_bid`), opening/closing times, a max-bid cap, and allows 5 bids per person per minute.
- **Input checks (server side):**
  - email: format, the domain must exist (MX or A record), common typos get a "Did you mean …gmail.com?", and disposable inboxes are refused
  - phone: parsed with libphonenumber; Dutch numbers work in any format (06…, +31…, 0031…), foreign numbers need their country code; it must be a mobile number, stored as +316…
  - name: letters only, at least 2, and keyboard mashes like "asdf" or "aaaa" are refused
  - plus a consent checkbox and a hidden honeypot field against bots
- **Outbid alerts** go to the previous top bidder by email and SMS, after the response is sent, so a slow provider never slows down a bid. SMS has a 10-minute cooldown per person per artwork and quiet hours (23:00–09:00 Amsterdam). Every send is logged in `notifications`.
- **Live updates:** pages subscribe to new bids over Supabase Realtime, and poll every 10–15 s as a fallback.

## Deploy (about 30–45 minutes)

1. **Supabase project:** create one at supabase.com (region: Frankfurt or another EU region).
2. **Database:** paste `supabase/migrations/20261126000000_auction.sql` into the SQL editor and run it. Then edit and run `seed_example.sql`.
   - Check *Database → Publications → supabase_realtime*: `bids` should be ticked. The migration does this if the publication exists.
3. **Images:** one main photo per work in `artworks.image_url` (catalogue card, labels, link previews), plus optional extra photos in `artworks.images` shown on the lot page. Photos live in `fundraiser/auction/img/works/` (4:5, 1280 × 1600, soft off-white background), each with a `-640.jpg` copy that catalogue cards and thumbnails use; or in a public Storage bucket.
4. **Email (Resend):** create an account, add your domain and set its DNS records (SPF/DKIM), then create an API key.
5. **SMS (Twilio):** create an account and either buy a number or use an alphanumeric sender like `NadiaArt`. Check Twilio's Netherlands guidelines for sender rules. A trial account can only text verified numbers, so upgrade before the event. Budget roughly €0.08–0.10 per SMS.
6. **Edge function:**
   ```bash
   npm i -g supabase
   supabase login
   supabase link --project-ref YOUR_REF
   # While on GitHub Pages; switch both to https://simplynude.art… after the move.
   supabase secrets set SITE_URL=https://marizamj.github.io/simplynude.art/fundraiser/auction \
     AUCTION_TITLE="Nadia's benefit auction" ALLOWED_ORIGIN=https://marizamj.github.io \
     RESEND_API_KEY=re_… EMAIL_FROM="Nadia's auction <auction@simplynude.art>" \
     TWILIO_ACCOUNT_SID=AC… TWILIO_AUTH_TOKEN=… TWILIO_FROM=NadiaArt
   supabase functions deploy place-bid
   ```
   Optional settings: `SMS_QUIET_START` and `SMS_QUIET_END` (hours, default 23 and 9; set them equal to turn quiet hours off) and `SMS_COOLDOWN_MINUTES` (default 10). If you leave out the email or SMS keys, that channel is skipped, and the logs show `skipped`.
7. **Site:** put the URL and anon/publishable key in `fundraiser/auction/config.js` and push. GitHub Pages publishes it with the rest of the site (see the README at the repo root).
8. **Labels:** on `admin.html`, tick the lots and press **Print labels for selected**. Each label has the lot number, title, artist and a QR code for `https://simplynude.art/lot/?N`, which `/lot/` redirects to that lot's bidding page. The domain comes from `PUBLIC_SITE_URL` in `config.js`, so print them once simplynude.art serves this site. Print at 100% scale (not "fit to page") on matte card, then cut along the dashed lines, or on 8-up A4 label sheets (105 × 74 mm) with cut lines turned off.

**Do a dress rehearsal before the night:**
- Bid from two phones and check that the outbid email and SMS arrive.
- Leave `screen.html` running for an hour.
- Sign in on `admin.html` and `desk.html` on the phones you'll use at the party, mark a test item sold and undo it, and scan a printed label.

## Adding works (team page)

Every lot lives in `artworks`, whether it came through the open call or not; the catalogue, bidding pages and labels only read that table. The team adds lots on `fundraiser/auction/admin.html`.

**Set up once:**
1. Run the `20261217…` migrations in `supabase/migrations/` in order (team catalogue, fixed price, sales desk, policy tidy, sales private, team delete, fixed quantity, undo sale once, sale count, artwork images) in the SQL editor, then:
   ```sql
   insert into team_members (email, role) values ('team@simplynude.art', 'admin'), ('desk@simplynude.art', 'desk');
   ```
2. **Authentication → Users → Add user → Create new user**, twice, each with its own passphrase (4–5 random words) and **Auto Confirm User** ticked:
   - `team@simplynude.art` (`TEAM_EMAIL` in `config.js`): full access on `admin.html`
   - `desk@simplynude.art` (`DESK_EMAIL`): only `desk.html`, for whoever is at the desk
3. **Authentication → Sign In / Providers:** turn off **Allow new users to sign up**, so these are the only accounts. Under **Email**, turn on **Prevent use of leaked passwords** if your plan offers it.

**How access works:** there are two shared passwords: the team password (full access) and the desk password (sales only). Supabase checks the password and rate-limits attempts; passwords are never in the site's code. Only emails in `team_members` get anything beyond what the public sees (`is_team()` in row-level security). The team can read every lot (hidden too), add lots, edit them and show/hide them. The team can delete a lot that has no bids (Edit → Delete lot) and delete open-call submissions. A lot with bids can't be deleted, because its bids are the winner and backup list: hide it instead. A sold fixed-price item can't be deleted until its sale is undone. Lots can't be renumbered. From submissions the team sees the work details but not the artist's email or IP hash, and can only set `status` and `lot_id`. Bidders' contacts stay dashboard-only.

**The desk account** can only read lots and call `record_sale` / `undo_sale`. It can't add, edit or hide lots, and it can't see submissions. The team password also works on `desk.html`, and then the desk links back to the catalogue page.

**Changing a password** (someone leaves, or after the party): Authentication → Users → that user → change the password, then sign out every device, since phones that are already signed in otherwise stay signed in:
```sql
delete from auth.sessions where user_id = (select id from auth.users where email = 'team@simplynude.art'); -- or desk@…
```
Signed-in pages stop working within an hour (when their current token expires) and ask for the new password.

**Fixed-price items** live in the same table with `sale_type = 'fixed'`, a `price` and a `quantity` (default 1; e.g. 20 for a stack of prints). Each sale at the desk lowers what's left; when none are left the item is sold out. The catalogue and item page show "3 of 5 left". The quantity can be changed later, but not below what's already sold. A lot that already has bids can't be switched between auction and fixed price. They're sold in person at the party: the public catalogue lists them under "Buy at the party", their page shows the price instead of a bid form, bids on them are refused, and the venue screen leaves them out. When one is paid for, the desk taps **Sold** on `desk.html`, picks how many (for items with a quantity), how it was paid (cash, Tikkie, card, or other with a note) and enters their name, which the phone remembers. A purchase of several pieces is one sale (`sales.count`, `sales.amount` = the total). The catalogue then shows a Sold badge. Two phones can't sell the last one twice: the second is told it's sold out and who sold it. Each sale is a row in the Sold list and can be undone there. `sales.amount` keeps the price at the time of the sale. The top of the page shows the total and a split per payment method, for counting the cash box at the end. For a full list afterwards:
```sql
select a.id, a.title, a.artist, s.amount, s.paid_via, s.sale_note, s.sold_by, s.created_at at time zone 'Europe/Amsterdam' as sold_at
from sales s join artworks a on a.id = s.artwork_id order by s.created_at;
```
Whether an item is sold out and how many are left are public (`artworks.sold_at`, `quantity`, `sold_count`); how it was paid and who handled it are in `sales`, which only the desk and team accounts can read.

**Using it:** "Make a lot" on an open-call submission fills in the form; saving creates the lot and marks the submission accepted with its `lot_id`. "Add a lot" is for everything else. New lots start hidden; tick **Shown** when the photo and details are ready, which also makes them biddable.

## On the night

- **Closing:** set the closing time in `settings.closes_at`. To close one lot early, use `artworks.closes_at`. The countdown turns orange in the last 10 minutes.
- **Big bids:** a bid above `max_bid` is refused online. Handle it in person.
- **Winners and backups:** run this in the SQL editor:
  ```sql
  select artwork_id, title, rank, amount, name, email, phone
  from backup_list order by artwork_id, rank;
  ```
  Rank 1 is the winner, rank 2 is the first backup, and so on. There's one row per person, at their highest bid. Export it as CSV from the results panel.
- **Afterwards:** once every work is paid and picked up, run `select erase_contacts();`. It wipes names, emails and phones and keeps the amounts. The bid form promises this.

## Raspberry Pi

Hosting the site on the Pi won't make it faster for bidders. Supabase and the static host are already served close to Amsterdam. A Pi on your home connection adds a single point of failure: power, Wi-Fi, an SD card, or a tunnel to keep alive during the party.

The Pi is a good **screen driver** for the venue, though. Run Chromium in kiosk mode on `screen.html`, connected by HDMI to a TV or projector:

```bash
# Raspberry Pi OS (Bookworm, desktop). Autostart on login:
mkdir -p ~/.config/autostart
cat > ~/.config/autostart/auction.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=Auction screen
Exec=chromium-browser --kiosk --noerrdialogs --disable-infobars --incognito https://simplynude.art/fundraiser/auction/screen.html
EOF
# Optional: stop the screen from blanking
sudo raspi-config nonint do_blanking 1
```

## Tests

```bash
npm install                 # test deps (postgres client, supabase-js types)
./tests/run_all.sh          # DB rules (incl. team, fixed-price and sales desk access), concurrency (bids, desk sales, undo), validation, notifications, integration
./tests/run_e2e.sh          # real browser against the real handler + Postgres (needs Playwright + Chrome)
```

The tests need a local Postgres 15+ (they create the `anon`, `authenticated` and `service_role` roles the way Supabase does) and Deno (`npx deno`). Email and SMS providers are faked in tests. Nothing is sent.

## Open call (artist submissions)

`fundraiser/open-call/` is a form where artists submit a work: their details, 1–5 photos (shrunk in the browser to 2000 px), title, medium, size, how it should be sold, catalogue yes/no, how it gets to Amsterdam, and whether they're coming. One form per work; the artist's own details are remembered for the next one.

- **`submit-work` edge function** validates everything (artist names allow studio names and numbers but no links; prices understand `1.000`, `1,000` and `80,50` and start at €5; real image types only; honeypot; max 10 per email, 20 per IP and 60 in total per hour), saves the text in the private `submissions` table (photos are **not** stored), then emails the team with the photos attached. All text is sanitised first: invisible and direction-override characters and HTML tags are removed, and values that would run as spreadsheet formulas are refused.
- **Team email** goes to `SUBMISSIONS_TO` (default mayak.art.group@gmail.com) with the photos attached (max 4 MB each, so all 5 always fit). **This email is the only copy of the photos**; if it fails, the details are sent again without them, with a note to ask the artist. **Reply-To is the artist**, so you can answer straight from your inbox. If Resend rate-limits it, it's retried once.
- **Artist confirmation** is **off** (set the secret `ARTIST_CONFIRMATION=on` to turn it on, once `EMAIL_FROM` is a real, monitored address). It contains nothing from the form (no name, no title), because anyone can type any address in; it's sent at most once per address per day and 40 per day in total. It's sent only when `EMAIL_FROM` is set, because that needs a verified domain in Resend. Without it the team email comes from `onboarding@resend.dev`, which Resend only delivers to the address of your Resend account.
- Every submission is saved even if email fails. `team_email` / `artist_email` on the row say `sent`, `failed: …` or `skipped: …`.

Secrets (dashboard → Edge Functions → Secrets, or `supabase secrets set`):

| Secret | |
|---|---|
| `RESEND_API_KEY` | required for email |
| `EMAIL_FROM` | once simplynude.art is verified in Resend, e.g. `Nadia's benefit auction <auction@simplynude.art>` |
| `SUBMISSIONS_TO` | optional, default mayak.art.group@gmail.com |
| `ARTIST_CONFIRMATION` | `on` to email artists a confirmation; off by default |
| `OPEN_CALL_ORIGINS` | optional, default `https://simplynude.art,https://www.simplynude.art,https://marizamj.github.io` |
| `IP_SALT` | optional; defaults to the service role key, so stored IP hashes can't be reversed |

Deploy: `supabase functions deploy submit-work` (config.toml turns off JWT checks for it). It bundles `place-bid/lib/validate.ts`, so after changing that file redeploy **both** functions.

**Going through submissions** (SQL editor):
```sql
select created_at, artist_name, email, artist_bio, title, medium, size, sale_type, price, delivery, attending, status, team_email
from submissions order by created_at desc;
```
**Check for emails that didn't arrive** now and then (e.g. if the free plan's 100 emails a day ran out):
```sql
select created_at, artist_name, title, team_email from submissions
where team_email is null or team_email not like 'sent%' order by created_at desc;
```
Mark a work with `update submissions set status = 'accepted' where id = '…';` (or `declined` / `withdrawn`), and once it's in the auction, set `lot_id` to its `artworks.id`.

## Keeping the free project awake

Supabase pauses free projects after a week with too little activity. `.github/workflows/keep-supabase-awake.yml` reads one row with the public key every 3 days. If it ever fails, GitHub emails you; restore the project in the Supabase dashboard. You can run it by hand under **Actions → Keep Supabase awake → Run workflow**.
