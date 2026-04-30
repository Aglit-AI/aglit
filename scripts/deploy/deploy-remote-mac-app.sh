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
                                Default: /Applications/Aglit AI.app
  --deploy-root <path>          Remote root for staged bundles and backups
                                Default: /Applications/.aglit-deploys
  --smoke-wait-seconds <n>      Seconds to wait for staged/canonical launch readiness
                                Default: 45
  --device-id <stable-device-id>
                                Optional stable device ID for post-deploy vanity verification
  --workspace-auth-url <url>    Optional, repeatable vanity workspace auth URL to verify
                                Requires --device-id
  --remote-port <port>          Remote access server port for verification
                                Default: 49218
  --sign-identity <name>        macOS signing identity to use on remote host
                                Default: Developer ID Application: Aglit AI, Inc. (8DVJD3J343)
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
TARGET_APP="/Applications/Aglit AI.app"
DEPLOY_ROOT="/Applications/.aglit-deploys"
SMOKE_WAIT_SECONDS=45
SIGN_STAGED_APP=1
SIGN_IDENTITY="Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"
DEVICE_ID=""
REMOTE_PORT="49218"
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
    --sign-identity)
      SIGN_IDENTITY="${2:-}"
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

remote_smoke_check() {
  local app_path="$1"
  ssh "$HOST" "python3 - <<'PY' '$app_path' '$SMOKE_WAIT_SECONDS' '$REMOTE_PORT'
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

app_path = sys.argv[1]
timeout_s = int(sys.argv[2])
remote_port = int(sys.argv[3])
health_port = remote_port - 1
start = time.time()
proc_pattern = f\"{app_path}/Contents/MacOS/Aglit AI\"

def has_process():
    result = subprocess.run(
        ['pgrep', '-f', proc_pattern],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0

def check_health():
    req = urllib.request.Request(f'http://127.0.0.1:{health_port}/health')
    with urllib.request.urlopen(req, timeout=3) as response:
        body = response.read().decode()
        data = json.loads(body)
        if response.status != 200 or data.get('status') != 'ok':
            raise RuntimeError(f'health unexpected: status={response.status} body={body[:200]!r}')

def check_auth():
    url = (
        f'http://127.0.0.1:{remote_port}/remote-access/workspaces/api/chats/auth'
        '?workspaceId=aglref_probe&deviceId=probe-device&mode=chat'
    )
    req = urllib.request.Request(url, headers={'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            body = response.read().decode()
            status = response.status
    except urllib.error.HTTPError as error:
        body = error.read().decode()
        status = error.code
    json.loads(body)
    if status not in (200, 401, 403):
        raise RuntimeError(f'auth unexpected: status={status} body={body[:200]!r}')

last_error = 'unknown'
while time.time() - start < timeout_s:
    if not has_process():
        last_error = 'app process not running'
        time.sleep(1)
        continue
    try:
        check_health()
        check_auth()
        print('remote smoke check passed')
        sys.exit(0)
    except Exception as exc:
        last_error = str(exc)
        time.sleep(1)

raise SystemExit(f'remote smoke check failed after {timeout_s}s: {last_error}')
PY"
}

cleanup_remote_stage() {
  ssh "$HOST" "rm -rf '$remote_stage_tmp' '$DEPLOY_ROOT/$deploy_id'" >/dev/null 2>&1 || true
}

rollback_remote() {
  ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
if [ -d '$remote_backup_app' ]; then
  rm -rf '$TARGET_APP'
  mv '$remote_backup_app' '$TARGET_APP'
  open -na '$TARGET_APP' || true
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
identity='$SIGN_IDENTITY'
if ! security find-identity -v -p codesigning | grep -Fq \"\$identity\"; then
  # Fallback: pick any Developer ID Application identity for Aglit Team ID.
  fallback_identity=\$(security find-identity -v -p codesigning | sed -n 's/.*\"\\(Developer ID Application: .* (8DVJD3J343)\\)\"$/\\1/p' | head -n 1)
  if [ -z \"\$fallback_identity\" ]; then
    echo \"signing identity '\$identity' not found and no Developer ID Application identity for team 8DVJD3J343 is available\" >&2
    exit 1
  fi
  identity=\"\$fallback_identity\"
fi
codesign --force --deep --sign \"\$identity\" '$remote_stage_app'
codesign --verify --deep --strict '$remote_stage_app'
" >/dev/null
fi

echo "Smoke-launching staged bundle..."
ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
sleep 2
open -n -a '$remote_stage_app'
"
remote_smoke_check "$remote_stage_app"
ssh "$HOST" "
set -e
pkill -f '$remote_stage_app/Contents/MacOS/Aglit AI' || true
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
" >/dev/null

echo "Promoting staged bundle into place..."
ssh "$HOST" "
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
sleep 2
rm -rf '$remote_backup_app'
if [ -d '$TARGET_APP' ]; then
  mv '$TARGET_APP' '$remote_backup_app'
fi
mv '$remote_stage_app' '$TARGET_APP'
rmdir '$DEPLOY_ROOT/$deploy_id' || true
open -na '$TARGET_APP'
" >/dev/null
remote_smoke_check "$TARGET_APP"
ssh "$HOST" "
set -e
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
