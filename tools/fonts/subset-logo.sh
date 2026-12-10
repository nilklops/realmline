#!/usr/bin/env bash
# The title logo's fonts, self-hosted and subset to the
# logo's characters only. Re-run when the game's name changes:
#   tools/fonts/subset-logo.sh
#  - client/public/fonts/logo.woff2: the name "Realmline" in Cinzel at weight 800, overlaps removed (made with
#    python3 -m fontTools.varLib.instancer Cinzel.ttf wght=800 --remove-overlaps -o Cinzel-800.ttf, needs skia-pathops;
#    overlapping contours draw lines inside the letters under -webkit-text-stroke) (SIL OFL 1.1,
#    https://github.com/google/fonts/tree/main/ofl/cinzel)
#  - client/public/fonts/logo-kana.woff2: its reading 「レルムライン」 in Shippori Mincho B1 ExtraBold (SIL OFL 1.1,
#    https://github.com/google/fonts/tree/main/ofl/shipporiminchob1)
# Needs fontTools + brotli (pip install fonttools brotli).
set -euo pipefail
cd "$(dirname "$0")/../.."
# FONTS: a folder with cinzel/Cinzel-800.ttf and ShipporiMinchoB1-ExtraBold.ttf (default <repo>/.fonts)
FONTS=${FONTS:-.fonts}
pyftsubset "${LOGO_FONT:-$FONTS/cinzel/Cinzel-800.ttf}" --text="${LOGO_TEXT:-Realmline}" --flavor=woff2 --layout-features='*' \
  --output-file=client/public/fonts/logo.woff2
pyftsubset "${KANA_FONT:-$FONTS/ShipporiMinchoB1-ExtraBold.ttf}" --text="${KANA_TEXT:-レルムライン}" --flavor=woff2 \
  --layout-features='*' --output-file=client/public/fonts/logo-kana.woff2
ls -l client/public/fonts/logo.woff2 client/public/fonts/logo-kana.woff2
