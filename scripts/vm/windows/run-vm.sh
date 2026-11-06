#!/usr/bin/env bash

# Boot the prepared Windows VM using QEMU.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-${SCRIPT_DIR}/artifacts}"
DISK_PATH="${DISK_PATH:-${ARTIFACT_DIR}/aglit-windows.qcow2}"
QEMU_BIN="${QEMU_BIN:-qemu-system-x86_64}"
MEMORY_MB="${MEMORY_MB:-12288}"
SMP="${SMP:-4}"
RDP_PORT="${RDP_PORT:-3390}"
WINRM_PORT="${WINRM_PORT:-55985}"
MONITOR_PORT="${MONITOR_PORT:-55565}"
HTTP_PORT="${HTTP_PORT:-58080}"
HOST_SHARE_DIR="${HOST_SHARE_DIR:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
ENABLE_SMB="${ENABLE_SMB:-0}"
host_os="$(uname -s)"
host_arch="$(uname -m)"

if [[ ! -f "${DISK_PATH}" ]]; then
  echo "Disk image ${DISK_PATH} not found. Run create-image.sh first." >&2
  exit 1
fi

if [[ ! -d "${HOST_SHARE_DIR}" ]]; then
  echo "Share directory ${HOST_SHARE_DIR} does not exist." >&2
  exit 1
fi

if ! command -v "${QEMU_BIN}" >/dev/null 2>&1; then
  echo "QEMU binary ${QEMU_BIN} not found in PATH." >&2
  exit 1
fi

# Resolve default OVMF paths (firmware is required for Windows 11).
if [[ -z "${OVMF_CODE_PATH:-}" ]]; then
  maybe_code="$(cd "$(dirname "$(command -v "${QEMU_BIN}")")/../share/qemu" 2>/dev/null && pwd)"
  if [[ -n "${maybe_code}" && -f "${maybe_code}/edk2-x86_64-code.fd" ]]; then
    OVMF_CODE_PATH="${maybe_code}/edk2-x86_64-code.fd"
  fi
fi

if [[ -z "${OVMF_VARS_TEMPLATE:-}" ]]; then
  maybe_vars="$(cd "$(dirname "$(command -v "${QEMU_BIN}")")/../share/qemu" 2>/dev/null && pwd)"
  if [[ -n "${maybe_vars}" && -f "${maybe_vars}/edk2-x86_64-vars.fd" ]]; then
    OVMF_VARS_TEMPLATE="${maybe_vars}/edk2-x86_64-vars.fd"
  fi
fi

if [[ -z "${OVMF_CODE_PATH:-}" || ! -f "${OVMF_CODE_PATH}" ]]; then
  echo "OVMF_CODE_PATH is not set and the default firmware could not be located." >&2
  echo "Set OVMF_CODE_PATH to the edk2-x86_64-code.fd file shipped with QEMU." >&2
  exit 1
fi

OVMF_VARS_PATH="${OVMF_VARS_PATH:-${ARTIFACT_DIR}/OVMF_VARS.fd}"
if [[ ! -f "${OVMF_VARS_PATH}" ]]; then
  if [[ -z "${OVMF_VARS_TEMPLATE:-}" || ! -f "${OVMF_VARS_TEMPLATE}" ]]; then
    echo "OVMF vars template not found. Set OVMF_VARS_TEMPLATE to edk2-x86_64-vars.fd." >&2
    exit 1
  fi
  cp "${OVMF_VARS_TEMPLATE}" "${OVMF_VARS_PATH}"
fi

# Choose acceleration settings.
ACCEL_FLAGS=()
if [[ -n "${QEMU_ACCEL:-}" ]]; then
  ACCEL_FLAGS=( -accel "${QEMU_ACCEL}" )
else
  if [[ "${host_arch}" == "x86_64" ]]; then
    if [[ "${host_os}" == "Darwin" ]]; then
      ACCEL_FLAGS=( -accel hvf )
    else
      ACCEL_FLAGS=( -accel kvm )
    fi
  else
    # Apple Silicon / other hosts fall back to TCG.
    ACCEL_FLAGS=( -accel tcg )
  fi
fi

# Build network options with optional SMB
SMB_OPT=""
if [[ "${ENABLE_SMB}" == "1" ]]; then
  SMB_OPT=",smb=${HOST_SHARE_DIR}"
fi

NET_OPTS=(
  -netdev "user,id=net0,hostfwd=tcp::${RDP_PORT}-:3389,hostfwd=tcp::${WINRM_PORT}-:5985,hostfwd=tcp::${HTTP_PORT}-:8080${SMB_OPT}"
  -device e1000-82545em,netdev=net0
)

CPU_ARGS=()
if [[ "${host_arch}" == "x86_64" ]]; then
  CPU_ARGS=( -cpu host )
else
  CPU_ARGS=( -cpu qemu64 )
fi

echo "Starting Windows VM..."
"${QEMU_BIN}" \
  -name "Aglit Windows VM" \
  -machine q35 \
  "${ACCEL_FLAGS[@]}" \
  -m "${MEMORY_MB}" \
  -smp "${SMP}" \
  "${CPU_ARGS[@]}" \
  -rtc base=localtime \
  -drive if=pflash,format=raw,readonly=on,file="${OVMF_CODE_PATH}" \
  -drive if=pflash,format=raw,file="${OVMF_VARS_PATH}" \
  -drive file="${DISK_PATH}",if=ide,format=qcow2,media=disk \
  -device ich9-intel-hda -device hda-duplex \
  -usb -device usb-tablet \
  -vga std \
  "${NET_OPTS[@]}" \
  -display default \
  -monitor telnet:127.0.0.1:"${MONITOR_PORT}",server,nowait \
  "$@"
