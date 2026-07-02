#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/bootstrap-remote-windows-guest.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

One-time bootstrap for a managed Windows Hyper-V guest. This enables Hyper-V
Guest Service Interface, sizes the VHD, and applies guest power/disk policy.
Runtime deploys should use deploy-remote-windows-app.sh.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --guest-user <user>             Guest user for PowerShell Direct
                                  Default: aglit
  --guest-password <password>     Guest password for PowerShell Direct
                                  Default: AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD or REDACTED_GUEST_PASSWORD
  --disk-size-gb <gb>             Target VHD size in GB
                                  Default: 200
  --help                          Show this help
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
REMOTE_BOOTSTRAP_SCRIPT="$ROOT_DIR/scripts/deploy/bootstrap-managed-windows-guest.ps1"
HOST_ID=""
TARGET_DEVICE_ID=""
GUEST_USER="${AGLIT_MANAGED_WINDOWS_GUEST_USER:-aglit}"
GUEST_PASSWORD="${AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-REDACTED_GUEST_PASSWORD}"
TARGET_DISK_SIZE_GB="${AGLIT_MANAGED_WINDOWS_DISK_SIZE_GB:-200}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host-id)
      HOST_ID="${2:-}"
      shift 2
      ;;
    --device-id)
      TARGET_DEVICE_ID="${2:-}"
      shift 2
      ;;
    --guest-user)
      GUEST_USER="${2:-}"
      shift 2
      ;;
    --guest-password)
      GUEST_PASSWORD="${2:-}"
      shift 2
      ;;
    --disk-size-gb)
      TARGET_DISK_SIZE_GB="${2:-}"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$HOST_ID" && -z "$TARGET_DEVICE_ID" ]]; then
  echo "Either --host-id or --device-id is required" >&2
  usage >&2
  exit 1
fi
if [[ -n "$HOST_ID" && -n "$TARGET_DEVICE_ID" ]]; then
  echo "Use either --host-id or --device-id, not both" >&2
  usage >&2
  exit 1
fi
if ! [[ "$TARGET_DISK_SIZE_GB" =~ ^[0-9]+$ ]] || (( TARGET_DISK_SIZE_GB < 1 )); then
  echo "--disk-size-gb must be a positive integer" >&2
  exit 1
fi

resolve_args=(resolve-windows --registry "$MANAGED_DEVICE_REGISTRY_PATH")
if [[ -n "$HOST_ID" ]]; then
  resolve_args+=(--host-id "$HOST_ID")
fi
if [[ -n "$TARGET_DEVICE_ID" ]]; then
  resolve_args+=(--device-id "$TARGET_DEVICE_ID")
fi
resolved_host_json="$(
  node --experimental-strip-types "$ROOT_DIR/scripts/deploy/managed-device-registry.mts" "${resolve_args[@]}"
)"

SSH_HOST="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.sshHost);'
)"
VM_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.vmName);'
)"
HOST_USER="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.hostUser || "aglit");'
)"

if [[ -z "$SSH_HOST" || -z "$VM_NAME" ]]; then
  echo "Managed Windows registry resolution did not return sshHost and vmName." >&2
  exit 1
fi

powershell_single_quote() {
  local value="$1"
  printf "'%s'" "${value//\'/\'\'}"
}

to_scp_remote_path() {
  local windows_path="$1"
  if [[ "$windows_path" =~ ^([A-Za-z]):\\(.*)$ ]]; then
    local drive="${BASH_REMATCH[1]}"
    local rest="${BASH_REMATCH[2]}"
    rest="${rest//\\//}"
    printf '/%s:/%s' "$drive" "$rest"
  else
    printf '%s' "$windows_path"
  fi
}

SSH_CMD=(ssh -o StrictHostKeyChecking=no -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=6)
SCP_CMD=(scp -o StrictHostKeyChecking=no -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=6)
WINDOWS_HOST_PASSWORD="${AGLIT_MANAGED_WINDOWS_HOST_PASSWORD:-${AGLIT_MANAGED_WINDOWS_PASSWORD:-${IRIS_PASSWORD:-}}}"
if [[ -n "$WINDOWS_HOST_PASSWORD" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required when AGLIT_MANAGED_WINDOWS_HOST_PASSWORD, AGLIT_MANAGED_WINDOWS_PASSWORD, or IRIS_PASSWORD is set" >&2
    exit 1
  fi
  SSH_CMD=(sshpass -p "$WINDOWS_HOST_PASSWORD" "${SSH_CMD[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
  SCP_CMD=(sshpass -p "$WINDOWS_HOST_PASSWORD" "${SCP_CMD[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
fi

run_ssh() {
  "${SSH_CMD[@]}" "$SSH_HOST" "$@"
}

REMOTE_HOME_WINDOWS="$(run_ssh 'powershell -NoProfile -Command "[Console]::Out.Write($env:USERPROFILE)"' | tr -d '\r')"
if [[ -z "$REMOTE_HOME_WINDOWS" ]]; then
  REMOTE_HOME_WINDOWS="C:\\Users\\${HOST_USER}"
fi
REMOTE_BOOTSTRAP_PATH="${REMOTE_HOME_WINDOWS}\\bootstrap-managed-windows-guest.ps1"
REMOTE_BOOTSTRAP_SCP_PATH="$(to_scp_remote_path "$REMOTE_BOOTSTRAP_PATH")"

echo "Bootstrap host: $SSH_HOST"
echo "VM: $VM_NAME"
echo "Uploading Windows guest bootstrap script to ${SSH_HOST}:${REMOTE_BOOTSTRAP_PATH}"
"${SCP_CMD[@]}" "$REMOTE_BOOTSTRAP_SCRIPT" "${SSH_HOST}:${REMOTE_BOOTSTRAP_SCP_PATH}"

echo "Running Windows guest bootstrap..."
run_ssh "powershell -NoProfile -ExecutionPolicy Bypass -Command \"& $(powershell_single_quote "$REMOTE_BOOTSTRAP_PATH") -VmName $(powershell_single_quote "$VM_NAME") -GuestUser $(powershell_single_quote "$GUEST_USER") -GuestPassword $(powershell_single_quote "$GUEST_PASSWORD") -TargetDiskSizeGb $TARGET_DISK_SIZE_GB\""

echo "Managed Windows guest bootstrap complete."
