#!/bin/bash
# Prepare the desktop once, then use read-only backing files.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root="$HOME/.aglit-ai/linux-preview"
arch=${1:-arm64}
cpu=arm64
serial=ttyAMA0
release=20261209-2687
digest=926d2b1d837b0ea2fbca66cebf07344f3510762e18f3d0a21c7688cc9992a6f099d0a4e5cd6ad28c8e0a45cc40f6849e5c9f46a61c392199ecade94a27bc92fc
if [[ "$arch" == x64 ]]; then
  root="$root-x64"
  cpu=amd64
  serial=ttyS0
  digest=57c43b80ddfa1d097bbc97d4cade1b13e6804bbd292e529354a5abe492e43a4f9b215f38ec6229cd517621caa2970fba7905a3df5b7869de26faa42e5ad77795
elif [[ "$arch" != arm64 ]]; then
  echo 'Choose arm64 or x64' >&2
  exit 1
fi
mkdir -p "$root"
base="$root/debian-13-generic-$cpu.qcow2"
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo "Apple silicon required"; exit 1; }
[[ ! -e "$root/desktop.qcow2" ]] || { echo "Desktop image already prepared"; exit 0; }
work=$(mktemp -d "$root/build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
if [[ ! -e "$base" ]]; then
  curl -fsSL --proto '=https' --retry 2 -o "$work/cloud.img" \
    "https://cloud.debian.org/images/cloud/trixie/$release/debian-13-generic-$cpu-$release.qcow2"
  echo "$digest  $work/cloud.img" | shasum -a 512 -c -
  mv "$work/cloud.img" "$base"
else
  echo "$digest  $base" | shasum -a 512 -c -
fi
chmod 400 "$base"
mkdir "$work/seed"
sed "s/ttyAMA0/$serial/g" linux-prepare.sh >"$work/seed/user-data"
echo 'instance-id: aglit-image-builder' > "$work/seed/meta-data"
hdiutil makehybrid -iso -joliet -default-volume-name cidata -o "$work/seed.iso" "$work/seed"
qemu-img create -q -f qcow2 -F qcow2 -b "$base" "$work/aglit-linux.qcow2" 12G
echo "Building XFCE desktop. See $root/build.log"
# Inherit no manual smoke-harness disk, firmware or network overrides.
: >"$root/build.log"
python3 linux-vm.py --arch "$arch" build-guest "$work"
grep -q '^AGLIT_BUILD_COMPLETE' "$root/build.log" || { tail -20 "$root/build.log"; exit 1; }
qemu-img check "$work/aglit-linux.qcow2"
chmod 400 "$work/aglit-linux.qcow2"
mv "$work/aglit-linux.qcow2" "$root/desktop.qcow2"
