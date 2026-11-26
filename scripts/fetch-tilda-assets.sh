#!/usr/bin/env bash
# Downloads the images (and the Tilda Sans font) the current Tilda site uses into assets/,
# so the new site no longer depends on Tilda's CDN. Run once from the repo root, then commit.
# Run it BEFORE the Tilda subscription ends.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p assets/fonts

get() { echo "↓ $2"; curl -fsSL "$1" -o "$2"; }

get "https://static.tildacdn.com/tild3266-6562-4432-b137-363338633436/DSC_2223-Edit.jpg" assets/cover-original.jpg
get "https://static.tildacdn.com/tild3336-3830-4234-b033-323732393834/DSC_2356-2.jpg"    assets/nadia-original.jpg
get "https://static.tildacdn.com/tild3035-3165-4865-b339-616631636137/Copy_of_simply_42_x_.png" assets/og.png
get "https://static.tildacdn.com/tild6131-6338-4634-b663-303436383037/Copy_of_simply_42_x_.png" assets/favicon.png

# Web-sized copies (macOS `sips`; on Linux use ImageMagick: convert in.jpg -resize 2400x2400\> -quality 82 out.jpg)
if command -v sips >/dev/null; then
  sips -Z 2400 -s formatOptions 82 assets/cover-original.jpg --out assets/cover.jpg >/dev/null
  sips -Z 240  -s formatOptions 85 assets/nadia-original.jpg --out assets/nadia.jpg  >/dev/null
else
  cp assets/cover-original.jpg assets/cover.jpg; cp assets/nadia-original.jpg assets/nadia.jpg
fi
rm -f assets/cover-original.jpg assets/nadia-original.jpg

# Tilda Sans is open source (SIL OFL 1.1): github.com/TildaPublishing/TildaSans
base="https://raw.githubusercontent.com/TildaPublishing/TildaSans/main/fonts/webfonts"
ok=1
for w in Light Regular Semibold Bold; do
  curl -fsSL "$base/TildaSans-$w.woff2" -o "assets/fonts/TildaSans-$w.woff2" || ok=0
done
if [ "$ok" = 1 ]; then
  cat > assets/fonts/tildasans.css <<'CSS'
@font-face { font-family: "TildaSans"; src: url("TildaSans-Light.woff2") format("woff2"); font-weight: 300; font-display: swap; }
@font-face { font-family: "TildaSans"; src: url("TildaSans-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "TildaSans"; src: url("TildaSans-Semibold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "TildaSans"; src: url("TildaSans-Bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
CSS
  echo "✓ Tilda Sans installed"
else
  rm -f assets/fonts/TildaSans-*.woff2
  echo "! Couldn't fetch Tilda Sans; the site falls back to Jost, which looks close."
fi
echo "Done. Check the site locally (python3 -m http.server) and commit assets/."
