#!/usr/bin/env bash
# Copies the images and the Tilda Sans font the old Tilda page uses into assets/,
# so the site no longer depends on Tilda's CDN. Run from the repo root (or via the
# "Fetch Tilda assets" GitHub Action). Must run while Tilda's CDN still serves them.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p assets/fonts

get() { echo "↓ $2"; curl -fsSL --retry 3 "$1" -o "$2"; }

get "https://static.tildacdn.com/tild3266-6562-4432-b137-363338633436/DSC_2223-Edit.jpg" assets/cover-original.jpg
get "https://static.tildacdn.com/tild3336-3830-4234-b033-323732393834/DSC_2356-2.jpg"    assets/nadia-original.jpg
get "https://static.tildacdn.com/tild6131-6338-4634-b663-303436383037/Copy_of_simply_42_x_.png" assets/favicon.png

# Tilda Sans (SIL OFL 1.1), the variable font the original page loads
get "https://static.tildacdn.com/fonts/tildasans/TildaSans-VF.woff2" assets/fonts/TildaSans-VF.woff2
cat > assets/fonts/tildasans.css <<'CSS'
/* Tilda Sans by ParaType for Tilda, SIL Open Font License 1.1 */
@font-face {
  font-family: "TildaSans";
  font-style: normal;
  font-weight: 250 1000;
  font-display: swap;
  src: url("TildaSans-VF.woff2") format("woff2-variations"), url("TildaSans-VF.woff2") format("woff2");
}
CSS

# Web-sized copies
resize() { # src dst maxpx quality
  if command -v sips >/dev/null; then sips -Z "$3" -s formatOptions "$4" "$1" --out "$2" >/dev/null
  elif command -v convert >/dev/null; then convert "$1" -auto-orient -resize "${3}x${3}>" -strip -quality "$4" "$2"
  else cp "$1" "$2"; fi
}
resize assets/cover-original.jpg assets/cover.jpg 2400 82
resize assets/nadia-original.jpg assets/nadia.jpg 240 85
cp assets/cover.jpg assets/og.jpg
rm -f assets/cover-original.jpg assets/nadia-original.jpg
ls -la assets assets/fonts
