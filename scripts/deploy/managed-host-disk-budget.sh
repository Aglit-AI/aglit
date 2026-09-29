#!/usr/bin/env bash
set -euo pipefail

deploy_root="${1:?deploy root required}"
guest_count="${2:?guest count required}"
delta_payload_kib="${3:-}"
reserve_kib=$((20 * 1024 * 1024))
stage_path="$deploy_root"
[[ -d "$stage_path" ]] || stage_path="$(dirname "$stage_path")"

read_df() {
  df -Pk "$1" | awk 'END { print $1, $4 }'
}

read -r stage_device free_kib < <(read_df "$stage_path")
[[ "$free_kib" =~ ^[0-9]+$ ]] || { echo "Cannot read managed host free space" >&2; exit 1; }
required_kib="$reserve_kib"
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
  read -r logical_bytes allocated_blocks < <(/usr/bin/stat -f '%z %b' "$image")
  [[ "$logical_bytes" =~ ^[0-9]+$ && "$allocated_blocks" =~ ^[0-9]+$ ]] || {
    echo "Cannot read VM disk allocation: $image" >&2
    exit 1
  }
  remaining_bytes=$((logical_bytes - allocated_blocks * 512))
  if (( remaining_bytes > 0 )); then
    required_kib=$((required_kib + (remaining_bytes + 1023) / 1024))
  fi
done

if (( found < guest_count )); then
  echo "Found $found managed VM disk images for $guest_count guest targets; refusing unbudgeted deploy" >&2
  exit 1
fi
if [[ -n "$delta_payload_kib" ]]; then
  [[ "$delta_payload_kib" =~ ^[0-9]+$ ]] || { echo "Cannot size managed delta payload" >&2; exit 1; }
  # Runtime deltas stage once on the host, once in each guest, then promote
  # inside each guest. Budget those writes rather than the guest's entire
  # theoretical sparse disk growth, which can exceed host capacity for years.
  required_kib=$((reserve_kib + delta_payload_kib * (1 + 2 * guest_count)))
fi
if (( free_kib < required_kib )); then
  echo "Managed host has ${free_kib} KiB free; requires ${required_kib} KiB for VM disk growth or staged delta and 20 GiB reserve. Refusing deploy before writes." >&2
  exit 1
fi
echo "Managed host disk budget passed: ${free_kib} KiB free, ${required_kib} KiB required."
