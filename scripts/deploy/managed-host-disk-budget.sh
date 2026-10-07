#!/usr/bin/env bash
set -euo pipefail

deploy_root="${1:?deploy root required}"
guest_count="${2:?guest count required}"
# Argument 3 remains the legacy runtime-only mode for caller compatibility.
# Both modes use measured peak writes, never the VM's unused logical capacity.
payload_kib="${4:?measured source bundle size in KiB required}"
[[ "$guest_count" =~ ^[0-9]+$ && "$payload_kib" =~ ^[0-9]+$ ]] && (( payload_kib > 0 )) || {
  echo "Invalid managed deployment disk budget inputs" >&2; exit 1;
}
stage_path="$deploy_root"
[[ -d "$stage_path" ]] || stage_path="$(dirname "$stage_path")"

read_df() {
  df -Pk "$1" | awk 'END { print $1, $4 }'
}

read -r stage_device free_kib < <(read_df "$stage_path")
[[ "$free_kib" =~ ^[0-9]+$ ]] || { echo "Cannot read managed host free space" >&2; exit 1; }
# Budget the actual peak deployment writes, not all unused virtual disk capacity.
# Host: compressed transfer plus extraction beside the existing cache (2 bundles).
# Each guest: downloaded uncompressed tar plus candidate extraction (2 bundles).
# Allow 1 GiB per guest for tar headers, filesystem metadata and runtime setup.
# Budget deltas conservatively against the entire sealed source bundle too.
# The installation reserve belongs to the guest filesystem. This transport host
# only needs the measured staging and backing-image writes budgeted here.
required_kib=$((payload_kib * (2 + 2 * guest_count) + guest_count * 1024 * 1024))
found=0
seen_images=' '
for image in "$HOME"/.tart/vms/*/disk.img "$HOME"/Projects/aglit-mac/*/disk.img; do
  [[ -f "$image" ]] || continue
  image_key="$(/usr/bin/stat -L -f '%d:%i' "$image")"
  [[ "$seen_images" == *" $image_key "* ]] && continue
  seen_images+="$image_key "
  found=$((found + 1))
  read -r image_device _ < <(read_df "$image")
  [[ "$image_device" == "$stage_device" ]] || {
    echo "VM disk and deploy stage use different volumes; refusing unbudgeted deploy: $image" >&2
    exit 1
  }
done

if (( found < guest_count )); then
  echo "Found $found managed VM disk images for $guest_count guest targets; refusing unbudgeted deploy" >&2
  exit 1
fi
if (( free_kib < required_kib )); then
  echo "Managed host has ${free_kib} KiB free; requires ${required_kib} KiB for measured deployment staging. The VM installation reserve is checked inside each guest. Refusing deploy before writes." >&2
  exit 1
fi
echo "Managed host disk budget passed: ${free_kib} KiB free, ${required_kib} KiB required."
