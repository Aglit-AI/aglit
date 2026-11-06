#!/usr/bin/env bash

# Boot the prepared Linux VM locally using QEMU.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-${SCRIPT_DIR}/artifacts}"
mkdir -p "${ARTIFACT_DIR}"
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"
DISK_PATH="${DISK_PATH:-${ARTIFACT_DIR}/aglit-linux.qcow2}"
SEED_ISO="${SEED_ISO:-${ARTIFACT_DIR}/seed.iso}"
RAW_SSH_PORT="${SSH_PORT-auto}"
RAW_VNC_PORT="${VNC_PORT-auto}"
MEMORY_MB="${MEMORY_MB:-12288}"
SMP="${SMP:-4}"
QEMU_HIGHMEM="${QEMU_HIGHMEM:-on}"
QEMU_GIC_VERSION="${QEMU_GIC_VERSION:-3}"
QEMU_ENABLE_GPU="${QEMU_ENABLE_GPU:-1}"
DEFAULT_QEMU_BIN="qemu-system-x86_64"
if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
  DEFAULT_QEMU_BIN="qemu-system-aarch64"
fi
QEMU_BIN="${QEMU_BIN:-${DEFAULT_QEMU_BIN}}"
LOCAL_DISPLAY="${LOCAL_DISPLAY:-0}"
QEMU_NET_MODE="${QEMU_NET_MODE:-user}"
QEMU_VMNET_INTERFACE="${QEMU_VMNET_INTERFACE:-}"

ensure_binary() {
  local binary="$1"
  local package="${2:-$1}"
  if command -v "${binary}" >/dev/null 2>&1; then
    return
  fi
  if command -v brew >/dev/null 2>&1; then
    echo "Installing ${package} via Homebrew so we can use '${binary}'..."
    brew install "${package}"
  elif command -v apt-get >/dev/null 2>&1; then
    local apt_package="${3:-${package}}"
    echo "Installing ${apt_package} via apt so we can use '${binary}'..."
    sudo -n apt-get update
    sudo -n apt-get install -y "${apt_package}"
  elif command -v dnf >/dev/null 2>&1; then
    local dnf_package="${4:-${package}}"
    echo "Installing ${dnf_package} via dnf so we can use '${binary}'..."
    sudo -n dnf install -y "${dnf_package}"
  else
    echo "Missing required tool '${binary}' and no supported package manager is available to install ${package} automatically." >&2
    exit 1
  fi
  command -v "${binary}" >/dev/null 2>&1 || {
    echo "Installed ${package}, but '${binary}' is still not available in PATH." >&2
    exit 1
  }
}

ensure_binary "${QEMU_BIN}" qemu qemu-system-x86 qemu-system

find_aarch64_efi() {
  local candidates=(
    "${QEMU_EFI_PATH:-}"
    "/opt/homebrew/share/qemu/edk2-aarch64-code.fd"
    "/usr/local/share/qemu/edk2-aarch64-code.fd"
  )
  local brew_prefix=""
  if command -v brew >/dev/null 2>&1; then
    brew_prefix="$(brew --prefix qemu 2>/dev/null || true)"
    candidates+=("${brew_prefix}/share/qemu/edk2-aarch64-code.fd")
  fi
  for candidate in "${candidates[@]}"; do
    if [[ -n "${candidate}" && -f "${candidate}" ]]; then
      printf '%s\n' "${candidate}"
      return
    fi
  done
}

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

MACHINE_ARGS=()
CPU_ARGS=()
BIOS_ARGS=()
if [[ "${QEMU_BIN}" == *"qemu-system-aarch64"* ]]; then
  if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
    MACHINE_ARGS=( -machine "virt,accel=hvf,highmem=${QEMU_HIGHMEM},gic-version=${QEMU_GIC_VERSION}" )
    CPU_ARGS=( -cpu host )
  else
    MACHINE_ARGS=( -machine virt )
    CPU_ARGS=( -cpu max )
  fi
  EFI_PATH="$(find_aarch64_efi || true)"
  if [[ -z "${EFI_PATH}" ]]; then
    echo "Could not find edk2-aarch64-code.fd. Set QEMU_EFI_PATH or install QEMU via Homebrew." >&2
    exit 1
  fi
  BIOS_ARGS=( -bios "${EFI_PATH}" )
elif [[ "${QEMU_BIN}" == *"qemu-system-x86_64"* ]]; then
  if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "x86_64" ]]; then
    MACHINE_ARGS=( -machine q35,accel=hvf )
  elif [[ "$(uname -s)" == "Darwin" ]]; then
    MACHINE_ARGS=( -machine q35,accel=tcg,thread=multi )
  else
    MACHINE_ARGS=( -machine q35,accel=kvm )
  fi
else
  MACHINE_ARGS=( -machine q35 )
fi

echo "Starting VM using ${QEMU_BIN}..."
case "${QEMU_NET_MODE}" in
  user)
    NIC_ARGS=(-nic user)
    if [[ -n "${SSH_PORT}" ]]; then
      NIC_ARGS=(-nic user,hostfwd=tcp:127.0.0.1:"${SSH_PORT}"-:22)
    fi
    ;;
  vmnet-shared|vmnet-host)
    NIC_ARGS=(-netdev "${QEMU_NET_MODE}",id=net0 -device virtio-net-device,netdev=net0)
    ;;
  vmnet-bridged)
    if [[ -z "${QEMU_VMNET_INTERFACE}" ]]; then
      echo "QEMU_NET_MODE=vmnet-bridged requires QEMU_VMNET_INTERFACE." >&2
      exit 1
    fi
    NIC_ARGS=(
      -netdev "vmnet-bridged,id=net0,ifname=${QEMU_VMNET_INTERFACE}"
      -device virtio-net-device,netdev=net0
    )
    ;;
  *)
    echo "Unsupported QEMU_NET_MODE '${QEMU_NET_MODE}'. Use user, vmnet-shared, vmnet-host, or vmnet-bridged." >&2
    exit 1
    ;;
esac

DISPLAY_ARGS=(-display none)
VNC_ARGS=()
if [[ -n "${VNC_PORT}" ]]; then
  VNC_ARGS=(-vnc :"$((VNC_PORT - 5900))")
fi
if [[ "${LOCAL_DISPLAY}" == "1" ]]; then
  DISPLAY_ARGS=(-display default)
fi

CMD=( "${QEMU_BIN}" )
CMD+=( "${MACHINE_ARGS[@]}" )
CMD+=( "${CPU_ARGS[@]}" )
CMD+=( "${BIOS_ARGS[@]}" )
CMD+=( -m "${MEMORY_MB}" )
CMD+=( -smp "${SMP}" )
CMD+=( -drive if=virtio,file="${DISK_PATH}",format=qcow2 )
CMD+=( -drive if=virtio,file="${SEED_ISO}",format=raw )
CMD+=( "${NIC_ARGS[@]}" )
if [[ "${QEMU_ENABLE_GPU}" != "0" ]]; then
  CMD+=( -device virtio-gpu )
fi
CMD+=( "${DISPLAY_ARGS[@]}" )
if [[ ${#VNC_ARGS[@]} -gt 0 ]]; then
  CMD+=( "${VNC_ARGS[@]}" )
fi
CMD+=( -monitor none )
CMD+=( "$@" )

exec "${CMD[@]}"
