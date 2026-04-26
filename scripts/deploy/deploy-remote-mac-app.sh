#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/deploy-remote-mac-app.sh --host <ssh-host> [options]

Safely deploy a packaged macOS Aglit AI app to a shared remote machine.
The script stages a fresh bundle, signs it on the remote host, smoke-launches
the staged copy, then atomically swaps it into place. If any step fails, it
restores the previous bundle.

Options:
  --host <ssh-host>             Required SSH destination, for example aglit@host
  --source-app <path>           Local packaged app bundle
                                Default: release/mac-arm64/Aglit AI.app
  --target-app <path>           Remote canonical app path
                                Default: /Users/aglit/Applications/Aglit AI.app
  --deploy-root <path>          Remote root for staged bundles and backups
                                Default: /Users/aglit/Applications/.aglit-deploys
  --smoke-wait-seconds <n>      Seconds to wait for staged/canonical launch
                                Default: 12
  --device-id <stable-device-id>
                                Optional stable device ID for post-deploy vanity verification
  --workspace-auth-url <url>    Optional, repeatable vanity workspace auth URL to verify
                                Requires --device-id
  --remote-port <port>          Remote access server port for verification
                                Default: 49118
  --no-sign                     Skip remote ad-hoc signing
  --help                        Show this help

Example:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host allen@aglit.ai
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOST=""
SOURCE_APP="$ROOT_DIR/release/mac-arm64/Aglit AI.app"
TARGET_APP="/Users/aglit/Applications/Aglit AI.app"
DEPLOY_ROOT="/Users/aglit/Applications/.aglit-deploys"
SMOKE_WAIT_SECONDS=12
SIGN_STAGED_APP=1
DEVICE_ID=""
REMOTE_PORT="49118"
WORKSPACE_AUTH_URLS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="${2:-}"
      shift 2
      ;;
    --source-app)
      SOURCE_APP="${2:-}"
      shift 2
      ;;
    --target-app)
      TARGET_APP="${2:-}"
      shift 2
      ;;
    --deploy-root)
      DEPLOY_ROOT="${2:-}"
      shift 2
      ;;
    --smoke-wait-seconds)
      SMOKE_WAIT_SECONDS="${2:-}"
      shift 2
      ;;
    --device-id)
      DEVICE_ID="${2:-}"
      shift 2
      ;;
    --workspace-auth-url)
      WORKSPACE_AUTH_URLS+=("${2:-}")
      shift 2
      ;;
    --remote-port)
      REMOTE_PORT="${2:-}"
      shift 2
      ;;
    --no-sign)
      SIGN_STAGED_APP=0
      shift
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

if [[ -z "$HOST" ]]; then
  echo "--host is required" >&2
  usage >&2
  exit 1
fi

if [[ ! -d "$SOURCE_APP" ]]; then
  echo "Source app not found: $SOURCE_APP" >&2
  exit 1
fi

if ! [[ "$SMOKE_WAIT_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "--smoke-wait-seconds must be an integer" >&2
  exit 1
fi

if ! [[ "$REMOTE_PORT" =~ ^[0-9]+$ ]]; then
  echo "--remote-port must be an integer" >&2
  exit 1
fi

if [[ ${#WORKSPACE_AUTH_URLS[@]} -gt 0 && -z "$DEVICE_ID" ]]; then
  echo "--device-id is required when --workspace-auth-url is provided" >&2
  exit 1
fi

timestamp="$(date +%Y%m%d-%H%M%S)"
deploy_id="deploy-$timestamp"
remote_stage_tmp="$DEPLOY_ROOT/$deploy_id.tmp"
remote_stage_app="$DEPLOY_ROOT/$deploy_id/Aglit AI.app"
remote_backup_app="$DEPLOY_ROOT/backups/Aglit AI-$timestamp.app"
remote_lock_dir="$DEPLOY_ROOT/.deploy-lock"
target_parent="$(dirname "$TARGET_APP")"

echo "Deploy host: $HOST"
echo "Source app: $SOURCE_APP"
echo "Target app: $TARGET_APP"
echo "Deploy root: $DEPLOY_ROOT"
echo "Deploy id: $deploy_id"

ssh "$HOST" "mkdir -p '$DEPLOY_ROOT/backups' '$target_parent'"

cleanup_remote_stage() {
  ssh "$HOST" "rm -rf '$remote_stage_tmp' '$DEPLOY_ROOT/$deploy_id'" >/dev/null 2>&1 || true
}

rollback_remote() {
  ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
if [ -d '$remote_backup_app' ]; then
  rm -rf '$TARGET_APP'
  mv '$remote_backup_app' '$TARGET_APP'
  open -a '$TARGET_APP' || true
fi
" >/dev/null 2>&1 || true
}

trap 'rollback_remote; cleanup_remote_stage' ERR

ssh "$HOST" "
set -e
if ! mkdir '$remote_lock_dir' 2>/dev/null; then
  echo 'another remote deploy is already running' >&2
  exit 1
fi
trap 'rmdir \"$remote_lock_dir\" >/dev/null 2>&1 || true' EXIT
rm -rf '$remote_stage_tmp' '$DEPLOY_ROOT/$deploy_id'
mkdir -p '$remote_stage_tmp'
" >/dev/null

echo "Copying staged bundle to remote..."
rsync -a --delete "$SOURCE_APP/" "$HOST:$remote_stage_tmp/"

ssh "$HOST" "
set -e
mkdir -p '$DEPLOY_ROOT/$deploy_id'
mv '$remote_stage_tmp' '$remote_stage_app'
" >/dev/null

if [[ "$SIGN_STAGED_APP" -eq 1 ]]; then
  echo "Signing staged bundle on remote..."
  ssh "$HOST" "
set -e
codesign --force --deep --sign - '$remote_stage_app'
" >/dev/null
fi

echo "Smoke-launching staged bundle..."
ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
sleep 2
open -n -a '$remote_stage_app'
sleep '$SMOKE_WAIT_SECONDS'
pgrep -f '$remote_stage_app/Contents/MacOS/Aglit AI' >/dev/null
pkill -f '$remote_stage_app/Contents/MacOS/Aglit AI' || true
pkill -f 'chrome-native-host' || true
" >/dev/null

echo "Promoting staged bundle into place..."
ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
sleep 2
rm -rf '$remote_backup_app'
if [ -d '$TARGET_APP' ]; then
  mv '$TARGET_APP' '$remote_backup_app'
fi
mv '$remote_stage_app' '$TARGET_APP'
rmdir '$DEPLOY_ROOT/$deploy_id' || true
open -a '$TARGET_APP'
sleep '$SMOKE_WAIT_SECONDS'
pgrep -f '$TARGET_APP/Contents/MacOS/Aglit AI' >/dev/null
rm -rf '$remote_backup_app'
rmdir '$remote_lock_dir' >/dev/null 2>&1 || true
" >/dev/null

if [[ ${#WORKSPACE_AUTH_URLS[@]} -gt 0 ]]; then
  echo "Running Anywhere Access vanity verification..."
  verify_cmd=("$ROOT_DIR/scripts/deploy/verify-remote-mac-anywhere-access.sh" "--host" "$HOST" "--device-id" "$DEVICE_ID" "--remote-port" "$REMOTE_PORT")
  for workspace_auth_url in "${WORKSPACE_AUTH_URLS[@]}"; do
    verify_cmd+=("--workspace-auth-url" "$workspace_auth_url")
  done
  "${verify_cmd[@]}"
fi

trap - ERR
cleanup_remote_stage

echo "Remote deploy succeeded."
