#!/usr/bin/env bash

# Push the Linux build into the VM and run a managed desktop smoke check.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SSH_PORT="${SSH_PORT:-}"
SSH_HOST="${SSH_HOST:-127.0.0.1}"
SSH_USER="${SSH_USER:-aglit}"
SSH_TARGET="${SSH_USER}@${SSH_HOST}"
APP_PATH="${AGLIT_LINUX_APP_PATH:-}"
REMOTE_APP_PATH="${REMOTE_APP_PATH:-/home/${SSH_USER}/Apps/Aglit.AppImage}"
SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR)

if [[ -z "${APP_PATH}" ]]; then
  echo "Set AGLIT_LINUX_APP_PATH to the packaged Linux AppImage you want to test." >&2
  exit 1
fi

if [[ ! -f "${APP_PATH}" ]]; then
  echo "File ${APP_PATH} not found." >&2
  exit 1
fi

if [[ -z "${SSH_PORT}" ]]; then
  INFO_FILE="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)/artifacts/vm-info.env"
  if [[ -f "${INFO_FILE}" ]]; then
    # shellcheck disable=SC1090
    source "${INFO_FILE}"
  fi
fi

if [[ -z "${SSH_PORT}" ]]; then
  echo "SSH_PORT is empty but this script needs SSH forwarding. Launch the VM with SSH_PORT set (default 2222) before running the smoke test." >&2
  exit 1
fi

echo "Waiting for SSH on ${SSH_HOST}:${SSH_PORT}..."
ATTEMPT=0
MAX_ATTEMPTS=120
until ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "echo 'vm-ready'" >/dev/null 2>&1; do
  ATTEMPT=$((ATTEMPT + 1))
  if [[ "${ATTEMPT}" -ge "${MAX_ATTEMPTS}" ]]; then
    echo "SSH port ${SSH_PORT} did not become available after $((MAX_ATTEMPTS * 2)) seconds. Check ${INFO_FILE:-the VM logs} or ensure host port forwarding is permitted." >&2
    exit 1
  fi
  sleep 2
done

"${SCRIPT_DIR}/install-managed-app.sh"

echo "Smoke test passed."
