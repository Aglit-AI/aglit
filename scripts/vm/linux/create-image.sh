#!/usr/bin/env bash

# Prepare the base QCOW2 disk and cloud-init seed ISO for the Linux smoke-test VM.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-${SCRIPT_DIR}/artifacts}"
mkdir -p "${ARTIFACT_DIR}"
export PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"

UBUNTU_SERIES="${UBUNTU_SERIES:-jammy}"
DEFAULT_UBUNTU_ARCH="amd64"
if [[ "$(uname -s)" == "Darwin" && "$(uname -m)" == "arm64" ]]; then
  DEFAULT_UBUNTU_ARCH="arm64"
fi
UBUNTU_ARCH="${UBUNTU_ARCH:-${DEFAULT_UBUNTU_ARCH}}"
BASE_IMAGE_NAME="${UBUNTU_SERIES}-server-cloudimg-${UBUNTU_ARCH}.img"
BASE_IMAGE_URL="https://cloud-images.ubuntu.com/${UBUNTU_SERIES}/current/${BASE_IMAGE_NAME}"
BASE_IMAGE_PATH="${ARTIFACT_DIR}/${BASE_IMAGE_NAME}"
DISK_PATH="${ARTIFACT_DIR}/aglit-linux.qcow2"
DISK_SIZE="${DISK_SIZE:-200G}"
SEED_ISO="${ARTIFACT_DIR}/seed.iso"
USER_DATA_TEMPLATE="${SCRIPT_DIR}/cloud-init/user-data.tmpl"
USER_DATA_RENDERED="${ARTIFACT_DIR}/user-data"
META_DATA="${SCRIPT_DIR}/cloud-init/meta-data"

DEFAULT_KEY="${HOME}/.ssh/id_ed25519.pub"
if [[ ! -f "${DEFAULT_KEY}" ]]; then
  DEFAULT_KEY="${HOME}/.ssh/id_rsa.pub"
fi
SSH_KEY_FILE="${SSH_PUBLIC_KEY_FILE:-${DEFAULT_KEY}}"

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

command -v curl >/dev/null 2>&1 || ensure_binary curl curl
ensure_binary qemu-img qemu qemu-utils qemu-img

if [[ ! -f "${SSH_KEY_FILE}" ]]; then
  echo "Could not find an SSH public key at ${SSH_KEY_FILE}. Set SSH_PUBLIC_KEY_FILE to override." >&2
  exit 1
fi

if [[ ! -f "${USER_DATA_TEMPLATE}" ]]; then
  echo "Missing template ${USER_DATA_TEMPLATE}" >&2
  exit 1
fi

SSH_KEY_CONTENTS="$(cat "${SSH_KEY_FILE}")"
ESCAPED_KEY="$(printf '%s\n' "${SSH_KEY_CONTENTS}" | sed 's/[\/&]/\\&/g')"
sed "s/__SSH_AUTH_KEY__/${ESCAPED_KEY}/" "${USER_DATA_TEMPLATE}" > "${USER_DATA_RENDERED}"
echo "Rendered cloud-init user-data with SSH key to ${USER_DATA_RENDERED}"

if [[ ! -f "${BASE_IMAGE_PATH}" ]]; then
  echo "Downloading Ubuntu cloud image (${BASE_IMAGE_URL})..."
  curl -L "${BASE_IMAGE_URL}" -o "${BASE_IMAGE_PATH}"
else
  echo "Using cached Ubuntu image at ${BASE_IMAGE_PATH}"
fi

if [[ -f "${DISK_PATH}" ]]; then
  echo "Disk ${DISK_PATH} already exists. Delete it if you want a clean slate."
else
  echo "Creating writable QCOW2 disk at ${DISK_PATH} (${DISK_SIZE})"
  qemu-img create -f qcow2 -F qcow2 -b "${BASE_IMAGE_PATH}" "${DISK_PATH}" "${DISK_SIZE}"
fi

echo "Generating cloud-init seed ISO..."
rm -f "${SEED_ISO}"
if command -v cloud-localds >/dev/null 2>&1; then
  cloud-localds "${SEED_ISO}" "${USER_DATA_RENDERED}" "${META_DATA}"
else
  if [[ "$(uname -s)" == "Darwin" ]] && command -v hdiutil >/dev/null 2>&1; then
    WORK_DIR="${ARTIFACT_DIR}/cloud-init-seed"
    rm -rf "${WORK_DIR}"
    mkdir -p "${WORK_DIR}"
    cp "${USER_DATA_RENDERED}" "${WORK_DIR}/user-data"
    cp "${META_DATA}" "${WORK_DIR}/meta-data"
    hdiutil makehybrid -iso -joliet -default-volume-name cidata -o "${SEED_ISO}" "${WORK_DIR}" >/dev/null
  else
    echo "cloud-localds not found. Install cloud-image-utils via your package manager or run this script on macOS where hdiutil is available." >&2
    exit 1
  fi
fi

cat <<EOF
Base image prepared:
  Disk: ${DISK_PATH}
  Seed ISO: ${SEED_ISO}

Next step: run scripts/vm/linux/run-vm.sh to boot the VM.
EOF
