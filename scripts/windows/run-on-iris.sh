#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"

HOST="${IRIS_HOST:-iris.tailnet.ts.net}"
USER_NAME="${IRIS_USER:-aglit}"
PASSWORD="${IRIS_PASSWORD:-}"
SSH_RETRY_COUNT="${IRIS_SSH_RETRY_COUNT:-5}"
SSH_RETRY_DELAY_SECONDS="${IRIS_SSH_RETRY_DELAY_SECONDS:-2}"
ENCODED_COMMAND_MAX_CHARS="${IRIS_ENCODED_COMMAND_MAX_CHARS:-8000}"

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

SSH_ARGS=(-o ConnectTimeout=5 -o NumberOfPasswordPrompts=1 -o StrictHostKeyChecking=no)
if ssh -G "${HOST}" 2>/dev/null | grep -qi '^warnweakcrypto '; then
  SSH_ARGS+=(-o WarnWeakCrypto=no)
fi

if [[ -n "${PASSWORD}" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "Missing required command: sshpass" >&2
    exit 1
  fi
  SSH_CMD=(sshpass -p "${PASSWORD}" ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no -o KbdInteractiveAuthentication=no "${SSH_ARGS[@]}" "${USER_NAME}@${HOST}")
  SCP_CMD=(sshpass -p "${PASSWORD}" scp -o PreferredAuthentications=password -o PubkeyAuthentication=no -o KbdInteractiveAuthentication=no "${SSH_ARGS[@]}")
else
  SSH_CMD=(ssh -o BatchMode=yes "${SSH_ARGS[@]}" "${USER_NAME}@${HOST}")
  SCP_CMD=(scp -o BatchMode=yes "${SSH_ARGS[@]}")
fi

if ((${#ENCODED_COMMAND} < ENCODED_COMMAND_MAX_CHARS && $# == 0)); then
  run_with_retries "${SSH_CMD[@]}" "powershell -NoProfile -EncodedCommand ${ENCODED_COMMAND}" "$@"
else
  REMOTE_SCRIPT_WIN="C:\\Users\\${USER_NAME}\\codex-run-$$-$(basename "${SCRIPT_PATH}")"
  REMOTE_SCRIPT_SCP="C:/Users/${USER_NAME}/codex-run-$$-$(basename "${SCRIPT_PATH}")"
  run_with_retries "${SCP_CMD[@]}" "${SCRIPT_PATH}" "${USER_NAME}@${HOST}:${REMOTE_SCRIPT_SCP}"

  cleanup() {
    run_with_retries "${SSH_CMD[@]}" \
      "powershell -NoProfile -Command \"Remove-Item -LiteralPath '${REMOTE_SCRIPT_WIN}' -Force -ErrorAction SilentlyContinue\"" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT

  run_with_retries "${SSH_CMD[@]}" \
    "powershell -NoProfile -ExecutionPolicy Bypass -File \"${REMOTE_SCRIPT_WIN}\"" "$@"
fi
