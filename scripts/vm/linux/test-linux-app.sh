#!/usr/bin/env bash

# High-level helper that boots the Linux VM, pushes the AppImage, and runs the smoke test.
set -euo pipefail

APP_PATH="${AGLIT_LINUX_APP_PATH:-}"
if [[ -z "${APP_PATH}" || ! -f "${APP_PATH}" ]]; then
  echo "Set AGLIT_LINUX_APP_PATH to the packaged Linux AppImage (or .deb) before running this script." >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../../.." && pwd)"
ARTIFACT_DIR="${ROOT_DIR}/scripts/vm/linux/artifacts"
VM_INFO_FILE="${ARTIFACT_DIR}/vm-info.env"
VM_LOG_FILE="${ARTIFACT_DIR}/vm-run.log"
mkdir -p "${ARTIFACT_DIR}"

if [[ ! -f "${ARTIFACT_DIR}/aglit-linux.qcow2" || ! -f "${ARTIFACT_DIR}/seed.iso" ]]; then
  echo "Base VM artifacts missing; generating them now..."
  "${ROOT_DIR}/scripts/vm/linux/create-image.sh"
fi

cleanup() {
  if [[ -n "${VM_PID:-}" ]]; then
    kill "${VM_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

rm -f "${VM_INFO_FILE}"
echo "Launching VM (logs: ${VM_LOG_FILE})..."
SSH_PORT=auto VNC_PORT=auto "${ROOT_DIR}/scripts/vm/linux/run-vm.sh" >"${VM_LOG_FILE}" 2>&1 &
VM_PID=$!

echo "Waiting for vm-info file..."
for _ in {1..30}; do
  if [[ -f "${VM_INFO_FILE}" ]]; then
    break
  fi
  sleep 2
done

if [[ ! -f "${VM_INFO_FILE}" ]]; then
  echo "VM info file was not created. Check ${VM_LOG_FILE} for details." >&2
  exit 1
fi

# shellcheck disable=SC1090
source "${VM_INFO_FILE}"
if [[ -z "${SSH_PORT}" ]]; then
  echo "VM did not expose an SSH port; cannot continue." >&2
  exit 1
fi

echo "VM running (SSH forwarded to localhost:${SSH_PORT}). Running smoke test..."
AGLIT_LINUX_APP_PATH="${APP_PATH}" SSH_PORT="${SSH_PORT}" "${ROOT_DIR}/scripts/vm/linux/run-e2e-smoke.sh"

echo "Smoke test complete. Stopping VM..."
