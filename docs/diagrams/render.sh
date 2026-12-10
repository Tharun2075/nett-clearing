#!/usr/bin/env bash
# Render every docs/diagrams/*.mmd to a brand-coloured SVG (colours from the Nett BRAND.lock light theme).
# Needs @mermaid-js/mermaid-cli (mmdc), run through npx if it is not installed.
set -euo pipefail
cd "$(dirname "$0")"
MMDC=$(command -v mmdc || echo "npx -y @mermaid-js/mermaid-cli@11")
for f in *.mmd; do
  $MMDC -q -i "$f" -o "${f%.mmd}.svg" -c mermaid-config.json -b '#FFFFFF'
done
# Mermaid keeps a few built-in greys and blacks no theme variable reaches; map them onto brand tokens.
for s in *.svg; do
  perl -pi -e '
    s/#eaeaea\b/#DADCE3/gi; s/#(?:666666|666)\b/#5B6275/gi; s/#(?:999999|999)\b/#5B6275/gi;
    s/#(?:333333|333)\b/#141826/gi; s/#(?:000000|000)\b/#141826/g; s/#fff\b/#FFFFFF/gi;
    s/\bblack\b/#141826/g; s/\bwhite\b/#FFFFFF/g;
    s/rgba\(185, ?185, ?185, ?1\)/#DADCE3/g; s/rgba\(0, ?0, ?0, ?0\.2\)/#5B6275/g;
    s/rgb\(0 0 0 \/ 0\.4\)/#5B6275/g; s/rgba\(255, ?255, ?255, ?0\.5\)/#FFFFFF/g; s/rgb\(255, ?255, ?255\)/#FFFFFF/g;
  ' "$s"
done
