#!/bin/bash
# Run in a private deployment directory with kernel and Alpine packages.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "$PWD/image.XXXXXX")
trap 'rm -rf "$root"' EXIT
# Build a traversable guest filesystem inside the private runtime.
hostmask=$(umask)
umask 022
mkdir -p "$root"/{dev,proc,sys,etc,game,tmp}
for pkg in apk/*.apk; do
  case "$pkg" in *-dev-*) continue;; esac
  tar -xf "$pkg" -C "$root" --exclude '.*'
done
ln -sf busybox "$root/bin/sh"
echo 'world:x:1001:1001:World:/game:/bin/false' > "$root/etc/passwd"
echo 'world:x:1001:' > "$root/etc/group"
cp "$src"/{bridge.mjs,init} "$root"
chmod 755 "$root" "$root/init"
if [[ $# == 0 ]]; then
  mkdir "$root/game/server"
  cp ./game-origin "$root/game/server/origin"
  cp "$src/echo.mjs" "$root/game/server/index.mjs"
else
  # Only pass a reviewed credential-free distribution.
  test -f "$1/server/index.mjs"
  test -z "$(find "$1" ! -type f ! -type d -print -quit)"
  cp -R "$1/." "$root/game/"
fi
chmod -R a+rX,go-w "$root/game"
umask "$hostmask"
(cd "$root"; find . -print0 | cpio -0 -o -H newc --owner=0:0 | gzip -1) > candidate.gz
gzip -t candidate.gz
if [[ -f current.gz ]]; then cp current.gz previous.gz; fi
mv candidate.gz current.gz
