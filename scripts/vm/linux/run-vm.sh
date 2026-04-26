#!/usr/bin/env bash

# Boot the prepared Linux VM locally using QEMU.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-${SCRIPT_DIR}/artifacts}"
mkdir -p "${ARTIFACT_DIR}"
DISK_PATH="${DISK_PATH:-${ARTIFACT_DIR}/aglit-linux.qcow2}"
SEED_ISO="${SEED_ISO:-${ARTIFACT_DIR}/seed.iso}"
RAW_SSH_PORT="${SSH_PORT:-auto}"
RAW_VNC_PORT="${VNC_PORT:-auto}"
MEMORY_MB="${MEMORY_MB:-4096}"
SMP="${SMP:-4}"
QEMU_BIN="${QEMU_BIN:-qemu-system-x86_64}"

ensure_binary() {
  local binary="$1"
  local package="${2:-$1}"
  if command -v "${binary}" >/dev/null 2>&1; then
    return
  fi
  if command -v brew >/dev/null 2>&1; then
    echo "Installing ${package} via Homebrew so we can use '${binary}'..."
    brew install "${package}"
  else
    echo "Missing required tool '${binary}' and Homebrew is not available to install ${package} automatically." >&2
    exit 1
  fi
}

ensure_binary "${QEMU_BIN}" qemu

find_free_port() {
  python3 - "$1" <<'PY'
import socket, sys
start=sys.argv[1]
try:
    start=int(start)
except ValueError:
    start=0
def try_port(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(('127.0.0.1', port))
        except OSError:
            return False
        return True
if start <= 0:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        print(s.getsockname()[1])
    sys.exit()
port=start
for _ in range(200):
    if try_port(port):
        print(port)
        sys.exit()
    port+=1
print(0)
PY
}

resolve_port() {
  local label="$1"
  local raw="$2"
  local preferred="$3"
  if [[ -z "${raw}" ]]; then
    echo ""
    return
  fi
  if [[ "${raw}" != "auto" ]]; then
    local chosen
    chosen="$(find_free_port "${raw}")"
    if [[ -z "${chosen}" || "${chosen}" == "0" || "${chosen}" != "${raw}" ]]; then
      echo "Requested ${label} port ${raw} is unavailable." >&2
      exit 1
    fi
    echo "${chosen}"
    return
  fi
  local chosen=""
  if [[ -n "${preferred}" ]]; then
    chosen="$(find_free_port "${preferred}")"
  fi
  if [[ -z "${chosen}" || "${chosen}" == "0" ]]; then
    chosen="$(find_free_port 0)"
  fi
  if [[ -z "${chosen}" || "${chosen}" == "0" ]]; then
    echo "Could not automatically find a free ${label} port." >&2
    exit 1
  fi
  if [[ -n "${preferred}" && "${chosen}" != "${preferred}" ]]; then
    echo "Preferred ${label} port ${preferred} was unavailable; selected ${chosen} instead." >&2
  fi
  echo "${chosen}"
}

SSH_PORT="$(resolve_port "SSH" "${RAW_SSH_PORT}" 2222)"
VNC_PORT="$(resolve_port "VNC" "${RAW_VNC_PORT}" 5905)"
if [[ "${RAW_SSH_PORT}" == "auto" && -n "${SSH_PORT}" ]]; then
  echo "Selected SSH port ${SSH_PORT}"
fi
if [[ "${RAW_VNC_PORT}" == "auto" && -n "${VNC_PORT}" ]]; then
  echo "Selected VNC port ${VNC_PORT}"
fi

VM_INFO_FILE="${ARTIFACT_DIR}/vm-info.env"
{
  echo "SSH_PORT=${SSH_PORT}"
  echo "VNC_PORT=${VNC_PORT}"
} > "${VM_INFO_FILE}"

if [[ ! -f "${DISK_PATH}" ]]; then
  echo "Disk image ${DISK_PATH} not found. Run scripts/vm/linux/create-image.sh first." >&2
  exit 1
fi

if [[ ! -f "${SEED_ISO}" ]]; then
  echo "Seed ISO ${SEED_ISO} not found. Run scripts/vm/linux/create-image.sh first." >&2
  exit 1
fi

command -v "${QEMU_BIN}" >/dev/null 2>&1 || {
  echo "QEMU binary ${QEMU_BIN} not found in PATH." >&2
  exit 1
}

ACCEL_FLAGS=()
if [[ "${QEMU_BIN}" == "qemu-system-x86_64" ]]; then
  if [[ "$(uname -s)" == "Darwin" ]]; then
    if [[ "$(uname -m)" == "x86_64" ]]; then
      ACCEL_FLAGS=( -accel hvf )
    else
      ACCEL_FLAGS=( -accel tcg,thread=multi )
    fi
  else
    ACCEL_FLAGS=( -accel kvm )
  fi
fi

echo "Starting VM using ${QEMU_BIN}..."
NIC_ARGS=(-nic user)
if [[ -n "${SSH_PORT}" ]]; then
  NIC_ARGS=(-nic user,hostfwd=tcp:127.0.0.1:"${SSH_PORT}"-:22)
fi

DISPLAY_ARGS=(-display default)
VNC_ARGS=()
if [[ -n "${VNC_PORT}" ]]; then
  VNC_ARGS=(-vnc :"$((VNC_PORT - 5900))")
else
  DISPLAY_ARGS=(-display none)
fi

CMD=( "${QEMU_BIN}" )
CMD+=( -machine q35 "${ACCEL_FLAGS[@]}" )
CMD+=( -m "${MEMORY_MB}" )
CMD+=( -smp "${SMP}" )
CMD+=( -drive if=virtio,file="${DISK_PATH}",format=qcow2 )
CMD+=( -drive if=virtio,file="${SEED_ISO}",format=raw )
CMD+=( "${NIC_ARGS[@]}" )
CMD+=( -device virtio-gpu )
CMD+=( "${DISPLAY_ARGS[@]}" )
if [[ ${#VNC_ARGS[@]} -gt 0 ]]; then
  CMD+=( "${VNC_ARGS[@]}" )
fi
CMD+=( -monitor none )
CMD+=( "$@" )

exec "${CMD[@]}"
