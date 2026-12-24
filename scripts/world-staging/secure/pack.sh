#!/bin/bash
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "$PWD/root.XXXXXX")
trap 'rm -rf "$root"' EXIT
test -f "$1/server/index.mjs"
test -z "$(find "$1" ! -type f ! -type d -print -quit)"
shasum -a 256 -c "$src/../runtime.sha256"
echo "bcb5d2b6662334fe1aaa75b1d04e0a7f66215bc8594b6f25e2c112c1b28dc2be  alpine.img" | shasum -a 256 -c -
umask 022
mkdir -p "$root"/{bin,dev,proc,sys,modules,jail/{data,game,proc,usr/bin}}
while read -r digest pkg; do
  case "$pkg" in
    apk/busybox-*.apk) tar -xf "$pkg" -C "$root" bin/busybox ;;
    apk/*-dev-*.apk) continue ;;
    apk/*.apk) tar -xf "$pkg" -C "$root/jail" --exclude '.*' ;;
  esac
done < "$src/../runtime.sha256"
cp -R "$root/jail/lib" "$root/lib"
for m in virtio_blk fat vfat nls_cp437 nls_iso8859-1; do
  tar -xOf alpine.img "*/$m.ko" > "$root/modules/$m.ko"
  test -s "$root/modules/$m.ko"
done
cp "$src/init" "$root/init"
chmod 755 "$root/init"
cp "$src/bridge.mjs" "$root/jail/bridge.mjs"
chmod 755 "$root" "$root/init" "$root/jail"
cp -R "$1/." "$root/jail/game/"
chmod -R a+rX,go-w "$root/jail/game"
test ! -e "$root/jail/bin/sh"
umask 077
(cd "$root"; find . -print0 | cpio -0 -o -H newc --owner=0:0 | gzip -1) > candidate.gz
gzip -t candidate.gz
