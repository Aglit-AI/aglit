#!/bin/zsh
APP="/Users/admin/.aglit-ai/deploy/aglit-ai/release/mac-arm64/Aglit AI.app/Contents/Resources"
ls -ld "$APP"
for p in \
  "app.asar" \
  "app.asar.unpacked" \
  "app.asar.unpacked/dist-electron/runtime/node" \
  "app.asar.unpacked/node_modules/node-pty" \
  "app" \
  "app/dist-electron/runtime/node" \
  "app/node_modules/node-pty" \
  "app/package.json"
do
  if [ -e "$APP/$p" ]; then echo "YES $p"; else echo "NO  $p"; fi
done
