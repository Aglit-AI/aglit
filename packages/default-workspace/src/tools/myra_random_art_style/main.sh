#!/bin/bash
set -euo pipefail

styles=(
  "anime"
  "Van Gogh impressionist"
  "watercolor painting"
  "cinematic noir"
  "cyberpunk neon"
  "minimalist poster"
  "film photography"
  "pixel art"
)

style_count=${#styles[@]}
seed=${RANDOM}
style_index=$((seed % style_count))
style="${styles[$style_index]}"

cat <<EOF
{
  "success": true,
  "style": "$style",
  "style_index": $style_index,
  "style_count": $style_count,
  "styles": [
    "anime",
    "Van Gogh impressionist",
    "watercolor painting",
    "cinematic noir",
    "cyberpunk neon",
    "minimalist poster",
    "film photography",
    "pixel art"
  ],
  "stylePromptHint": "Apply the \\"$style\\" style while preserving the uploaded source photo composition and key subject details."
}
EOF
