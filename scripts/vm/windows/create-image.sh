#!/usr/bin/env bash

# Prepare the QCOW2 disk for the Windows test VM.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-${SCRIPT_DIR}/artifacts}"
mkdir -p "${ARTIFACT_DIR}"

ZIP_PATH="${ARTIFACT_DIR}/windev-hyperv.zip"
UNPACK_DIR="${ARTIFACT_DIR}/windev"
QCOW_PATH="${DISK_PATH:-${ARTIFACT_DIR}/aglit-windows.qcow2}"
TMP_QCOW="${QCOW_PATH}.tmp"

WINDEV_DOWNLOAD_URL="${WINDEV_DOWNLOAD_URL:-https://aka.ms/windev_VM_hyperv}"

require_cmd() {
  local cmd="$1"
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "Missing dependency '${cmd}'. Install it before continuing." >&2
    exit 1
  fi
}

require_cmd curl
require_cmd unzip
require_cmd qemu-img

if [[ -f "${QCOW_PATH}" ]]; then
  echo "QCOW2 disk ${QCOW_PATH} already exists."
  echo "Delete it or set DISK_PATH to build a new image."
  exit 1
fi

if [[ -f "${ZIP_PATH}" && "${WINDEV_FORCE_DOWNLOAD:-0}" != "1" ]]; then
  echo "Using cached download ${ZIP_PATH}"
else
  echo "Downloading Windows Dev Environment image..."
  curl -L "${WINDEV_DOWNLOAD_URL}" -o "${ZIP_PATH}"
fi

echo "Unpacking archive into ${UNPACK_DIR}..."
rm -rf "${UNPACK_DIR}"
mkdir -p "${UNPACK_DIR}"
unzip -q "${ZIP_PATH}" -d "${UNPACK_DIR}"

echo "Locating VHDX payload..."
VHDX_SOURCE="$(find "${UNPACK_DIR}" -maxdepth 2 -name '*.vhdx' -print -quit || true)"
if [[ -z "${VHDX_SOURCE}" ]]; then
  echo "Unable to locate a .vhdx file inside ${UNPACK_DIR}."
  echo "If Microsoft changed the archive structure, set VHDX_SOURCE manually."
  exit 1
fi

echo "Converting ${VHDX_SOURCE##*/} to QCOW2..."
qemu-img convert -p -O qcow2 "${VHDX_SOURCE}" "${TMP_QCOW}"

TARGET_DISK_SIZE="${TARGET_DISK_SIZE:-200G}"
echo "Resizing QCOW2 disk to ${TARGET_DISK_SIZE}..."
qemu-img resize "${TMP_QCOW}" "${TARGET_DISK_SIZE}" >/dev/null

mv "${TMP_QCOW}" "${QCOW_PATH}"

cat <<EOF
✅ Windows QCOW2 ready:
  ${QCOW_PATH}

Next step: run scripts/vm/windows/run-vm.sh to boot the VM.
EOF
