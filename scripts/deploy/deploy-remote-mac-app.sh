#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/deploy-remote-mac-app.sh (--host-id <magic-dns-name> | --device-id <vm-device-id>) [options]

Deploy a packaged macOS Aglit AI app to a managed Tailscale Mac host, which then
fans the payload out to all rollout-enabled managed mac guests under that host.
The host is only the transport/orchestration layer; install, sign, launch, smoke
verification, and rollback all happen inside the guest VMs.

Options:
  --host-id <magic-dns-name>      Tailscale MagicDNS host name resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --source-app <path>             Local packaged app bundle
                                  Default: release/mac-arm64/Aglit AI.app
  --target-app <path>             Canonical app path inside each guest VM
                                  Default: /Applications/Aglit AI.app
  --deploy-root <path>            Shared deploy root on host and guest
                                  Default: /Applications/.aglit-deploys
  --smoke-wait-seconds <n>        Seconds to wait for guest staged/canonical launch readiness
                                  Default: 45
  --remote-port <port>            Fallback remote access server port for guest verification
                                  Default: 49118
  --sign-identity <name>          macOS signing identity to use inside guests
                                  Default: ad-hoc (-)
  --no-sign                       Skip guest signing entirely
  --unpacked-runtime-only        Delta mode: update unpacked dist-electron only
  --help                          Show this help

Examples:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host-id lucas.tailnet.ts.net

  scripts/deploy/deploy-remote-mac-app.sh \
    --device-id 6ff440cb793a8849
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="$ROOT_DIR/release/mac-arm64/Aglit AI.app"
TARGET_APP="/Applications/Aglit AI.app"
DEPLOY_ROOT="/Applications/.aglit-deploys"
SMOKE_WAIT_SECONDS=45
SIGN_STAGED_APP=1
SIGN_IDENTITY="-"
REMOTE_PORT="49118"
TAILSCALE_HOST=""
HOST_LOCAL_MODE=0
GUEST_SIGN_TIMEOUT_SECONDS=900
DELTA_JS_ONLY=0
DELTA_UNPACKED_RUNTIME_ONLY=0
VM_DISPLAY="${AGLIT_MANAGED_MAC_VM_DISPLAY:-1280x800px}"
VM_CPU_COUNT="${AGLIT_MANAGED_MAC_VM_CPU_COUNT:-6}"
VM_DISK_SIZE_GB="${AGLIT_MANAGED_MAC_VM_DISK_SIZE_GB:-200}"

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
    --delta-js-only)
      DELTA_JS_ONLY=1
      shift
      ;;
    --unpacked-runtime-only)
      DELTA_UNPACKED_RUNTIME_ONLY=1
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

if [[ ! -f "$MANAGED_DEVICE_REGISTRY_PATH" ]]; then
  echo "Managed device registry not found: $MANAGED_DEVICE_REGISTRY_PATH" >&2
  exit 1
fi

remove_physical_host_app_copies() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    return 0
  fi

  local home_app="$HOME/Applications/Aglit AI.app"
  if [[ "$SOURCE_APP" == "/Applications/Aglit AI.app" || "$SOURCE_APP" == "$home_app" ]]; then
    echo "Refusing managed rollout with a physical host install as --source-app: $SOURCE_APP" >&2
    echo "Package into release/mac-arm64 and deploy that artifact to the managed guests instead." >&2
    exit 1
  fi

  echo "Ensuring physical host does not have a runnable Aglit AI install..."
  pkill -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
  pkill -f "$home_app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
  pkill -f "$SOURCE_APP/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
  pkill -f "/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared" >/dev/null 2>&1 || true
  pkill -f "$home_app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared" >/dev/null 2>&1 || true

  launchctl bootout "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/ai.aglit.desktop.managed.plist"
  rm -rf "/Applications/Aglit AI.app" "$home_app"

  if pgrep -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 ||
    pgrep -f "$home_app/Contents/MacOS/Aglit AI" >/dev/null 2>&1; then
    echo "Physical host Aglit AI process is still running after cleanup; aborting managed rollout." >&2
    exit 1
  fi
}

remove_physical_host_app_copies

resolve_args=(resolve-mac --registry "$MANAGED_DEVICE_REGISTRY_PATH")
if [[ -n "$HOST_ID" ]]; then
  resolve_args+=(--host-id "$HOST_ID")
fi
if [[ -n "$TARGET_DEVICE_ID" ]]; then
  resolve_args+=(--device-id "$TARGET_DEVICE_ID")
fi
resolved_host_json="$(
  node --experimental-strip-types "$ROOT_DIR/scripts/deploy/managed-device-registry.mts" "${resolve_args[@]}"
)"

TAILSCALE_HOST="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(data.sshHost || "");
'
)"
HOST_IDENTIFIER="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const raw = (data.hostId || data.hostName || "managed-mac-host").trim();
process.stdout.write(raw.replace(/[^A-Za-z0-9._-]+/g, "-"));
'
)"
GUEST_TARGETS_B64="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(Buffer.from(JSON.stringify(data.guestTargets || []), "utf8").toString("base64"));
'
)"
GUEST_TARGET_LABELS="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const labels = (data.guestTargets || []).map(entry => `${entry.deviceName} [${entry.vmName}]`);
process.stdout.write(labels.join(", "));
'
)"

timestamp="$(date +%Y%m%d-%H%M%S)"
deploy_id="deploy-$timestamp"
remote_lock_dir="$DEPLOY_ROOT/.deploy-lock-$HOST_IDENTIFIER"
host_payload_name="$(basename "$SOURCE_APP")"
host_payload_cache_root="$DEPLOY_ROOT/host-payload-cache"
host_payload_root="$host_payload_cache_root"
host_payload_app="$host_payload_root/$host_payload_name"
host_payload_frameworks_dir="$host_payload_app/Contents/Frameworks"
source_runtime_root="$SOURCE_APP/Contents/Resources/app.asar.unpacked"
if [[ ! -d "$source_runtime_root/dist-electron" ]]; then
  source_runtime_root="$SOURCE_APP/Contents/Resources/app"
fi
if [[ ! -d "$source_runtime_root/dist-electron" ]]; then
  echo "Managed delta source bundle is missing dist-electron under Contents/Resources/app.asar.unpacked or Contents/Resources/app" >&2
  exit 1
fi
(
  cd "$ROOT_DIR"
  node packages/desktop-app/scripts/sync-bundled-workspaces.js --app "$SOURCE_APP"
)
host_payload_rsync_target="${TAILSCALE_HOST}:$(printf '%q' "$host_payload_root")/"
host_endpoint="${TAILSCALE_HOST#*@}"
local_tailscale_dns="$(
  tailscale status --json 2>/dev/null | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    print("")
    raise SystemExit(0)
print(str(((data.get("Self") or {}).get("DNSName") or "")).rstrip("."))
' 2>/dev/null || true
)"
if [[ -n "$local_tailscale_dns" && "$host_endpoint" == "$local_tailscale_dns" ]]; then
  HOST_LOCAL_MODE=1
  host_payload_root="$(cd "$(dirname "$SOURCE_APP")" && pwd)"
  host_payload_app="$SOURCE_APP"
fi

echo "Deploy host: $TAILSCALE_HOST"
echo "Host identifier: ${HOST_ID:-$HOST_IDENTIFIER}"
echo "Guest targets: $GUEST_TARGET_LABELS"
echo "Source app: $SOURCE_APP"
echo "Guest target app: $TARGET_APP"
echo "Deploy root: $DEPLOY_ROOT"
echo "Deploy id: $deploy_id"
if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
  echo "Host transport: local"
else
  echo "Host transport: ssh"
fi

run_host_shell() {
  local command="$1"
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    /bin/sh -lc "$command"
  else
    ssh "$TAILSCALE_HOST" "$command"
  fi
}

release_remote_lock() {
  run_host_shell "rmdir '$remote_lock_dir' >/dev/null 2>&1 || true" >/dev/null 2>&1 || true
}

cleanup_remote_host_stage() {
  run_host_shell "rm -rf '$DEPLOY_ROOT/$deploy_id'" >/dev/null 2>&1 || true
}

prune_remote_host_deploy_cache() {
  run_host_shell "
set -e
mkdir -p '$DEPLOY_ROOT' '$host_payload_cache_root'
find '$DEPLOY_ROOT' -maxdepth 1 -mindepth 1 -type d \
  \( -name 'deploy-*' -o -name 'zip-deploy-*' -o -name 'tar-deploy-*' \) \
  -mtime +2 -exec rm -rf {} +
find '$DEPLOY_ROOT' -maxdepth 1 -mindepth 1 -type d \
  \( -name '*.tmp' -o -name '*.stage' -o -name '.bundle.incoming-*' -o -name '.dist-electron.incoming-*' \) \
  -mtime +0 -exec rm -rf {} +
find '$host_payload_cache_root' -maxdepth 1 -mindepth 1 \
  \( -name '*.incoming-*' -o -name '*.download' -o -name '*.bak-*' -o -name 'Aglit\\ AI.app' \) \
  -mtime +0 -exec rm -rf {} +
find '$host_payload_cache_root' -maxdepth 1 -mindepth 1 -name '*\\*' -mtime +0 -exec rm -rf {} +
find '$host_payload_cache_root' -maxdepth 1 -type f -name '*.tar' -mtime +0 -delete
" >/dev/null 2>&1 || true
}

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

sync_managed_guest_tunnel() {
  local device_id="$1"
  local device_name="$2"
  local vm_name="$3"
  local remote_port="$4"
  local server_port
  server_port="$((remote_port - 1))"
  local quoted_vm
  quoted_vm="$(shell_quote "$vm_name")"
  local status_raw
  local is_enabled
  local attempt
  local max_attempts="${AGLIT_MANAGED_MAC_TUNNEL_SYNC_ATTEMPTS:-12}"
  if ! [[ "$max_attempts" =~ ^[0-9]+$ ]] || (( max_attempts < 1 )); then
    max_attempts=12
  fi
  local check_status
  local refresh_registration
  refresh_registration() {
    echo "Refreshing managed device registration metadata for ${device_id}"
    if ! node "$ROOT_DIR/packages/public-api/scripts/update-managed-device-tunnel.mjs" \
      --device-id "$device_id" \
      --device-name "$device_name"; then
      echo "WARNING: Managed device registration metadata refresh failed for ${device_id}; continuing after successful guest deploy." >&2
    fi
  }
  check_status() {
    status_raw="$(
      run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc 'curl -fsS http://127.0.0.1:$server_port/health >/dev/null && curl -fsS http://127.0.0.1:$remote_port/health >/dev/null && curl -fsS http://127.0.0.1:$server_port/system/remote-user-access'" 2>/dev/null || true
    )"
    is_enabled="$(
      printf '%s' "$status_raw" | node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(0);
try {
  const parsed = JSON.parse(raw);
  const enabled = parsed?.status?.enabled === true || parsed?.enabled === true;
  const tunnelUrl =
    parsed?.status?.tunnelUrl ??
    parsed?.tunnelUrl ??
    parsed?.status?.tunnelInfo?.url ??
    parsed?.tunnelInfo?.url ??
    parsed?.status?.publicUrl ??
    parsed?.publicUrl;
  if (enabled && typeof tunnelUrl === "string" && tunnelUrl.trim()) process.stdout.write("1");
} catch {}
' 2>/dev/null
    )"
    [[ "$is_enabled" == "1" ]]
  }
  for attempt in $(seq 1 "$max_attempts"); do
    if check_status; then
      refresh_registration
      return 0
    fi
    sleep 5
  done
  echo "Managed app health check failed for ${device_id}; restarting LaunchAgent before registration refresh retry..." >&2
  run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc 'uid=\$(id -u); label=ai.aglit.desktop.managed; plist=\"\$HOME/Library/LaunchAgents/\$label.plist\"; launchctl bootout \"gui/\$uid/\$label\" >/dev/null 2>&1 || true; launchctl bootstrap \"gui/\$uid\" \"\$plist\" >/dev/null 2>&1 || true; launchctl kickstart -k \"gui/\$uid/\$label\" >/dev/null 2>&1 || true'" >/dev/null 2>&1 || true
  for attempt in $(seq 1 "$max_attempts"); do
    if check_status; then
      refresh_registration
      return 0
    fi
    sleep 5
  done
  echo "Managed device registration refresh failed for ${device_id}; guest Anywhere Access did not become ready with an active tunnel URL." >&2
  return 1
}

trap 'cleanup_remote_host_stage; release_remote_lock' ERR

run_host_shell "
set -e
mkdir -p '$DEPLOY_ROOT/backups'
mkdir -p '$host_payload_cache_root'
if ! mkdir '$remote_lock_dir' 2>/dev/null; then
  echo 'another managed deploy is already running for this host' >&2
  exit 1
fi
rm -rf '$DEPLOY_ROOT/$deploy_id'
" >/dev/null
prune_remote_host_deploy_cache

if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
  echo "Using source bundle directly on local managed host staging path."
else
  if [[ "$DELTA_JS_ONLY" == "1" ]]; then
    host_payload_resources_q="$(shell_quote "$host_payload_app/Contents/Resources")"
    host_payload_unpacked_q="$(shell_quote "$host_payload_app/Contents/Resources/app.asar.unpacked")"
    run_host_shell "mkdir -p '$host_payload_app/Contents/Resources/app.asar.unpacked/dist-electron' '$host_payload_frameworks_dir'" >/dev/null
    echo "Copying JS/runtime delta payload to host staging area..."
    if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" != "1" ]]; then
      gzip -1 -c "$SOURCE_APP/Contents/Resources/app.asar" | \
        ssh "$TAILSCALE_HOST" "
          set -e
          target_dir=$host_payload_resources_q
          incoming_file=\"\$target_dir/.app.asar.incoming-$deploy_id\"
          target_file=\"\$target_dir/app.asar\"
          mkdir -p \"\$target_dir\"
          gunzip -c > \"\$incoming_file\"
          mv \"\$incoming_file\" \"\$target_file\"
        "
    fi
    runtime_delta_entries=(dist-electron)
    if [[ -d "$source_runtime_root/dist" ]]; then
      runtime_delta_entries+=(dist)
    fi
    bundled_workspace_resources="$SOURCE_APP/Contents/Resources/workspaces"
    if [[ -d "$bundled_workspace_resources" ]]; then
      runtime_delta_entries+=(__aglit_bundled_workspaces)
      rm -rf "$source_runtime_root/__aglit_bundled_workspaces"
      cp -R "$bundled_workspace_resources" "$source_runtime_root/__aglit_bundled_workspaces"
    fi
    bundled_action_tools_resources="$SOURCE_APP/Contents/Resources/action-tools"
    if [[ -d "$bundled_action_tools_resources" ]]; then
      runtime_delta_entries+=(__aglit_action_tools)
      rm -rf "$source_runtime_root/__aglit_action_tools"
      cp -R "$bundled_action_tools_resources" "$source_runtime_root/__aglit_action_tools"
    fi
    COPYFILE_DISABLE=1 tar -C "$source_runtime_root" -cf - "${runtime_delta_entries[@]}" | gzip -1 | \
      ssh "$TAILSCALE_HOST" "
        set -e
        target_parent=$host_payload_unpacked_q
        target_resources=$host_payload_resources_q
        incoming_dir=\"\$target_parent/.dist-electron.incoming-$deploy_id\"
        rm -rf \"\$incoming_dir\"
        mkdir -p \"\$incoming_dir\"
        gunzip -c | tar -xf - -C \"\$incoming_dir\"
        rm -rf \"\$target_parent/dist-electron\"
        mv \"\$incoming_dir/dist-electron\" \"\$target_parent/dist-electron\"
        if [ -d \"\$incoming_dir/dist\" ]; then
          rm -rf \"\$target_parent/dist\"
          mv \"\$incoming_dir/dist\" \"\$target_parent/dist\"
        fi
        if [ -d \"\$incoming_dir/__aglit_bundled_workspaces\" ]; then
          rm -rf \"\$target_resources/workspaces\"
          mv \"\$incoming_dir/__aglit_bundled_workspaces\" \"\$target_resources/workspaces\"
        fi
        if [ -d \"\$incoming_dir/__aglit_action_tools\" ]; then
          rm -rf \"\$target_resources/action-tools\"
          mv \"\$incoming_dir/__aglit_action_tools\" \"\$target_resources/action-tools\"
        fi
        rmdir \"\$incoming_dir\" || true
      "
    rm -rf "$source_runtime_root/__aglit_bundled_workspaces"
    rm -rf "$source_runtime_root/__aglit_action_tools"
    while IFS= read -r framework_lib; do
      [[ -n "$framework_lib" ]] || continue
      rsync -a --inplace --itemize-changes \
        "$framework_lib" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_frameworks_dir")/"
    done < <(find "$SOURCE_APP/Contents/Frameworks" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' | sort)
  else
    run_host_shell "mkdir -p '$host_payload_root'" >/dev/null
    echo "Copying bundle to host staging area..."
    tar -C "$(dirname "$SOURCE_APP")" -cf - "$(basename "$SOURCE_APP")" | \
      ssh "$TAILSCALE_HOST" "
        set -e
        target_root=$(printf '%q' "$host_payload_root")
        incoming_dir=\"\$target_root/.bundle.incoming-$deploy_id\"
        rm -rf \"\$incoming_dir\"
        mkdir -p \"\$incoming_dir\"
        tar -xf - -C \"\$incoming_dir\"
        rm -rf \"\$target_root/$(basename "$SOURCE_APP")\"
        mv \"\$incoming_dir/$(basename "$SOURCE_APP")\" \"\$target_root/$(basename "$SOURCE_APP")\"
        rmdir \"\$incoming_dir\" || true
      "
  fi
fi

echo "Deploying from host into managed guest VMs..."
remote_env_cmd="$(
  printf 'HOST_FANOUT_DEPLOY_ROOT=%q HOST_FANOUT_DEPLOY_ID=%q HOST_FANOUT_PAYLOAD_ROOT=%q HOST_FANOUT_PAYLOAD_NAME=%q HOST_FANOUT_TARGET_APP=%q HOST_FANOUT_SMOKE_WAIT_SECONDS=%q HOST_FANOUT_GUEST_TARGETS_B64=%q HOST_FANOUT_SIGN_STAGED_APP=%q HOST_FANOUT_SIGN_IDENTITY=%q HOST_FANOUT_DELTA_JS_ONLY=%q HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY=%q HOST_FANOUT_VM_DISPLAY=%q HOST_FANOUT_VM_CPU_COUNT=%q HOST_FANOUT_VM_DISK_SIZE_GB=%q python3 -' \
    "$DEPLOY_ROOT" \
    "$deploy_id" \
    "$host_payload_root" \
    "$host_payload_name" \
    "$TARGET_APP" \
    "$SMOKE_WAIT_SECONDS" \
    "$GUEST_TARGETS_B64" \
    "$SIGN_STAGED_APP" \
    "$SIGN_IDENTITY" \
    "$DELTA_JS_ONLY" \
    "$DELTA_UNPACKED_RUNTIME_ONLY" \
    "$VM_DISPLAY" \
    "$VM_CPU_COUNT" \
    "$VM_DISK_SIZE_GB"
)"
if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
  env \
    HOST_FANOUT_DEPLOY_ROOT="$DEPLOY_ROOT" \
    HOST_FANOUT_DEPLOY_ID="$deploy_id" \
    HOST_FANOUT_PAYLOAD_ROOT="$host_payload_root" \
    HOST_FANOUT_PAYLOAD_NAME="$host_payload_name" \
    HOST_FANOUT_TARGET_APP="$TARGET_APP" \
    HOST_FANOUT_SMOKE_WAIT_SECONDS="$SMOKE_WAIT_SECONDS" \
    HOST_FANOUT_GUEST_TARGETS_B64="$GUEST_TARGETS_B64" \
    HOST_FANOUT_SIGN_STAGED_APP="$SIGN_STAGED_APP" \
    HOST_FANOUT_SIGN_IDENTITY="$SIGN_IDENTITY" \
    HOST_FANOUT_DELTA_JS_ONLY="$DELTA_JS_ONLY" \
    HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY="$DELTA_UNPACKED_RUNTIME_ONLY" \
    HOST_FANOUT_VM_DISPLAY="$VM_DISPLAY" \
    HOST_FANOUT_VM_CPU_COUNT="$VM_CPU_COUNT" \
    HOST_FANOUT_VM_DISK_SIZE_GB="$VM_DISK_SIZE_GB" \
    python3 - <<'PY'
import base64
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import time

deploy_root = os.environ['HOST_FANOUT_DEPLOY_ROOT']
deploy_id = os.environ['HOST_FANOUT_DEPLOY_ID']
host_payload_root = os.environ['HOST_FANOUT_PAYLOAD_ROOT']
host_payload_name = os.environ['HOST_FANOUT_PAYLOAD_NAME']
target_app = os.environ['HOST_FANOUT_TARGET_APP']
smoke_wait_seconds = int(os.environ['HOST_FANOUT_SMOKE_WAIT_SECONDS'])
guest_targets = json.loads(base64.b64decode(os.environ['HOST_FANOUT_GUEST_TARGETS_B64']).decode('utf-8'))
sign_staged_app = os.environ['HOST_FANOUT_SIGN_STAGED_APP'] == '1'
sign_identity = os.environ['HOST_FANOUT_SIGN_IDENTITY']
delta_js_only = os.environ.get('HOST_FANOUT_DELTA_JS_ONLY') == '1'
delta_unpacked_runtime_only = os.environ.get('HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY') == '1'
vm_display = os.environ.get('HOST_FANOUT_VM_DISPLAY', '1280x800px').strip()
vm_cpu_count = os.environ.get('HOST_FANOUT_VM_CPU_COUNT', '6').strip()
vm_disk_size_gb = os.environ.get('HOST_FANOUT_VM_DISK_SIZE_GB', '200').strip()
http_payload_dir = os.path.join(deploy_root, deploy_id, 'http-payload')
http_archive_name = 'Aglit-AI.app.tar'
http_archive_path = os.path.join(http_payload_dir, http_archive_name)
http_unpack_archive_name = 'dist-electron-unpacked.tar'
http_unpack_archive_path = os.path.join(http_payload_dir, http_unpack_archive_name)
http_frameworks_archive_name = 'frameworks-libvips.tar'
http_frameworks_archive_path = os.path.join(http_payload_dir, http_frameworks_archive_name)
http_gateway_candidates = ['192.168.64.1', '192.168.64.2']

smoke_script = r'''
import json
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
proc_pattern = f"{app_path}/Contents/MacOS/Aglit AI"

def has_process():
    result = subprocess.run(
        ["pgrep", "-f", proc_pattern],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0

def check_health():
    req = urllib.request.Request(f"http://127.0.0.1:{health_port}/health")
    with urllib.request.urlopen(req, timeout=3) as response:
        body = response.read().decode()
        data = json.loads(body)
        if response.status != 200 or data.get("status") != "ok":
            raise RuntimeError(f"health unexpected: status={response.status} body={body[:200]!r}")

def check_auth():
    auth_paths = [
        "/remote-access/workspaces/api/auth",
        "/remote-access/api/auth",
    ]
    last_status = None
    last_body = ""
    for auth_path in auth_paths:
        url = (
            f"http://127.0.0.1:{remote_port}{auth_path}"
            "?workspaceId=probe&deviceId=probe-device&mode=chat"
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                body = response.read().decode()
                status = response.status
        except urllib.error.HTTPError as error:
            body = error.read().decode()
            status = error.code
        json.loads(body)
        if status in (200, 401, 403):
            return
        last_status = status
        last_body = body
    raise RuntimeError(f"auth unexpected: status={last_status} body={last_body[:200]!r}")

last_error = "unknown"
while time.time() - start < timeout_s:
    if not has_process():
        last_error = "app process not running"
        time.sleep(1)
        continue
    try:
        check_health()
        check_auth()
        time.sleep(2)
        if not has_process():
            raise RuntimeError("app process exited after initial health check")
        check_health()
        check_auth()
        print("remote smoke check passed (stable)")
        sys.exit(0)
    except Exception as exc:
        last_error = str(exc)
        time.sleep(1)

raise SystemExit(f"remote smoke check failed after {timeout_s}s: {last_error}")
'''.encode('utf-8')

system_settings_seed_script = r'''
import json
import os
import sys

app_support_name = sys.argv[1]
device_id = sys.argv[2]
device_name = sys.argv[3]

settings_dir = os.path.expanduser(os.path.join('~/Library/Application Support', app_support_name))
settings_path = os.path.join(settings_dir, 'system-settings.json')
os.makedirs(settings_dir, exist_ok=True)

payload = {}
if os.path.exists(settings_path):
    try:
        with open(settings_path, 'r', encoding='utf-8') as handle:
            payload = json.load(handle)
    except Exception:
        payload = {}

if not isinstance(payload, dict):
    payload = {}

settings = payload.get('settings')
if not isinstance(settings, dict):
    settings = {}

settings.pop('remoteAccessDeviceId', None)
settings.pop('runInVirtualMachine', None)
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['managedStartHidden'] = True
provider_settings = settings.get('providerSettings')
if not isinstance(provider_settings, dict):
    provider_settings = {}
provider_settings.update({
    'chatProvider': 'aglit',
    'chatModel': 'smart-auto',
    'visionProvider': 'aglit',
    'visionModel': 'smart-auto',
})
settings['providerSettings'] = provider_settings
payload['settings'] = settings

with open(settings_path, 'w', encoding='utf-8') as handle:
    json.dump(payload, handle, indent=2)
    handle.write('\n')
'''.encode('utf-8')

trusted_apps_seed_script = r'''
import json
import os
import sys

app_support_name = sys.argv[1]

security_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'security')
)
trusted_apps_path = os.path.join(security_dir, 'trusted-apps.json')
chrome_native_host_path = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'chrome-native-host', 'chrome-native-host.sh')
)
chrome_app_path = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
os.makedirs(security_dir, exist_ok=True)

payload = {'version': 1, 'apps': []}
if os.path.exists(trusted_apps_path):
    try:
        with open(trusted_apps_path, 'r', encoding='utf-8') as handle:
            existing = json.load(handle)
        if isinstance(existing, dict):
            payload = existing
    except Exception:
        payload = {'version': 1, 'apps': []}

apps = payload.get('apps')
if not isinstance(apps, list):
    apps = []

required_entries = [
    {
        'bundleId': 'com.google.Chrome',
        'teamId': 'EQHXZ8M8AV',
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
    {
        'bundleId': 'Unknown',
        'teamId': 'Unknown',
        'executablePath': chrome_app_path,
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
    {
        'bundleId': 'Unknown',
        'teamId': 'Unknown',
        'executablePath': chrome_native_host_path,
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
]

for required in required_entries:
    exists = any(
        isinstance(entry, dict)
        and (
            (
                required.get('executablePath')
                and entry.get('executablePath') == required.get('executablePath')
            )
            or (
                entry.get('bundleId') == required['bundleId']
                and entry.get('teamId') == required['teamId']
            )
        )
        for entry in apps
    )
    if not exists:
        apps.append(required)

payload['version'] = 1
payload['apps'] = apps

with open(trusted_apps_path, 'w', encoding='utf-8') as handle:
    json.dump(payload, handle, indent=2)
    handle.write('\n')
'''.encode('utf-8')

device_identity_seed_script = r'''
import base64
import os
import stat
import sys

app_support_name = sys.argv[1]
private_key_b64 = sys.argv[2]

if not private_key_b64:
    raise SystemExit(0)

private_key_pem = base64.b64decode(private_key_b64.encode('utf-8')).decode('utf-8')
app_support_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name)
)
os.makedirs(app_support_dir, exist_ok=True)
key_path = os.path.join(app_support_dir, 'app-rsa-key.pem')
with open(key_path, 'w', encoding='utf-8') as handle:
    handle.write(private_key_pem)
os.chmod(key_path, stat.S_IRUSR | stat.S_IWUSR)
'''.encode('utf-8')

managed_launch_agent_seed_script = r'''
import os
import plistlib
import sys

app_path = sys.argv[1]
device_name = sys.argv[2]

label = 'ai.aglit.desktop.managed'
home = os.path.expanduser('~')
launch_agents_dir = os.path.join(home, 'Library', 'LaunchAgents')
log_dir = os.path.join(home, 'Library', 'Logs', 'Aglit AI')
os.makedirs(launch_agents_dir, exist_ok=True)
os.makedirs(log_dir, exist_ok=True)

executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
plist_path = os.path.join(launch_agents_dir, f'{label}.plist')
payload = {
    'Label': label,
    'ProgramArguments': [
        executable_path,
        '--enable-logging',
        '--v=1',
        '--aglit-managed-start-hidden',
    ],
    'WorkingDirectory': os.path.dirname(executable_path),
    'RunAtLoad': True,
    'KeepAlive': True,
    'EnvironmentVariables': {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '1',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
    },
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}

with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)

print(plist_path)
'''.encode('utf-8')

def find_tart_binary():
    candidates = [
        shutil.which('tart'),
        os.path.expanduser('~/.local/bin/tart'),
        os.path.expanduser('~/.local/opt/tart.app/Contents/MacOS/tart'),
        '/opt/homebrew/bin/tart',
        '/usr/local/bin/tart',
    ]
    for candidate in candidates:
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError('Tart is not installed on the managed host or is not on PATH.')

tart = find_tart_binary()

def run(cmd, *, input_bytes=None, timeout=None, check=True):
    result = subprocess.run(
        cmd,
        input=input_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if check and result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in cmd)
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[:400]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command}\nstdout={stdout_text}\nstderr={stderr_text}"
        )
    return result

def q(value):
    return shlex.quote(value)

def tart_get(vm_name):
    result = run([tart, 'get', vm_name, '--format', 'json'])
    return json.loads(result.stdout.decode('utf-8'))

def wait_until_vm_stopped(vm_name, timeout_s=60):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is not True:
            return
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to stop.')

def ensure_vm_display(vm_name):
    if not vm_display:
        return
    info = tart_get(vm_name)
    if str(info.get('Display') or '').strip().lower() == vm_display.lower():
        return
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--display', vm_display], timeout=60)

def ensure_vm_cpu_count(vm_name):
    if not vm_cpu_count:
        return
    try:
        target_cpu = int(vm_cpu_count)
    except ValueError as exc:
        raise RuntimeError(f'invalid managed Mac CPU count: {vm_cpu_count!r}') from exc
    if target_cpu <= 0:
        return
    info = tart_get(vm_name)
    if int(info.get('CPU') or 0) == target_cpu:
        return
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--cpu', str(target_cpu)], timeout=60)

def ensure_vm_disk_size(vm_name):
    if not vm_disk_size_gb:
        return
    try:
        target_gb = int(vm_disk_size_gb)
    except ValueError as exc:
        raise RuntimeError(f'invalid managed Mac disk size: {vm_disk_size_gb!r}') from exc
    if target_gb <= 0:
        return
    info = tart_get(vm_name)
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    # Tart expects disk size in GiB as an integer for `set --disk-size`.
    run([tart, 'set', vm_name, '--disk-size', str(target_gb)], timeout=5 * 60)

def ensure_vm_guest_never_suspends(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
container_ref="$(diskutil info / 2>/dev/null | awk -F: '/APFS Container Reference/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')"
if [ -n "$container_ref" ]; then
  sudo diskutil apfs resizeContainer "$container_ref" 0 >/dev/null 2>&1 || true
fi
if command -v pmset >/dev/null 2>&1; then
  sudo pmset -a sleep 0 disksleep 0 displaysleep 0 powernap 0 standby 0 autopoweroff 0 hibernatemode 0 >/dev/null 2>&1 || true
fi
label="ai.aglit.desktop.keepawake"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs/Aglit AI"
cat > "$plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.aglit.desktop.keepawake</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-dimsu</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/aglit-keepawake.out.log</string>
  <key>StandardErrorPath</key><string>/tmp/aglit-keepawake.err.log</string>
</dict>
</plist>
PLIST
uid="$(id -u)"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$uid" "$plist" || launchctl load -w "$plist" || true
launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
''',
        timeout=20,
    )

def sync_vm_guest_time(vm_name):
    host_epoch = int(time.time())
    tart_shell(
        vm_name,
        f'''
set -e
target="$(date -u -r {host_epoch} '+%m%d%H%M%Y.%S')"
sudo -n date -u "$target" >/dev/null 2>&1 || true
sudo -n systemsetup -setusingnetworktime on >/dev/null 2>&1 || true
sudo -n systemsetup -setnetworktimeserver time.apple.com >/dev/null 2>&1 || true
sudo -n sntp -sS time.apple.com >/dev/null 2>&1 || true
''',
        timeout=20,
    )

def reserve_tcp_port():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(('0.0.0.0', 0))
    port = sock.getsockname()[1]
    sock.close()
    return port

def resolve_host_runtime_root():
    resources_root = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
    )
    for candidate in (
        os.path.join(resources_root, 'app.asar.unpacked'),
        os.path.join(resources_root, 'app'),
    ):
        if os.path.isdir(os.path.join(candidate, 'dist-electron')):
            return candidate
    raise RuntimeError(
        'managed host payload is missing dist-electron under Contents/Resources/app.asar.unpacked or Contents/Resources/app'
    )

def build_http_payload():
    os.makedirs(http_payload_dir, exist_ok=True)
    http_bundle_link = os.path.join(http_payload_dir, host_payload_name)
    if os.path.lexists(http_bundle_link):
        if os.path.isdir(http_bundle_link) and not os.path.islink(http_bundle_link):
            shutil.rmtree(http_bundle_link)
        else:
            os.remove(http_bundle_link)
    os.symlink(os.path.join(host_payload_root, host_payload_name), http_bundle_link)
    if os.path.exists(http_unpack_archive_path):
        os.remove(http_unpack_archive_path)
    host_runtime_root = resolve_host_runtime_root()
    runtime_entries = ['dist-electron']
    if os.path.isdir(os.path.join(host_runtime_root, 'dist')):
        runtime_entries.append('dist')
    bundled_workspaces = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'workspaces',
    )
    temp_workspace_entry = os.path.join(host_runtime_root, '__aglit_bundled_workspaces')
    if os.path.isdir(bundled_workspaces):
        if os.path.exists(temp_workspace_entry):
            shutil.rmtree(temp_workspace_entry)
        shutil.copytree(bundled_workspaces, temp_workspace_entry)
        runtime_entries.append('__aglit_bundled_workspaces')
    bundled_action_tools = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'action-tools',
    )
    temp_action_tools_entry = os.path.join(host_runtime_root, '__aglit_action_tools')
    if os.path.isdir(bundled_action_tools):
        if os.path.exists(temp_action_tools_entry):
            shutil.rmtree(temp_action_tools_entry)
        shutil.copytree(bundled_action_tools, temp_action_tools_entry)
        runtime_entries.append('__aglit_action_tools')
    run(
        [
            'tar',
            '-cf',
            http_unpack_archive_path,
            '-C',
            host_runtime_root,
            *runtime_entries,
        ],
        timeout=60 * 60,
    )
    if os.path.isdir(temp_workspace_entry):
        shutil.rmtree(temp_workspace_entry)
    if os.path.isdir(temp_action_tools_entry):
        shutil.rmtree(temp_action_tools_entry)
    if os.path.exists(http_frameworks_archive_path):
        os.remove(http_frameworks_archive_path)
    frameworks_dir = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Frameworks',
    )
    framework_dylibs = sorted(
        entry
        for entry in os.listdir(frameworks_dir)
        if entry.startswith('libvips-cpp') and entry.endswith('.dylib')
    ) if os.path.isdir(frameworks_dir) else []
    if framework_dylibs:
        run(
            ['tar', '-cf', http_frameworks_archive_path, '-C', frameworks_dir, *framework_dylibs],
            timeout=60 * 60,
        )
    if delta_js_only:
        if os.path.exists(http_archive_path):
            os.remove(http_archive_path)
        return
    if os.path.exists(http_archive_path):
        os.remove(http_archive_path)
    run(
        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
        timeout=60 * 60,
    )

def start_http_payload_server():
    port = reserve_tcp_port()
    server = subprocess.Popen(
        [sys.executable, '-m', 'http.server', str(port), '--bind', '0.0.0.0'],
        cwd=http_payload_dir,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 10
    while time.time() < deadline:
        if server.poll() is not None:
            raise RuntimeError('local HTTP payload server exited before becoming ready')
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            probe.settimeout(0.5)
            probe.connect(('127.0.0.1', port))
            return server, port
        except OSError:
            time.sleep(0.2)
        finally:
            probe.close()
    try:
        server.terminate()
    except Exception:
        pass
    raise RuntimeError('timed out waiting for local HTTP payload server to become ready')

def ensure_vm_running(vm_name):
    ensure_vm_display(vm_name)
    ensure_vm_cpu_count(vm_name)
    ensure_vm_disk_size(vm_name)
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            return
        except Exception:
            run([tart, 'stop', vm_name], timeout=60)
            wait_until_vm_stopped(vm_name)
    subprocess.Popen(
        [tart, 'run', vm_name],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 60
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is True:
            break
        time.sleep(2)
    else:
        raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to start.')
    ready_deadline = time.time() + 180
    last_error = 'guest agent not ready'
    while time.time() < ready_deadline:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            sync_vm_guest_time(vm_name)
            ensure_vm_guest_never_suspends(vm_name)
            return
        except Exception as exc:
            last_error = str(exc)
            time.sleep(2)
    raise RuntimeError(
        f'Timed out waiting for Tart guest agent in "{vm_name}" to become ready: {last_error}'
    )

def tart_shell(vm_name, shell_command, *, timeout=None, input_bytes=None, check=True):
    return run(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', shell_command],
        input_bytes=input_bytes,
        timeout=timeout,
        check=check,
    )

def guest_path_exists(vm_name, path):
    return tart_shell(vm_name, f'test -e {q(path)}', timeout=20, check=False).returncode == 0

def tart_python(vm_name, argv, script_bytes, *, timeout=None):
    return run(
        [tart, 'exec', vm_name, 'python3', '-', *argv],
        input_bytes=script_bytes,
        timeout=timeout,
    )

def sync_host_app_to_guest(vm_name, guest_stage_dir, http_port):
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    host_candidates = ' '.join(http_gateway_candidates)
    tart_shell(
        vm_name,
        f'''
set -e
guest_stage_dir={q(guest_stage_dir)}
guest_stage_app={q(guest_stage_app)}
archive_name={q(http_archive_name)}
http_port={q(str(http_port))}
mkdir -p "$guest_stage_dir"
rm -rf "$guest_stage_app"
fetched=0
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/$archive_name" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/$archive_name" | tar -xf - -C "$guest_stage_dir"
    fetched=1
    break
  fi
done
if [ "$fetched" != "1" ]; then
  echo "failed to fetch payload archive from managed host" >&2
  exit 1
fi
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
        timeout=60 * 60,
    )

def guest_free_kib(vm_name):
    result = tart_shell(
        vm_name,
        "df -Pk /Applications | tail -1 | awk '{print $4}'",
        timeout=15,
    )
    value = result.stdout.decode('utf-8').strip()
    return int(value or '0')

def patch_guest_asar_in_place(vm_name, http_port, deploy_id):
    host_candidates = ' '.join(http_gateway_candidates)
    bundle_url_path = host_payload_name.replace(' ', '%20')
    target_asar = os.path.join(target_app, 'Contents', 'Resources', 'app.asar')
    temp_asar = f'{target_asar}.incoming-{deploy_id}'
    backup_asar = f'{target_asar}.bak-{deploy_id}'
    target_unpacked_parent = os.path.join(target_app, 'Contents', 'Resources', 'app.asar.unpacked')
    target_resources_dir = os.path.join(target_app, 'Contents', 'Resources')
    plain_runtime_parent = os.path.join(target_app, 'Contents', 'Resources', 'app')
    target_unpacked_subtree = os.path.join(target_unpacked_parent, 'dist-electron')
    temp_unpack_root = f'{target_unpacked_parent}.incoming-{deploy_id}'
    backup_unpack_dir = f'{target_unpacked_subtree}.bak-{deploy_id}'
    temp_unpack_tar = f'{target_unpacked_subtree}.incoming-{deploy_id}.tar'
    target_frameworks_dir = os.path.join(target_app, 'Contents', 'Frameworks')
    backup_frameworks_dir = f'{target_frameworks_dir}.libvips-bak-{deploy_id}'
    temp_frameworks_dir = f'{target_frameworks_dir}.incoming-{deploy_id}'
    temp_frameworks_tar = f'{target_frameworks_dir}.incoming-{deploy_id}.tar'
    tart_shell(
        vm_name,
        f'''
set -e
target_asar={q(target_asar)}
target_app_path={q(target_app)}
temp_asar={q(temp_asar)}
backup_asar={q(backup_asar)}
target_unpacked_parent={q(target_unpacked_parent)}
target_resources_dir={q(target_resources_dir)}
target_unpacked_subtree={q(target_unpacked_subtree)}
plain_runtime_parent={q(plain_runtime_parent)}
temp_unpack_root={q(temp_unpack_root)}
backup_unpack_dir={q(backup_unpack_dir)}
temp_unpack_tar={q(temp_unpack_tar)}
target_frameworks_dir={q(target_frameworks_dir)}
backup_frameworks_dir={q(backup_frameworks_dir)}
temp_frameworks_dir={q(temp_frameworks_dir)}
temp_frameworks_tar={q(temp_frameworks_tar)}
http_port={q(str(http_port))}
fetched=0
rm -f "$temp_asar"
rm -f "$backup_asar"
rm -f "$temp_unpack_tar"
rm -f "$temp_frameworks_tar"
rm -rf "$temp_unpack_root" "$backup_unpack_dir" "$backup_frameworks_dir" "$temp_frameworks_dir"
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  for host_ip in {host_candidates}; do
    if curl -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
      fetched=1
      break
    fi
  done
  if [ "$fetched" != "1" ]; then
    echo "failed to fetch app.asar from managed host" >&2
    exit 1
  fi
  test -f "$temp_asar"
fi
fetched=0
mkdir -p "$temp_unpack_root" "$target_unpacked_parent"
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
    fetched=1
    break
  fi
done
if [ "$fetched" != "1" ]; then
  echo "failed to fetch dist-electron unpacked archive from managed host" >&2
  exit 1
fi
tar -xf "$temp_unpack_tar" -C "$temp_unpack_root"
test -d "$temp_unpack_root/dist-electron"
pkill -f "$target_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
pkill -f 'Aglit AI' >/dev/null 2>&1 || true
pkill -f 'chrome-native-host' >/dev/null 2>&1 || true
pkill -f 'screen-capture-helper' >/dev/null 2>&1 || true
if [ -d "$target_unpacked_subtree" ]; then
  mv "$target_unpacked_subtree" "$backup_unpack_dir"
fi
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  mv "$target_asar" "$backup_asar"
  mv "$temp_asar" "$target_asar"
fi
mv "$temp_unpack_root/dist-electron" "$target_unpacked_subtree"
if [ -d "$temp_unpack_root/dist" ]; then
  rm -rf "$target_unpacked_parent/dist"
  mv "$temp_unpack_root/dist" "$target_unpacked_parent/dist"
fi
if [ -d "$temp_unpack_root/__aglit_bundled_workspaces" ]; then
  rm -rf "$target_resources_dir/workspaces"
  mv "$temp_unpack_root/__aglit_bundled_workspaces" "$target_resources_dir/workspaces"
fi
if [ -d "$temp_unpack_root/__aglit_action_tools" ]; then
  rm -rf "$target_resources_dir/action-tools"
  mv "$temp_unpack_root/__aglit_action_tools" "$target_resources_dir/action-tools"
fi
if [ -d "$plain_runtime_parent" ]; then
  rm -rf "$plain_runtime_parent/dist-electron"
  cp -R "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron"
  if [ -d "$target_unpacked_parent/dist" ]; then
    rm -rf "$plain_runtime_parent/dist"
    cp -R "$target_unpacked_parent/dist" "$plain_runtime_parent/dist"
  fi
fi
fetched=0
mkdir -p "$temp_frameworks_dir"
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
    fetched=1
    break
  fi
done
if [ "$fetched" = "1" ]; then
  tar -xf "$temp_frameworks_tar" -C "$temp_frameworks_dir"
  mkdir -p "$target_frameworks_dir"
  existing_libvips="$(find "$target_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -print)"
  if [ -n "$existing_libvips" ]; then
    mkdir -p "$backup_frameworks_dir"
    while IFS= read -r dylib; do
      [ -n "$dylib" ] || continue
      mv "$dylib" "$backup_frameworks_dir/"
    done <<EOF
$existing_libvips
EOF
  fi
  find "$temp_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -exec mv {{}} "$target_frameworks_dir"/ \\;
fi
rm -f "$temp_unpack_tar"
rmdir "$temp_unpack_root" || true
rm -f "$temp_frameworks_tar"
rm -rf "$temp_frameworks_dir"
''',
        timeout=60 * 60,
    )
    return backup_asar, backup_unpack_dir, backup_frameworks_dir

def finalize_guest_asar_patch(vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir):
    tart_shell(
        vm_name,
        f'rm -f {q(backup_asar)}; rm -rf {q(backup_unpack_dir)} {q(backup_frameworks_dir)}',
        timeout=20,
    )

def rollback_guest_asar_patch(vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir):
    tart_shell(
        vm_name,
        f'''
set -e
target_asar={q(os.path.join(target_app, 'Contents', 'Resources', 'app.asar'))}
backup_asar={q(backup_asar)}
target_unpacked_subtree={q(os.path.join(target_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron'))}
backup_unpack_dir={q(backup_unpack_dir)}
target_frameworks_dir={q(os.path.join(target_app, 'Contents', 'Frameworks'))}
backup_frameworks_dir={q(backup_frameworks_dir)}
if [ -f "$backup_asar" ]; then
  rm -f "$target_asar"
  mv "$backup_asar" "$target_asar"
fi
if [ -d "$backup_unpack_dir" ]; then
  rm -rf "$target_unpacked_subtree"
  mv "$backup_unpack_dir" "$target_unpacked_subtree"
fi
if [ -d "$backup_frameworks_dir" ]; then
  mkdir -p "$target_frameworks_dir"
  find "$target_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -delete
  find "$backup_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -exec mv {{}} "$target_frameworks_dir"/ \\;
  rmdir "$backup_frameworks_dir" || true
fi
''',
        timeout=20,
    )

def smoke_check(vm_name, app_path, remote_port):
    tart_python(
        vm_name,
        [app_path, str(smoke_wait_seconds), str(remote_port)],
        smoke_script,
        timeout=smoke_wait_seconds + 15,
    )

def seed_remote_access_device(vm_name, device_id, device_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name],
        system_settings_seed_script,
        timeout=15,
    )

def seed_managed_trusted_apps(vm_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        trusted_apps_seed_script,
        timeout=15,
    )

def seed_guest_device_identity(vm_name, guest):
    identity = guest.get('deviceIdentity') or {}
    private_key_b64 = identity.get('privateKeyBase64') or ''
    if not private_key_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, private_key_b64],
        device_identity_seed_script,
        timeout=15,
    )

def seed_guest_device_identity(vm_name, guest):
    identity = guest.get('deviceIdentity') or {}
    private_key_b64 = identity.get('privateKeyBase64') or ''
    if not private_key_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, private_key_b64],
        device_identity_seed_script,
        timeout=15,
    )

def remove_guest_duplicate_apps(vm_name, target_app):
    home_duplicate = os.path.expanduser('~/Applications/Aglit AI.app')
    if os.path.normpath(home_duplicate) == os.path.normpath(target_app):
        return
    tart_shell(
        vm_name,
        f'''
set -e
duplicate_app={q(home_duplicate)}
target_app={q(target_app)}
if [ -d "$duplicate_app" ]; then
  pkill -f "$duplicate_app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
  backup="$duplicate_app.disabled-$(date +%Y%m%d-%H%M%S)"
  mv "$duplicate_app" "$backup"
  echo "Moved stale duplicate app to $backup"
fi
test -d "$target_app"
''',
        timeout=20,
    )

def assert_guest_managed_launch_agent(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=20,
    )

def install_guest_managed_launch_agent(vm_name, app_path, device_name, email_task_triggers_enabled):
    label = 'ai.aglit.desktop.managed'
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

app_path = os.environ['AGLIT_MANAGED_APP_PATH']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--enable-logging',
        '--v=1',
        '--aglit-managed-start-hidden',
    ],
    'WorkingDirectory': os.path.dirname(executable_path),
    'RunAtLoad': True,
    'KeepAlive': True,
    'EnvironmentVariables': {{
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '1',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
    }},
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}}
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
managed_app_path={q(app_path)}
seed_managed_tcc_db() {{
  tcc_db="$1"
  [ -f "$tcc_db" ] || return 0
  [ -w "$tcc_db" ] || return 0
  sqlite_bin="$(command -v sqlite3 || true)"
  [ -n "$sqlite_bin" ] || return 0
  app_exe="$managed_app_path/Contents/MacOS/Aglit AI"
  renderer_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
  gpu_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app/Contents/MacOS/Aglit AI Helper (GPU)"
  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
  for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServiceMicrophone kTCCServicePostEvent; do
    for client in ai.aglit.desktop ai.aglit.desktop.helper ai.aglit.desktop.helper.GPU ai.aglit.desktop.helper.Renderer; do
      "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,flags,last_modified) values ('$service','$client',0,2,4,1,0,cast(strftime('%s','now') as integer));" || true
    done
    for client in "$app_exe" "$renderer_exe" "$gpu_exe" "$screen_helper"; do
      [ -e "$client" ] || continue
      escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
      "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,flags,last_modified) values ('$service','$escaped_client',1,2,4,1,0,cast(strftime('%s','now') as integer));" || true
    done
  done
  for client in ai.aglit.desktop ai.aglit.desktop.helper ai.aglit.desktop.helper.GPU ai.aglit.desktop.helper.Renderer; do
    "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$client',0,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
  done
  for client in "$app_exe" "$renderer_exe" "$gpu_exe" "$screen_helper"; do
    [ -e "$client" ] || continue
    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
    "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',1,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
  done
}}
seed_managed_tcc_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" || true
seed_managed_tcc_db "/Library/Application Support/com.apple.TCC/TCC.db" || true
killall tccd >/dev/null 2>&1 || true
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
for attempt in 1 2 3 4 5; do
  if launch_agent_ready; then
    exit 0
  fi
  bootstrap_status=0
  bootstrap_output="$(launchctl bootstrap "gui/$uid" "$plist_path" 2>&1)" || bootstrap_status="$?"
  if [ "${{bootstrap_status:-0}}" != "0" ]; then
    printf '%s\n' "$bootstrap_output" >&2
    launchctl load -w "$plist_path" >/dev/null 2>&1 || true
  fi
  launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do
    if launch_agent_ready; then
      exit 0
    fi
    sleep 0.5
  done
done
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=20,
    )
    assert_guest_managed_launch_agent(vm_name)

def stop_guest_processes(vm_name, path_hint=None):
    commands = []
    if path_hint:
        commands.append(f'pkill -f {q(path_hint)} || true')
    commands.extend([
        "pkill -f 'Aglit AI' || true",
        "pkill -f 'chrome-native-host' || true",
        "pkill -f 'screen-capture-helper' || true",
    ])
    tart_shell(vm_name, 'set -e; ' + '; '.join(commands), timeout=20)

def open_guest_app(vm_name, app_path):
    tart_shell(
        vm_name,
        f'''
set -e
launchctl setenv AGLIT_SDK_XPC_ONLY 0
launchctl setenv AGLIT_MANAGED_DEVICE 1
launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 1
launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
open -n -a {q(app_path)} --args --aglit-managed-start-hidden
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app):
    rollback_command = f'''
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
rm -rf {q(stage_dir)}
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
fi
if [ -d {q(target_app)} ]; then
  uid="$(id -u)"
  label="ai.aglit.desktop.managed"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  launchctl setenv AGLIT_SDK_XPC_ONLY 0
  launchctl setenv AGLIT_MANAGED_DEVICE 1
  launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 1
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  if [ -f "$plist" ]; then
    launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  else
    open -na {q(target_app)} --args --aglit-managed-start-hidden || true
  fi
fi
'''
    try:
        tart_shell(vm_name, rollback_command, timeout=30)
    except Exception:
        return

build_http_payload()
http_server, http_port = start_http_payload_server()

results = []
try:
    for guest in guest_targets:
        vm_name = guest['vmName']
        device_id = guest['deviceId']
        device_name = guest['deviceName']
        email_task_triggers_enabled = bool(guest.get('emailTaskTriggersEnabled'))
        remote_port = int(guest['remotePort'])
        slug = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name or device_id or 'guest')
        stage_dir = os.path.join(deploy_root, f'{deploy_id}-{slug}.stage')
        stage_app = os.path.join(stage_dir, 'Aglit AI.app')
        backup_app = os.path.join(deploy_root, 'backups', f'Aglit AI-{deploy_id}-{slug}.app')
        asar_backup = None
        unpack_backup = None
        frameworks_backup = None
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        try:
            seed_remote_access_device(vm_name, device_id, device_name)
            seed_guest_device_identity(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            remove_guest_duplicate_apps(vm_name, target_app)
            free_kib = guest_free_kib(vm_name)
            use_asar_patch = delta_js_only or free_kib < (6 * 1024 * 1024)
            if use_asar_patch:
                if delta_unpacked_runtime_only:
                    reason = 'requested unpacked runtime delta mode'
                    print(f'{reason}; using in-place unpacked runtime patch path')
                else:
                    reason = 'requested JS delta mode' if delta_js_only else f'guest free space is low ({free_kib} KiB)'
                    print(f'{reason}; using in-place app.asar/runtime patch path')
                asar_backup, unpack_backup, frameworks_backup = patch_guest_asar_in_place(vm_name, http_port, deploy_id)
                install_guest_managed_launch_agent(
                    vm_name,
                    target_app,
                    device_name,
                    email_task_triggers_enabled,
                )
                smoke_check(vm_name, target_app, remote_port)
                finalize_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
            else:
                tart_shell(
                    vm_name,
                    f'''
set -e
mkdir -p {q(deploy_root)}/backups
rm -rf {q(stage_dir)}
mkdir -p {q(stage_dir)}
''',
                    timeout=30,
                )
                sync_host_app_to_guest(vm_name, stage_dir, http_port)
                if sign_staged_app:
                    tart_shell(
                        vm_name,
                        f'codesign --force --deep --sign {q(sign_identity)} {q(stage_app)} && codesign --verify --deep --strict {q(stage_app)}',
                        timeout=GUEST_SIGN_TIMEOUT_SECONDS,
                    )

                stop_guest_processes(vm_name)
                open_guest_app(vm_name, stage_app)
                smoke_check(vm_name, stage_app, remote_port)
                stop_guest_processes(vm_name, f'{stage_app}/Contents/MacOS/Aglit AI')

                tart_shell(
                    vm_name,
                    f'''
set -e
rm -rf {q(backup_app)}
if [ -d {q(target_app)} ]; then
  mv {q(target_app)} {q(backup_app)}
fi
mv {q(stage_app)} {q(target_app)}
rmdir {q(stage_dir)} || true
''',
                    timeout=30,
                )
                install_guest_managed_launch_agent(
                    vm_name,
                    target_app,
                    device_name,
                    email_task_triggers_enabled,
                )
                smoke_check(vm_name, target_app, remote_port)
                tart_shell(
                    vm_name,
                    f'rm -rf {q(backup_app)}',
                    timeout=20,
                )
            elapsed_ms = int((time.time() - started_at) * 1000)
            print(f'guest deploy succeeded in {elapsed_ms / 1000:.1f}s')
            results.append({
                'deviceId': device_id,
                'deviceName': device_name,
                'vmName': vm_name,
                'elapsedMs': elapsed_ms,
            })
        except Exception as exc:
            if asar_backup:
                try:
                    rollback_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
                except Exception:
                    pass
            rollback_guest(vm_name, stage_dir, backup_app)
            raise SystemExit(
                f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
            ) from exc
finally:
    try:
        http_server.terminate()
        http_server.wait(timeout=5)
    except Exception:
        pass

print(json.dumps({'results': results}, indent=2))
PY
else
  ssh "$TAILSCALE_HOST" "$remote_env_cmd" <<'PY'
import base64
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import time

deploy_root = os.environ['HOST_FANOUT_DEPLOY_ROOT']
deploy_id = os.environ['HOST_FANOUT_DEPLOY_ID']
host_payload_root = os.environ['HOST_FANOUT_PAYLOAD_ROOT']
host_payload_name = os.environ['HOST_FANOUT_PAYLOAD_NAME']
target_app = os.environ['HOST_FANOUT_TARGET_APP']
smoke_wait_seconds = int(os.environ['HOST_FANOUT_SMOKE_WAIT_SECONDS'])
guest_targets = json.loads(base64.b64decode(os.environ['HOST_FANOUT_GUEST_TARGETS_B64']).decode('utf-8'))
sign_staged_app = os.environ['HOST_FANOUT_SIGN_STAGED_APP'] == '1'
sign_identity = os.environ['HOST_FANOUT_SIGN_IDENTITY']
delta_js_only = os.environ.get('HOST_FANOUT_DELTA_JS_ONLY') == '1'
delta_unpacked_runtime_only = os.environ.get('HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY') == '1'
vm_display = os.environ.get('HOST_FANOUT_VM_DISPLAY', '1280x800px').strip()
vm_cpu_count = os.environ.get('HOST_FANOUT_VM_CPU_COUNT', '6').strip()
vm_disk_size_gb = os.environ.get('HOST_FANOUT_VM_DISK_SIZE_GB', '200').strip()
http_payload_dir = os.path.join(deploy_root, deploy_id, 'http-payload')
http_archive_name = 'Aglit-AI.app.tar'
http_archive_path = os.path.join(http_payload_dir, http_archive_name)
http_unpack_archive_name = 'dist-electron-unpacked.tar'
http_unpack_archive_path = os.path.join(http_payload_dir, http_unpack_archive_name)
http_frameworks_archive_name = 'frameworks-libvips.tar'
http_frameworks_archive_path = os.path.join(http_payload_dir, http_frameworks_archive_name)
http_gateway_candidates = ['192.168.64.1', '192.168.64.2']
GUEST_SIGN_TIMEOUT_SECONDS = 900

def sync_vm_guest_time(vm_name):
    host_epoch = int(time.time())
    tart_shell(
        vm_name,
        f'''
set -e
target="$(date -u -r {host_epoch} '+%m%d%H%M%Y.%S')"
sudo -n date -u "$target" >/dev/null 2>&1 || true
sudo -n systemsetup -setusingnetworktime on >/dev/null 2>&1 || true
sudo -n systemsetup -setnetworktimeserver time.apple.com >/dev/null 2>&1 || true
sudo -n sntp -sS time.apple.com >/dev/null 2>&1 || true
''',
        timeout=20,
    )

smoke_script = r'''
import json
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
proc_pattern = f"{app_path}/Contents/MacOS/Aglit AI"

def has_process():
    result = subprocess.run(
        ["pgrep", "-f", proc_pattern],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0

def check_health():
    req = urllib.request.Request(f"http://127.0.0.1:{health_port}/health")
    with urllib.request.urlopen(req, timeout=3) as response:
        body = response.read().decode()
        data = json.loads(body)
        if response.status != 200 or data.get("status") != "ok":
            raise RuntimeError(f"health unexpected: status={response.status} body={body[:200]!r}")

def check_auth():
    auth_paths = [
        "/remote-access/workspaces/api/auth",
        "/remote-access/api/auth",
    ]
    last_status = None
    last_body = ""
    for auth_path in auth_paths:
        url = (
            f"http://127.0.0.1:{remote_port}{auth_path}"
            "?workspaceId=probe&deviceId=probe-device&mode=chat"
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                body = response.read().decode()
                status = response.status
        except urllib.error.HTTPError as error:
            body = error.read().decode()
            status = error.code
        json.loads(body)
        if status in (200, 401, 403):
            return
        last_status = status
        last_body = body
    raise RuntimeError(f"auth unexpected: status={last_status} body={last_body[:200]!r}")

last_error = "unknown"
while time.time() - start < timeout_s:
    if not has_process():
        last_error = "app process not running"
        time.sleep(1)
        continue
    try:
        check_health()
        check_auth()
        time.sleep(2)
        if not has_process():
            raise RuntimeError("app process exited after initial health check")
        check_health()
        check_auth()
        print("remote smoke check passed (stable)")
        sys.exit(0)
    except Exception as exc:
        last_error = str(exc)
        time.sleep(1)

raise SystemExit(f"remote smoke check failed after {timeout_s}s: {last_error}")
'''.encode('utf-8')

system_settings_seed_script = r'''
import json
import os
import sys

app_support_name = sys.argv[1]
device_id = sys.argv[2]
device_name = sys.argv[3]

settings_dir = os.path.expanduser(os.path.join('~/Library/Application Support', app_support_name))
settings_path = os.path.join(settings_dir, 'system-settings.json')
os.makedirs(settings_dir, exist_ok=True)

payload = {}
if os.path.exists(settings_path):
    try:
        with open(settings_path, 'r', encoding='utf-8') as handle:
            payload = json.load(handle)
    except Exception:
        payload = {}

if not isinstance(payload, dict):
    payload = {}

settings = payload.get('settings')
if not isinstance(settings, dict):
    settings = {}

settings.pop('remoteAccessDeviceId', None)
settings.pop('runInVirtualMachine', None)
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['managedStartHidden'] = True
provider_settings = settings.get('providerSettings')
if not isinstance(provider_settings, dict):
    provider_settings = {}
provider_settings.update({
    'chatProvider': 'aglit',
    'chatModel': 'smart-auto',
    'visionProvider': 'aglit',
    'visionModel': 'smart-auto',
})
settings['providerSettings'] = provider_settings
payload['settings'] = settings

with open(settings_path, 'w', encoding='utf-8') as handle:
    json.dump(payload, handle, indent=2)
    handle.write('\n')
'''.encode('utf-8')

trusted_apps_seed_script = r'''
import json
import os
import sys

app_support_name = sys.argv[1]

security_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'security')
)
trusted_apps_path = os.path.join(security_dir, 'trusted-apps.json')
chrome_native_host_path = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'chrome-native-host', 'chrome-native-host.sh')
)
chrome_app_path = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
os.makedirs(security_dir, exist_ok=True)

payload = {'version': 1, 'apps': []}
if os.path.exists(trusted_apps_path):
    try:
        with open(trusted_apps_path, 'r', encoding='utf-8') as handle:
            existing = json.load(handle)
        if isinstance(existing, dict):
            payload = existing
    except Exception:
        payload = {'version': 1, 'apps': []}

apps = payload.get('apps')
if not isinstance(apps, list):
    apps = []

required_entries = [
    {
        'bundleId': 'com.google.Chrome',
        'teamId': 'EQHXZ8M8AV',
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
    {
        'bundleId': 'Unknown',
        'teamId': 'Unknown',
        'executablePath': chrome_app_path,
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
    {
        'bundleId': 'Unknown',
        'teamId': 'Unknown',
        'executablePath': chrome_native_host_path,
        'addedAt': '2026-05-06T06:10:00.000Z',
    },
]

for required in required_entries:
    exists = any(
        isinstance(entry, dict)
        and (
            (
                required.get('executablePath')
                and entry.get('executablePath') == required.get('executablePath')
            )
            or (
                entry.get('bundleId') == required['bundleId']
                and entry.get('teamId') == required['teamId']
            )
        )
        for entry in apps
    )
    if not exists:
        apps.append(required)

payload['version'] = 1
payload['apps'] = apps

with open(trusted_apps_path, 'w', encoding='utf-8') as handle:
    json.dump(payload, handle, indent=2)
    handle.write('\n')
'''.encode('utf-8')

device_identity_seed_script = r'''
import base64
import os
import stat
import sys

app_support_name = sys.argv[1]
private_key_b64 = sys.argv[2]

if not private_key_b64:
    raise SystemExit(0)

private_key_pem = base64.b64decode(private_key_b64.encode('utf-8')).decode('utf-8')
app_support_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name)
)
os.makedirs(app_support_dir, exist_ok=True)
key_path = os.path.join(app_support_dir, 'app-rsa-key.pem')
with open(key_path, 'w', encoding='utf-8') as handle:
    handle.write(private_key_pem)
os.chmod(key_path, stat.S_IRUSR | stat.S_IWUSR)
'''.encode('utf-8')

managed_launch_agent_seed_script = r'''
import os
import plistlib
import sys

app_path = sys.argv[1]
device_name = sys.argv[2]

label = 'ai.aglit.desktop.managed'
home = os.path.expanduser('~')
launch_agents_dir = os.path.join(home, 'Library', 'LaunchAgents')
log_dir = os.path.join(home, 'Library', 'Logs', 'Aglit AI')
os.makedirs(launch_agents_dir, exist_ok=True)
os.makedirs(log_dir, exist_ok=True)

executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
plist_path = os.path.join(launch_agents_dir, f'{label}.plist')
payload = {
    'Label': label,
    'ProgramArguments': [
        executable_path,
        '--enable-logging',
        '--v=1',
        '--aglit-managed-start-hidden',
    ],
    'WorkingDirectory': os.path.dirname(executable_path),
    'RunAtLoad': True,
    'KeepAlive': True,
    'EnvironmentVariables': {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '1',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
    },
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}

with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)

print(plist_path)
'''.encode('utf-8')

def find_tart_binary():
    candidates = [
        shutil.which('tart'),
        os.path.expanduser('~/.local/bin/tart'),
        os.path.expanduser('~/.local/opt/tart.app/Contents/MacOS/tart'),
        '/opt/homebrew/bin/tart',
        '/usr/local/bin/tart',
    ]
    for candidate in candidates:
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError('Tart is not installed on the managed host or is not on PATH.')

tart = find_tart_binary()

def run(cmd, *, input_bytes=None, timeout=None, check=True):
    result = subprocess.run(
        cmd,
        input=input_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if check and result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in cmd)
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[:400]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command}\nstdout={stdout_text}\nstderr={stderr_text}"
        )
    return result

def q(value):
    return shlex.quote(value)

def tart_get(vm_name):
    result = run([tart, 'get', vm_name, '--format', 'json'])
    return json.loads(result.stdout.decode('utf-8'))

def wait_until_vm_stopped(vm_name, timeout_s=60):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is not True:
            return
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to stop.')

def ensure_vm_display(vm_name):
    if not vm_display:
        return
    info = tart_get(vm_name)
    if str(info.get('Display') or '').strip().lower() == vm_display.lower():
        return
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--display', vm_display], timeout=60)

def ensure_vm_cpu_count(vm_name):
    if not vm_cpu_count:
        return
    try:
        target_cpu = int(vm_cpu_count)
    except ValueError as exc:
        raise RuntimeError(f'invalid managed Mac CPU count: {vm_cpu_count!r}') from exc
    if target_cpu <= 0:
        return
    info = tart_get(vm_name)
    if int(info.get('CPU') or 0) == target_cpu:
        return
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--cpu', str(target_cpu)], timeout=60)

def ensure_vm_disk_size(vm_name):
    if not vm_disk_size_gb:
        return
    try:
        target_gb = int(vm_disk_size_gb)
    except ValueError as exc:
        raise RuntimeError(f'invalid managed Mac disk size: {vm_disk_size_gb!r}') from exc
    if target_gb <= 0:
        return
    info = tart_get(vm_name)
    if info.get('Running') is True:
        run([tart, 'stop', vm_name], timeout=60)
        wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--disk-size', str(target_gb)], timeout=5 * 60)

def ensure_vm_guest_never_suspends(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
container_ref="$(diskutil info / 2>/dev/null | awk -F: '/APFS Container Reference/ {gsub(/^[ \t]+/, "", $2); print $2; exit}')"
if [ -n "$container_ref" ]; then
  sudo diskutil apfs resizeContainer "$container_ref" 0 >/dev/null 2>&1 || true
fi
if command -v pmset >/dev/null 2>&1; then
  sudo pmset -a sleep 0 disksleep 0 displaysleep 0 powernap 0 standby 0 autopoweroff 0 hibernatemode 0 >/dev/null 2>&1 || true
fi
label="ai.aglit.desktop.keepawake"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs/Aglit AI"
cat > "$plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.aglit.desktop.keepawake</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-dimsu</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/aglit-keepawake.out.log</string>
  <key>StandardErrorPath</key><string>/tmp/aglit-keepawake.err.log</string>
</dict>
</plist>
PLIST
uid="$(id -u)"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$uid" "$plist" || launchctl load -w "$plist" || true
launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
''',
        timeout=20,
    )

def reserve_tcp_port():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(('0.0.0.0', 0))
    port = sock.getsockname()[1]
    sock.close()
    return port

def resolve_host_runtime_root():
    resources_root = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
    )
    for candidate in (
        os.path.join(resources_root, 'app.asar.unpacked'),
        os.path.join(resources_root, 'app'),
    ):
        if os.path.isdir(os.path.join(candidate, 'dist-electron')):
            return candidate
    raise RuntimeError(
        'managed host payload is missing dist-electron under Contents/Resources/app.asar.unpacked or Contents/Resources/app'
    )

def build_http_payload():
    os.makedirs(http_payload_dir, exist_ok=True)
    http_bundle_link = os.path.join(http_payload_dir, host_payload_name)
    if os.path.lexists(http_bundle_link):
        if os.path.isdir(http_bundle_link) and not os.path.islink(http_bundle_link):
            shutil.rmtree(http_bundle_link)
        else:
            os.remove(http_bundle_link)
    os.symlink(os.path.join(host_payload_root, host_payload_name), http_bundle_link)
    if os.path.exists(http_unpack_archive_path):
        os.remove(http_unpack_archive_path)
    host_runtime_root = resolve_host_runtime_root()
    runtime_entries = ['dist-electron']
    if os.path.isdir(os.path.join(host_runtime_root, 'dist')):
        runtime_entries.append('dist')
    bundled_workspaces = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'workspaces',
    )
    temp_workspace_entry = os.path.join(host_runtime_root, '__aglit_bundled_workspaces')
    if os.path.isdir(bundled_workspaces):
        if os.path.exists(temp_workspace_entry):
            shutil.rmtree(temp_workspace_entry)
        shutil.copytree(bundled_workspaces, temp_workspace_entry)
        runtime_entries.append('__aglit_bundled_workspaces')
    bundled_action_tools = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'action-tools',
    )
    temp_action_tools_entry = os.path.join(host_runtime_root, '__aglit_action_tools')
    if os.path.isdir(bundled_action_tools):
        if os.path.exists(temp_action_tools_entry):
            shutil.rmtree(temp_action_tools_entry)
        shutil.copytree(bundled_action_tools, temp_action_tools_entry)
        runtime_entries.append('__aglit_action_tools')
    run(
        [
            'tar',
            '-cf',
            http_unpack_archive_path,
            '-C',
            host_runtime_root,
            *runtime_entries,
        ],
        timeout=60 * 60,
    )
    if os.path.isdir(temp_workspace_entry):
        shutil.rmtree(temp_workspace_entry)
    if os.path.isdir(temp_action_tools_entry):
        shutil.rmtree(temp_action_tools_entry)
    if os.path.exists(http_frameworks_archive_path):
        os.remove(http_frameworks_archive_path)
    frameworks_dir = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Frameworks',
    )
    framework_dylibs = sorted(
        entry
        for entry in os.listdir(frameworks_dir)
        if entry.startswith('libvips-cpp') and entry.endswith('.dylib')
    ) if os.path.isdir(frameworks_dir) else []
    if framework_dylibs:
        run(
            ['tar', '-cf', http_frameworks_archive_path, '-C', frameworks_dir, *framework_dylibs],
            timeout=60 * 60,
        )
    if delta_js_only:
        if os.path.exists(http_archive_path):
            os.remove(http_archive_path)
        return
    if os.path.exists(http_archive_path):
        os.remove(http_archive_path)
    run(
        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
        timeout=60 * 60,
    )

def start_http_payload_server():
    port = reserve_tcp_port()
    server = subprocess.Popen(
        [sys.executable, '-m', 'http.server', str(port), '--bind', '0.0.0.0'],
        cwd=http_payload_dir,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 10
    while time.time() < deadline:
        if server.poll() is not None:
            raise RuntimeError('local HTTP payload server exited before becoming ready')
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            probe.settimeout(0.5)
            probe.connect(('127.0.0.1', port))
            return server, port
        except OSError:
            time.sleep(0.2)
        finally:
            probe.close()
    try:
        server.terminate()
    except Exception:
        pass
    raise RuntimeError('timed out waiting for local HTTP payload server to become ready')

def ensure_vm_running(vm_name):
    ensure_vm_display(vm_name)
    ensure_vm_cpu_count(vm_name)
    ensure_vm_disk_size(vm_name)
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            return
        except Exception:
            run([tart, 'stop', vm_name], timeout=60)
            wait_until_vm_stopped(vm_name)
    subprocess.Popen(
        [tart, 'run', vm_name],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 60
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is True:
            break
        time.sleep(2)
    else:
        raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to start.')
    ready_deadline = time.time() + 180
    last_error = 'guest agent not ready'
    while time.time() < ready_deadline:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            sync_vm_guest_time(vm_name)
            ensure_vm_guest_never_suspends(vm_name)
            return
        except Exception as exc:
            last_error = str(exc)
            time.sleep(2)
    raise RuntimeError(
        f'Timed out waiting for Tart guest agent in "{vm_name}" to become ready: {last_error}'
    )

def tart_shell(vm_name, shell_command, *, timeout=None, input_bytes=None, check=True):
    return run(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', shell_command],
        input_bytes=input_bytes,
        timeout=timeout,
        check=check,
    )

def guest_path_exists(vm_name, path):
    return tart_shell(vm_name, f'test -e {q(path)}', timeout=20, check=False).returncode == 0

def tart_python(vm_name, argv, script_bytes, *, timeout=None):
    return run(
        [tart, 'exec', vm_name, 'python3', '-', *argv],
        input_bytes=script_bytes,
        timeout=timeout,
    )

def sync_host_app_to_guest(vm_name, guest_stage_dir, http_port):
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    host_candidates = ' '.join(http_gateway_candidates)
    tart_shell(
        vm_name,
        f'''
set -e
guest_stage_dir={q(guest_stage_dir)}
guest_stage_app={q(guest_stage_app)}
archive_name={q(http_archive_name)}
http_port={q(str(http_port))}
mkdir -p "$guest_stage_dir"
rm -rf "$guest_stage_app"
fetched=0
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/$archive_name" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/$archive_name" | tar -xf - -C "$guest_stage_dir"
    fetched=1
    break
  fi
done
if [ "$fetched" != "1" ]; then
  echo "failed to fetch payload archive from managed host" >&2
  exit 1
fi
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
        timeout=60 * 60,
    )

def guest_free_kib(vm_name):
    result = tart_shell(
        vm_name,
        "df -Pk /Applications | tail -1 | awk '{print $4}'",
        timeout=15,
    )
    value = result.stdout.decode('utf-8').strip()
    return int(value or '0')

def patch_guest_asar_in_place(vm_name, http_port, deploy_id):
    host_candidates = ' '.join(http_gateway_candidates)
    bundle_url_path = host_payload_name.replace(' ', '%20')
    target_asar = os.path.join(target_app, 'Contents', 'Resources', 'app.asar')
    temp_asar = f'{target_asar}.incoming-{deploy_id}'
    backup_asar = f'{target_asar}.bak-{deploy_id}'
    target_unpacked_parent = os.path.join(target_app, 'Contents', 'Resources', 'app.asar.unpacked')
    target_resources_dir = os.path.join(target_app, 'Contents', 'Resources')
    plain_runtime_parent = os.path.join(target_app, 'Contents', 'Resources', 'app')
    target_unpacked_subtree = os.path.join(target_unpacked_parent, 'dist-electron')
    temp_unpack_root = f'{target_unpacked_parent}.incoming-{deploy_id}'
    backup_unpack_dir = f'{target_unpacked_subtree}.bak-{deploy_id}'
    temp_unpack_tar = f'{target_unpacked_subtree}.incoming-{deploy_id}.tar'
    target_frameworks_dir = os.path.join(target_app, 'Contents', 'Frameworks')
    backup_frameworks_dir = f'{target_frameworks_dir}.libvips-bak-{deploy_id}'
    temp_frameworks_dir = f'{target_frameworks_dir}.incoming-{deploy_id}'
    temp_frameworks_tar = f'{target_frameworks_dir}.incoming-{deploy_id}.tar'
    tart_shell(
        vm_name,
        f'''
set -e
target_asar={q(target_asar)}
target_app_path={q(target_app)}
temp_asar={q(temp_asar)}
backup_asar={q(backup_asar)}
target_unpacked_parent={q(target_unpacked_parent)}
target_resources_dir={q(target_resources_dir)}
target_unpacked_subtree={q(target_unpacked_subtree)}
plain_runtime_parent={q(plain_runtime_parent)}
temp_unpack_root={q(temp_unpack_root)}
backup_unpack_dir={q(backup_unpack_dir)}
temp_unpack_tar={q(temp_unpack_tar)}
target_frameworks_dir={q(target_frameworks_dir)}
backup_frameworks_dir={q(backup_frameworks_dir)}
temp_frameworks_dir={q(temp_frameworks_dir)}
temp_frameworks_tar={q(temp_frameworks_tar)}
http_port={q(str(http_port))}
fetched=0
rm -f "$temp_asar"
rm -f "$backup_asar"
rm -f "$temp_unpack_tar"
rm -f "$temp_frameworks_tar"
rm -rf "$temp_unpack_root" "$backup_unpack_dir" "$backup_frameworks_dir" "$temp_frameworks_dir"
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  for host_ip in {host_candidates}; do
    if curl -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
      fetched=1
      break
    fi
  done
  if [ "$fetched" != "1" ]; then
    echo "failed to fetch app.asar from managed host" >&2
    exit 1
  fi
  test -f "$temp_asar"
fi
fetched=0
mkdir -p "$temp_unpack_root" "$target_unpacked_parent"
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
    fetched=1
    break
  fi
done
if [ "$fetched" != "1" ]; then
  echo "failed to fetch dist-electron unpacked archive from managed host" >&2
  exit 1
fi
tar -xf "$temp_unpack_tar" -C "$temp_unpack_root"
test -d "$temp_unpack_root/dist-electron"
pkill -f "$target_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
pkill -f 'Aglit AI' >/dev/null 2>&1 || true
pkill -f 'chrome-native-host' >/dev/null 2>&1 || true
pkill -f 'screen-capture-helper' >/dev/null 2>&1 || true
if [ -d "$target_unpacked_subtree" ]; then
  mv "$target_unpacked_subtree" "$backup_unpack_dir"
fi
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  mv "$target_asar" "$backup_asar"
  mv "$temp_asar" "$target_asar"
fi
mv "$temp_unpack_root/dist-electron" "$target_unpacked_subtree"
if [ -d "$temp_unpack_root/dist" ]; then
  rm -rf "$target_unpacked_parent/dist"
  mv "$temp_unpack_root/dist" "$target_unpacked_parent/dist"
fi
if [ -d "$temp_unpack_root/__aglit_bundled_workspaces" ]; then
  rm -rf "$target_resources_dir/workspaces"
  mv "$temp_unpack_root/__aglit_bundled_workspaces" "$target_resources_dir/workspaces"
fi
if [ -d "$temp_unpack_root/__aglit_action_tools" ]; then
  rm -rf "$target_resources_dir/action-tools"
  mv "$temp_unpack_root/__aglit_action_tools" "$target_resources_dir/action-tools"
fi
if [ -d "$plain_runtime_parent" ]; then
  rm -rf "$plain_runtime_parent/dist-electron"
  cp -R "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron"
  if [ -d "$target_unpacked_parent/dist" ]; then
    rm -rf "$plain_runtime_parent/dist"
    cp -R "$target_unpacked_parent/dist" "$plain_runtime_parent/dist"
  fi
fi
fetched=0
mkdir -p "$temp_frameworks_dir"
for host_ip in {host_candidates}; do
  if curl -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
    fetched=1
    break
  fi
done
if [ "$fetched" = "1" ]; then
  tar -xf "$temp_frameworks_tar" -C "$temp_frameworks_dir"
  mkdir -p "$target_frameworks_dir"
  existing_libvips="$(find "$target_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -print)"
  if [ -n "$existing_libvips" ]; then
    mkdir -p "$backup_frameworks_dir"
    while IFS= read -r dylib; do
      [ -n "$dylib" ] || continue
      mv "$dylib" "$backup_frameworks_dir/"
    done <<EOF
$existing_libvips
EOF
  fi
  find "$temp_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -exec mv {{}} "$target_frameworks_dir"/ \\;
fi
rm -f "$temp_unpack_tar"
rmdir "$temp_unpack_root" || true
rm -f "$temp_frameworks_tar"
rm -rf "$temp_frameworks_dir"
''',
        timeout=60 * 60,
    )
    return backup_asar, backup_unpack_dir, backup_frameworks_dir

def finalize_guest_asar_patch(vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir):
    tart_shell(
        vm_name,
        f'rm -f {q(backup_asar)}; rm -rf {q(backup_unpack_dir)} {q(backup_frameworks_dir)}',
        timeout=20,
    )

def rollback_guest_asar_patch(vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir):
    tart_shell(
        vm_name,
        f'''
set -e
target_asar={q(os.path.join(target_app, 'Contents', 'Resources', 'app.asar'))}
backup_asar={q(backup_asar)}
target_unpacked_subtree={q(os.path.join(target_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron'))}
backup_unpack_dir={q(backup_unpack_dir)}
target_frameworks_dir={q(os.path.join(target_app, 'Contents', 'Frameworks'))}
backup_frameworks_dir={q(backup_frameworks_dir)}
if [ -f "$backup_asar" ]; then
  rm -f "$target_asar"
  mv "$backup_asar" "$target_asar"
fi
if [ -d "$backup_unpack_dir" ]; then
  rm -rf "$target_unpacked_subtree"
  mv "$backup_unpack_dir" "$target_unpacked_subtree"
fi
if [ -d "$backup_frameworks_dir" ]; then
  mkdir -p "$target_frameworks_dir"
  find "$target_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -delete
  find "$backup_frameworks_dir" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' -exec mv {{}} "$target_frameworks_dir"/ \\;
  rmdir "$backup_frameworks_dir" || true
fi
''',
        timeout=20,
    )

def smoke_check(vm_name, app_path, remote_port):
    tart_python(
        vm_name,
        [app_path, str(smoke_wait_seconds), str(remote_port)],
        smoke_script,
        timeout=smoke_wait_seconds + 15,
    )

def seed_remote_access_device(vm_name, device_id, device_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name],
        system_settings_seed_script,
        timeout=15,
    )

def seed_managed_trusted_apps(vm_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        trusted_apps_seed_script,
        timeout=15,
    )

def seed_guest_device_identity(vm_name, guest):
    identity = guest.get('deviceIdentity') or {}
    private_key_b64 = identity.get('privateKeyBase64') or ''
    if not private_key_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, private_key_b64],
        device_identity_seed_script,
        timeout=15,
    )

def remove_guest_duplicate_apps(vm_name, target_app):
    home_duplicate = os.path.expanduser('~/Applications/Aglit AI.app')
    if os.path.normpath(home_duplicate) == os.path.normpath(target_app):
        return
    tart_shell(
        vm_name,
        f'''
set -e
duplicate_app={q(home_duplicate)}
target_app={q(target_app)}
if [ -d "$duplicate_app" ]; then
  pkill -f "$duplicate_app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
  backup="$duplicate_app.disabled-$(date +%Y%m%d-%H%M%S)"
  mv "$duplicate_app" "$backup"
  echo "Moved stale duplicate app to $backup"
fi
test -d "$target_app"
''',
        timeout=20,
    )

def assert_guest_managed_launch_agent(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=20,
    )

def install_guest_managed_launch_agent(vm_name, app_path, device_name, email_task_triggers_enabled):
    label = 'ai.aglit.desktop.managed'
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

app_path = os.environ['AGLIT_MANAGED_APP_PATH']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--enable-logging',
        '--v=1',
        '--aglit-managed-start-hidden',
    ],
    'WorkingDirectory': os.path.dirname(executable_path),
    'RunAtLoad': True,
    'KeepAlive': True,
    'EnvironmentVariables': {{
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '1',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
    }},
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}}
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
managed_app_path={q(app_path)}
seed_managed_tcc_db() {{
  tcc_db="$1"
  [ -f "$tcc_db" ] || return 0
  [ -w "$tcc_db" ] || return 0
  sqlite_bin="$(command -v sqlite3 || true)"
  [ -n "$sqlite_bin" ] || return 0
  app_exe="$managed_app_path/Contents/MacOS/Aglit AI"
  renderer_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
  gpu_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app/Contents/MacOS/Aglit AI Helper (GPU)"
  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
  for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServiceMicrophone kTCCServicePostEvent; do
    for client in ai.aglit.desktop ai.aglit.desktop.helper ai.aglit.desktop.helper.GPU ai.aglit.desktop.helper.Renderer; do
      "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,flags,last_modified) values ('$service','$client',0,2,4,1,0,cast(strftime('%s','now') as integer));" || true
    done
    for client in "$app_exe" "$renderer_exe" "$gpu_exe" "$screen_helper"; do
      [ -e "$client" ] || continue
      escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
      "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,flags,last_modified) values ('$service','$escaped_client',1,2,4,1,0,cast(strftime('%s','now') as integer));" || true
    done
  done
  for client in ai.aglit.desktop ai.aglit.desktop.helper ai.aglit.desktop.helper.GPU ai.aglit.desktop.helper.Renderer; do
    "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$client',0,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
  done
  for client in "$app_exe" "$renderer_exe" "$gpu_exe" "$screen_helper"; do
    [ -e "$client" ] || continue
    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
    "$sqlite_bin" "$tcc_db" "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',1,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
  done
}}
seed_managed_tcc_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" || true
seed_managed_tcc_db "/Library/Application Support/com.apple.TCC/TCC.db" || true
killall tccd >/dev/null 2>&1 || true
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
for attempt in 1 2 3 4 5; do
  if launch_agent_ready; then
    exit 0
  fi
  bootstrap_status=0
  bootstrap_output="$(launchctl bootstrap "gui/$uid" "$plist_path" 2>&1)" || bootstrap_status="$?"
  if [ "${{bootstrap_status:-0}}" != "0" ]; then
    printf '%s\n' "$bootstrap_output" >&2
    launchctl load -w "$plist_path" >/dev/null 2>&1 || true
  fi
  launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do
    if launch_agent_ready; then
      exit 0
    fi
    sleep 0.5
  done
done
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=20,
    )
    assert_guest_managed_launch_agent(vm_name)

def stop_guest_processes(vm_name, path_hint=None):
    commands = []
    if path_hint:
        commands.append(f'pkill -f {q(path_hint)} || true')
    commands.extend([
        "pkill -f 'Aglit AI' || true",
        "pkill -f 'chrome-native-host' || true",
        "pkill -f 'screen-capture-helper' || true",
    ])
    tart_shell(vm_name, 'set -e; ' + '; '.join(commands), timeout=20)

def open_guest_app(vm_name, app_path):
    tart_shell(
        vm_name,
        f'''
set -e
launchctl setenv AGLIT_SDK_XPC_ONLY 0
launchctl setenv AGLIT_MANAGED_DEVICE 1
launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 1
launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
open -n -a {q(app_path)} --args --aglit-managed-start-hidden
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app):
    rollback_command = f'''
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
rm -rf {q(stage_dir)}
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
fi
if [ -d {q(target_app)} ]; then
  uid="$(id -u)"
  label="ai.aglit.desktop.managed"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  launchctl setenv AGLIT_SDK_XPC_ONLY 0
  launchctl setenv AGLIT_MANAGED_DEVICE 1
  launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 1
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  if [ -f "$plist" ]; then
    launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  else
    open -na {q(target_app)} --args --aglit-managed-start-hidden || true
  fi
fi
'''
    try:
        tart_shell(vm_name, rollback_command, timeout=30)
    except Exception:
        return

build_http_payload()
http_server, http_port = start_http_payload_server()

results = []
try:
    for guest in guest_targets:
        vm_name = guest['vmName']
        device_id = guest['deviceId']
        device_name = guest['deviceName']
        email_task_triggers_enabled = bool(guest.get('emailTaskTriggersEnabled'))
        remote_port = int(guest['remotePort'])
        slug = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name or device_id or 'guest')
        stage_dir = os.path.join(deploy_root, f'{deploy_id}-{slug}.stage')
        stage_app = os.path.join(stage_dir, 'Aglit AI.app')
        backup_app = os.path.join(deploy_root, 'backups', f'Aglit AI-{deploy_id}-{slug}.app')
        asar_backup = None
        unpack_backup = None
        frameworks_backup = None
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        try:
            seed_remote_access_device(vm_name, device_id, device_name)
            seed_guest_device_identity(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            remove_guest_duplicate_apps(vm_name, target_app)
            free_kib = guest_free_kib(vm_name)
            use_asar_patch = delta_js_only or free_kib < (6 * 1024 * 1024)
            if use_asar_patch:
                if delta_unpacked_runtime_only:
                    reason = 'requested unpacked runtime delta mode'
                    print(f'{reason}; using in-place unpacked runtime patch path')
                else:
                    reason = 'requested JS delta mode' if delta_js_only else f'guest free space is low ({free_kib} KiB)'
                    print(f'{reason}; using in-place app.asar/runtime patch path')
                asar_backup, unpack_backup, frameworks_backup = patch_guest_asar_in_place(vm_name, http_port, deploy_id)
                install_guest_managed_launch_agent(
                    vm_name,
                    target_app,
                    device_name,
                    email_task_triggers_enabled,
                )
                smoke_check(vm_name, target_app, remote_port)
                finalize_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
            else:
                tart_shell(
                    vm_name,
                    f'''
set -e
mkdir -p {q(deploy_root)}/backups
rm -rf {q(stage_dir)}
mkdir -p {q(stage_dir)}
''',
                    timeout=30,
                )
                sync_host_app_to_guest(vm_name, stage_dir, http_port)
                if sign_staged_app:
                    tart_shell(
                        vm_name,
                        f'codesign --force --deep --sign {q(sign_identity)} {q(stage_app)} && codesign --verify --deep --strict {q(stage_app)}',
                        timeout=GUEST_SIGN_TIMEOUT_SECONDS,
                    )

                stop_guest_processes(vm_name)
                open_guest_app(vm_name, stage_app)
                smoke_check(vm_name, stage_app, remote_port)
                stop_guest_processes(vm_name, f'{stage_app}/Contents/MacOS/Aglit AI')

                tart_shell(
                    vm_name,
                    f'''
set -e
rm -rf {q(backup_app)}
if [ -d {q(target_app)} ]; then
  mv {q(target_app)} {q(backup_app)}
fi
mv {q(stage_app)} {q(target_app)}
rmdir {q(stage_dir)} || true
''',
                    timeout=30,
                )
                install_guest_managed_launch_agent(
                    vm_name,
                    target_app,
                    device_name,
                    email_task_triggers_enabled,
                )
                smoke_check(vm_name, target_app, remote_port)
                tart_shell(
                    vm_name,
                    f'rm -rf {q(backup_app)}',
                    timeout=20,
                )
            elapsed_ms = int((time.time() - started_at) * 1000)
            print(f'guest deploy succeeded in {elapsed_ms / 1000:.1f}s')
            results.append({
                'deviceId': device_id,
                'deviceName': device_name,
                'vmName': vm_name,
                'elapsedMs': elapsed_ms,
            })
        except Exception as exc:
            if asar_backup:
                try:
                    rollback_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
                except Exception:
                    pass
            rollback_guest(vm_name, stage_dir, backup_app)
            raise SystemExit(
                f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
            ) from exc
finally:
    try:
        http_server.terminate()
        http_server.wait(timeout=5)
    except Exception:
        pass

print(json.dumps({'results': results}, indent=2))
PY
fi

trap - ERR
cleanup_remote_host_stage
release_remote_lock

printf '%s' "$GUEST_TARGETS_B64" | node -e '
const fs = require("fs");
const encoded = fs.readFileSync(0, "utf8").trim();
const targets = encoded ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) : [];
for (const target of targets) {
  const fields = [
    target.deviceId || "",
    target.deviceName || "",
    target.vmName || "",
    String(target.remotePort || ""),
  ];
  console.log(fields.join("\t"));
}
' | while IFS=$'\t' read -r device_id device_name vm_name remote_port; do
  if [[ -n "$device_id" && -n "$vm_name" && "$remote_port" =~ ^[0-9]+$ ]]; then
    sync_managed_guest_tunnel "$device_id" "$device_name" "$vm_name" "$remote_port"
  fi
done

echo "Remote host fanout deploy succeeded."
