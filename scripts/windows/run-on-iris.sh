#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"

HOST="${IRIS_HOST:-iris.tailnet.ts.net}"
USER_NAME="${IRIS_USER:-aglit}"
PASSWORD="${IRIS_PASSWORD:-REDACTED_GUEST_PASSWORD}"
SSH_RETRY_COUNT="${IRIS_SSH_RETRY_COUNT:-5}"
SSH_RETRY_DELAY_SECONDS="${IRIS_SSH_RETRY_DELAY_SECONDS:-2}"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <powershell-script> [args...]" >&2
  exit 1
fi

SCRIPT_PATH="$1"
shift

case "${SCRIPT_PATH}" in
  /*) ;;
  *) SCRIPT_PATH="${ROOT_DIR}/${SCRIPT_PATH}" ;;
esac

if [[ ! -f "${SCRIPT_PATH}" ]]; then
  echo "Script not found: ${SCRIPT_PATH}" >&2
  exit 1
fi

if ! command -v sshpass >/dev/null 2>&1; then
  echo "Missing required command: sshpass" >&2
  exit 1
fi

run_with_retries() {
  local attempt=1
  local status=0
  while true; do
    if "$@"; then
      return 0
    fi
    status=$?
    if (( attempt >= SSH_RETRY_COUNT )); then
      return "$status"
    fi
    sleep "$SSH_RETRY_DELAY_SECONDS"
    attempt=$((attempt + 1))
  done
}

if ! command -v iconv >/dev/null 2>&1; then
  echo "Missing required command: iconv" >&2
  exit 1
fi

ENCODED_COMMAND="$(
  iconv -f utf-8 -t utf-16le "${SCRIPT_PATH}" | base64 | tr -d '\n'
)"

if ((${#ENCODED_COMMAND} < 8000)); then
  run_with_retries sshpass -p "${PASSWORD}" \
    ssh \
    -o ConnectTimeout=5 \
    -o StrictHostKeyChecking=no \
    -o PreferredAuthentications=password,keyboard-interactive \
    -o PubkeyAuthentication=no \
    -o KbdInteractiveAuthentication=yes \
    "${USER_NAME}@${HOST}" \
    "powershell -NoProfile -EncodedCommand ${ENCODED_COMMAND}" "$@"
else
  REMOTE_SCRIPT_WIN="C:\\Users\\${USER_NAME}\\codex-run-$$-$(basename "${SCRIPT_PATH}")"
  cat "${SCRIPT_PATH}" | run_with_retries sshpass -p "${PASSWORD}" \
    ssh \
    -o ConnectTimeout=5 \
    -o StrictHostKeyChecking=no \
    -o PreferredAuthentications=password,keyboard-interactive \
    -o PubkeyAuthentication=no \
    -o KbdInteractiveAuthentication=yes \
    "${USER_NAME}@${HOST}" \
    "powershell -NoProfile -Command \"[System.IO.File]::WriteAllText('${REMOTE_SCRIPT_WIN}', [Console]::In.ReadToEnd())\""

  cleanup() {
    run_with_retries sshpass -p "${PASSWORD}" \
      ssh \
      -o ConnectTimeout=5 \
      -o StrictHostKeyChecking=no \
      -o PreferredAuthentications=password,keyboard-interactive \
      -o PubkeyAuthentication=no \
      -o KbdInteractiveAuthentication=yes \
      "${USER_NAME}@${HOST}" \
      "powershell -NoProfile -Command \"Remove-Item -LiteralPath '${REMOTE_SCRIPT_WIN}' -Force -ErrorAction SilentlyContinue\"" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT

  run_with_retries sshpass -p "${PASSWORD}" \
    ssh \
    -o ConnectTimeout=5 \
    -o StrictHostKeyChecking=no \
    -o PreferredAuthentications=password,keyboard-interactive \
    -o PubkeyAuthentication=no \
    -o KbdInteractiveAuthentication=yes \
    "${USER_NAME}@${HOST}" \
    "powershell -NoProfile -ExecutionPolicy Bypass -File \"${REMOTE_SCRIPT_WIN}\"" "$@"
fi
