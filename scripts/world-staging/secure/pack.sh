#!/bin/bash
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")" && pwd)
root=$(mktemp -d "$PWD/root.XXXXXX")
trap 'rm -rf "$root"' EXIT
test -f "$1/server/index.mjs"
test -z "$(find "$1" ! -type f ! -type d -print -quit)"
shasum -a 256 -c "$src/runtime.sha256"
umask 022
mkdir -p "$root"/{bin,dev,proc,sys,modules,jail/{data,game,proc,usr/bin}}
while read -r digest pkg; do
  case "$pkg" in
    apk/busybox-*.apk) tar -xf "$pkg" -C "$root" bin/busybox ;;
    apk/*-dev-*.apk) continue ;;
    apk/*.apk) tar -xf "$pkg" -C "$root/jail" --exclude '.*' ;;
  esac
done < "$src/runtime.sha256"
cp -R "$root/jail/lib" "$root/lib"
cp modules/{virtio_blk,crc16,mbcache,jbd2,ext4}.ko "$root/modules/"
if [[ ${2:-} == initialize ]]; then
  while read -r digest pkg; do
    case "$pkg" in
      packages/e2fsprogs-*.apk|packages/lib*.apk) tar -xf "$pkg" -C "$root" --exclude '.*' ;;
    esac
  done < "$src/runtime.sha256"
  touch "$root/initialize"
fi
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
