#!/bin/bash
# Compile the same Console entry that ships in the mobile WebView, in a private output directory.
set -eu
cd "$(dirname "$0")/../../.."
output="$HOME/.aglit-ai/development/try-room"
mkdir -p "$output"
export AGLIT_VITE_MAIN_ENTRY_ONLY=1 AGLIT_VITE_BUILD_OUT_DIR="$output/console" RAYON_NUM_THREADS=2
revision=$(git rev-parse HEAD)
cd packages/desktop-app
nice -n 10 node --max-old-space-size=3400 ../../node_modules/vite/bin/vite.js build --mode production --emptyOutDir
printf '%s\n' "$revision" > "$output/revision"
