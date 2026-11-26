# simplynude.art

Nadia's site, moved off Tilda into plain HTML.

| Path | What it is |
|---|---|
| `/` | The *simply nude* landing page: a copy of the Tilda page |
| `/fundraiser/` | The fundraiser for Nadia's treatment |
| `/fundraiser/auction/` | Silent auction: catalogue, artwork pages, venue screen (`screen.html`) |

```
index.html                 landing page
assets/                    images and fonts for the landing page (see "Before Tilda ends")
fundraiser/index.html      fundraiser page
fundraiser/img/            photos of Nadia
fundraiser/auction/        auction pages (static); set Supabase keys in config.js
backend/                   auction database, bid function, tests (never published)
scripts/fetch-tilda-assets.sh
.github/workflows/pages.yml  deploys the site to GitHub Pages on every push to main
CNAME.later                custom domain file, for when the site moves to simplynude.art
```

No build step. To preview locally, run `python3 -m http.server 8000` and open http://localhost:8000.

## Before Tilda ends: copy the images

Until you do this, the landing page loads its cover photo and Nadia's portrait from Tilda's CDN, so it keeps working in the meantime. Run this once on your Mac, **while the Tilda site is still live**:

```bash
./scripts/fetch-tilda-assets.sh
git add assets && git commit -m "Self-host landing page images and font" && git push
```

It downloads the cover photo, the author photo, the favicon and the share image into `assets/`. It also tries to fetch Tilda Sans, the font the old page used, which is open source. If the font isn't available, the page uses Jost, which looks very close.

## Hosting

**Now:** GitHub Pages at **https://marizamj.github.io/simplynude.art/** (the fundraiser is at `/fundraiser/`, the auction at `/fundraiser/auction/`). All links in the site are relative, so the same files work there and on the real domain.

One-time setup: in the repo, open **Settings → Pages → Build and deployment** and set **Source: GitHub Actions**. Every push to `main` then deploys. Only `index.html`, `assets/` and `fundraiser/` are published; `backend/` is not.

**Later, moving to simplynude.art:**
1. Rename `CNAME.later` to `CNAME`, and uncomment `cp CNAME _site/` in `.github/workflows/pages.yml`.
2. In **Settings → Pages**, set **Custom domain** to `simplynude.art`.
3. At your registrar, replace the records that point to Tilda:
   - `A` records for `simplynude.art`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - `CNAME` for `www`: `marizamj.github.io`
4. Once the certificate is issued, tick **Enforce HTTPS**.
5. Update the auction secrets in Supabase: `SITE_URL=https://simplynude.art/fundraiser/auction` and `ALLOWED_ORIGIN=https://simplynude.art`, so outbid messages link to the new address and bids are accepted from it.

The repo holds no secrets: the Supabase anon key in `config.js` is meant to be public, and every other key lives in Supabase secrets.

## Auction

See [backend/README.md](backend/README.md) for setting up Supabase, email, SMS and the venue screen.
