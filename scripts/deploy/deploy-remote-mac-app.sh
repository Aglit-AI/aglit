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
                                  Default: 90
  --remote-port <port>            Fallback remote access server port for guest verification
                                  Default: 49118
  --sign-identity <name>          macOS signing identity to use inside guests
                                  Default: ad-hoc (-)
  --no-sign                       Skip guest signing entirely
  --unpacked-runtime-only        Delta mode: update unpacked dist-electron only
  --allow-unsupervised-cutover    Permit legacy stop/start fallback when the
                                  guest does not yet have the runtime supervisor
  --help                          Show this help

Examples:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host-id lucas.tailnet.ts.net

  scripts/deploy/deploy-remote-mac-app.sh \
    --device-id 6ff440cb793a8849
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ -f "$ROOT_DIR/.env.local" ]]; then
  while IFS='=' read -r key value; do
    [[ "$key" == AGLIT_CLOUDFLARE_TURN_KEY_ID || "$key" == AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN || "$key" == AGLIT_CLOUDFLARE_TURN_TTL_SECONDS ]] || continue
    value="${value%$'\r'}"
    value="${value%\"}"
    value="${value#\"}"
    export "$key=$value"
  done < <(grep -E '^(AGLIT_CLOUDFLARE_TURN_KEY_ID|AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN|AGLIT_CLOUDFLARE_TURN_TTL_SECONDS)=' "$ROOT_DIR/.env.local" || true)
fi
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="$ROOT_DIR/release/mac-arm64/Aglit AI.app"
TARGET_APP="/Applications/Aglit AI.app"
DEPLOY_ROOT="/Applications/.aglit-deploys"
SMOKE_WAIT_SECONDS=90
SIGN_STAGED_APP=1
SIGN_IDENTITY="-"
REMOTE_PORT="49118"
TAILSCALE_HOST=""
HOST_LOCAL_MODE=0
GUEST_SIGN_TIMEOUT_SECONDS=900
REMOTE_LOCK_TTL_SECONDS="${AGLIT_MANAGED_MAC_DEPLOY_LOCK_TTL_SECONDS:-1200}"
DELTA_JS_ONLY=0
DELTA_UNPACKED_RUNTIME_ONLY=0
ALLOW_UNSUPERVISED_CUTOVER=0
CAPTURE_DISPLAY="${AGLIT_MANAGED_MAC_VM_DISPLAY:-1920x1200px}"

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
    --allow-unsupervised-cutover)
      ALLOW_UNSUPERVISED_CUTOVER=1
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

if [[ -n "$SOURCE_APP" && "$SOURCE_APP" != /* ]]; then
  SOURCE_APP="$ROOT_DIR/$SOURCE_APP"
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

  process_match_pattern() {
    local pattern="$1"
    if [[ "$pattern" == /* ]]; then
      printf "[/]%s" "${pattern#/}"
    else
      printf "%s" "$pattern"
    fi
  }

  app_bundle_for_executable() {
    local executable_path="$1"
    case "$executable_path" in
      *.app/*)
        printf "%s.app" "${executable_path%%.app/*}"
        ;;
      *)
        return 1
        ;;
    esac
  }

  canonical_compare_path() {
    local candidate="$1"
    if [[ -z "$candidate" ]]; then
      return 1
    fi
    python3 - "$candidate" <<'PY'
import os
import sys

path = os.path.abspath(sys.argv[1])
try:
    print(os.path.realpath(path))
except Exception:
    print(path)
PY
  }

  paths_match() {
    local left="$1"
    local right="$2"
    local normalized_left normalized_right
    normalized_left="$(canonical_compare_path "$left" 2>/dev/null || true)"
    normalized_right="$(canonical_compare_path "$right" 2>/dev/null || true)"
    [[ -n "$normalized_left" && -n "$normalized_right" && "$normalized_left" == "$normalized_right" ]]
  }

  active_launch_agent_app=""
  local launch_agent_plist="$HOME/Library/LaunchAgents/ai.aglit.desktop.managed.plist"
  if [[ -f "$launch_agent_plist" ]]; then
    active_launch_agent_program="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$launch_agent_plist" 2>/dev/null || true)"
    active_launch_agent_app="$(app_bundle_for_executable "$active_launch_agent_program" 2>/dev/null || true)"
  fi

  loaded_launch_agent_app=""
  loaded_launch_agent_program="$(
    launchctl print "gui/$(id -u)/ai.aglit.desktop.managed" 2>/dev/null |
      awk -F' = ' '/^[[:space:]]*program = / { print $2; exit }' || true
  )"
  loaded_launch_agent_app="$(app_bundle_for_executable "$loaded_launch_agent_program" 2>/dev/null || true)"

  running_aglit_apps="$(
    ps -axo command= |
      sed -n 's#.*\\(/.*Aglit AI\\.app/Contents/MacOS/Aglit AI\\).*#\\1#p' |
      while IFS= read -r executable_path; do
        app_bundle_for_executable "$executable_path" 2>/dev/null || true
      done |
      sort -u
  )"

  current_process_app="$(app_bundle_for_executable "$(readlink /proc/$$/path 2>/dev/null || printf '')" 2>/dev/null || true)"

  is_protected_app_path() {
    local candidate="$1"
    [[ -n "$active_launch_agent_app" ]] && paths_match "$active_launch_agent_app" "$candidate" && return 0
    [[ -n "$loaded_launch_agent_app" ]] && paths_match "$loaded_launch_agent_app" "$candidate" && return 0
    [[ -n "$current_process_app" ]] && paths_match "$current_process_app" "$candidate" && return 0
    while IFS= read -r running_app; do
      [[ -n "$running_app" ]] && paths_match "$running_app" "$candidate" && return 0
    done <<<"$running_aglit_apps"
    return 1
  }

  local home_app="$HOME/Applications/Aglit AI.app"
  if [[ "$SOURCE_APP" == "/Applications/Aglit AI.app" || "$SOURCE_APP" == "$home_app" ]]; then
    echo "Refusing managed rollout with a physical host install as --source-app: $SOURCE_APP" >&2
    echo "Package into release/mac-arm64 and deploy that artifact to the managed guests instead." >&2
    exit 1
  fi

  echo "Ensuring physical host does not have a runnable Aglit AI install..."
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/Resources/app.asar.unpacked/node_modules/cloudflared")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/Resources/app/node_modules/cloudflared")" >/dev/null 2>&1 || true

  local app_path
  for app_path in "/Applications/Aglit AI.app" "$home_app"; do
    if is_protected_app_path "$app_path"; then
      echo "Skipping cleanup for $app_path because it is required by the active runtime."
      continue
    fi
    pkill -f "$(process_match_pattern "$app_path/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 || true
    pkill -f "$(process_match_pattern "$app_path/Contents/Resources/app.asar.unpacked/node_modules/cloudflared")" >/dev/null 2>&1 || true
    rm -rf "$app_path"
  done

  if pgrep -f "$(process_match_pattern "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 ||
    pgrep -f "$(process_match_pattern "$home_app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1; then
    if ! is_protected_app_path "/Applications/Aglit AI.app" && ! is_protected_app_path "$home_app"; then
      echo "Physical host Aglit AI process is still running after cleanup; aborting managed rollout." >&2
      exit 1
    fi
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
  printf '%s' "$resolved_host_json" | ROOT_DIR="$ROOT_DIR" node -e '
const fs = require("fs");
const path = require("path");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const repoRoot = process.env.ROOT_DIR || process.cwd();
const targets = data.guestTargets || [];
for (const target of targets) {
  const deviceId = typeof target.deviceId === "string" ? target.deviceId.trim() : "";
  if (!deviceId) continue;
  const accountPath = path.join(
    repoRoot,
    "packages",
    "managed-devices",
    "secrets",
    "accounts",
    deviceId,
    "accounts.json"
  );
  if (fs.existsSync(accountPath)) {
    target.accountCredentialsBase64 = fs.readFileSync(accountPath).toString("base64");
  }
}
process.stdout.write(Buffer.from(JSON.stringify(targets), "utf8").toString("base64"));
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
deploy_script_pid="$$"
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
if [[ "$SIGN_STAGED_APP" == "1" ]]; then
  (
    cd "$ROOT_DIR"
    node packages/desktop-app/scripts/sync-bundled-workspaces.js --app "$SOURCE_APP"
  )
else
  echo "Skipping bundled workspace sync for pre-signed managed macOS payload (--no-sign)."
fi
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
  local host_path_prefix='PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"'
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    /bin/sh -lc "$host_path_prefix $command"
  else
    ssh "$TAILSCALE_HOST" "$host_path_prefix $command"
  fi
}

release_remote_lock() {
  run_host_shell "
if [ ! -f '$remote_lock_dir/deploy_id' ] || [ \"\$(cat '$remote_lock_dir/deploy_id' 2>/dev/null || true)\" = '$deploy_id' ]; then
  rm -rf '$remote_lock_dir'
fi
" >/dev/null 2>&1 || true
}

cleanup_remote_host_stage() {
  run_host_shell "rm -rf '$DEPLOY_ROOT/$deploy_id'" >/dev/null 2>&1 || true
}

acquire_remote_lock() {
  run_host_shell "
set -e
mkdir -p '$DEPLOY_ROOT/backups'
mkdir -p '$host_payload_cache_root'
now=\$(date +%s)
if mkdir '$remote_lock_dir' 2>/dev/null; then
  printf '%s\n' \"\$now\" > '$remote_lock_dir/created_at'
  printf '%s\n' '$deploy_id' > '$remote_lock_dir/deploy_id'
  printf '%s\n' '$deploy_script_pid' > '$remote_lock_dir/owner_pid'
  printf '%s\n' '$HOST_LOCAL_MODE' > '$remote_lock_dir/host_local_mode'
  exit 0
fi
created=\$(cat '$remote_lock_dir/created_at' 2>/dev/null || stat -f %m '$remote_lock_dir' 2>/dev/null || echo 0)
case \"\$created\" in
  ''|*[!0-9]*) created=0 ;;
esac
age=\$((now - created))
owner_pid=\$(cat '$remote_lock_dir/owner_pid' 2>/dev/null || true)
owner_host_local_mode=\$(cat '$remote_lock_dir/host_local_mode' 2>/dev/null || true)
case \"\$owner_pid\" in
  ''|*[!0-9]*) owner_pid='' ;;
esac
if [ '$HOST_LOCAL_MODE' = '1' ] && [ \"\$owner_host_local_mode\" = '1' ] && [ -n \"\$owner_pid\" ] && ! kill -0 \"\$owner_pid\" 2>/dev/null; then
  rm -rf '$remote_lock_dir'
  mkdir '$remote_lock_dir'
  printf '%s\n' \"\$now\" > '$remote_lock_dir/created_at'
  printf '%s\n' '$deploy_id' > '$remote_lock_dir/deploy_id'
  printf '%s\n' '$deploy_script_pid' > '$remote_lock_dir/owner_pid'
  printf '%s\n' '$HOST_LOCAL_MODE' > '$remote_lock_dir/host_local_mode'
  echo \"reclaimed stale local managed deploy lock for this host (owner pid \$owner_pid is not running)\" >&2
  exit 0
fi
if [ \"\$age\" -gt '$REMOTE_LOCK_TTL_SECONDS' ]; then
  rm -rf '$remote_lock_dir'
  mkdir '$remote_lock_dir'
  printf '%s\n' \"\$now\" > '$remote_lock_dir/created_at'
  printf '%s\n' '$deploy_id' > '$remote_lock_dir/deploy_id'
  printf '%s\n' '$deploy_script_pid' > '$remote_lock_dir/owner_pid'
  printf '%s\n' '$HOST_LOCAL_MODE' > '$remote_lock_dir/host_local_mode'
  echo \"reclaimed stale managed deploy lock for this host (age \${age}s)\" >&2
  exit 0
fi
echo \"another managed deploy is already running for this host (lock age \${age}s; ttl ${REMOTE_LOCK_TTL_SECONDS}s)\" >&2
exit 1
"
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

verify_managed_guest_anywhere_access() {
  local device_id="$1"
  local device_name="$2"
  local vm_name="$3"
  local remote_port="$4"
  local server_port
  server_port="$((remote_port - 1))"
  local quoted_vm
  quoted_vm="$(shell_quote "$vm_name")"
  local status_raw
  local external_health_raw
  local is_enabled
  local external_alias_ok
  local attempt
  local max_attempts="${AGLIT_MANAGED_MAC_ACCESS_READY_ATTEMPTS:-12}"
  if ! [[ "$max_attempts" =~ ^[0-9]+$ ]] || (( max_attempts < 1 )); then
    max_attempts=12
  fi
  local check_status
  check_status() {
    status_raw="$(
      run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc 'curl -fsS http://127.0.0.1:$remote_port/health >/dev/null && main_port=\$(curl -fsS http://127.0.0.1:$remote_port/__aglit/deploy/status 2>/dev/null | node -e '\''let data = \"\"; process.stdin.on(\"data\", chunk => data += chunk); process.stdin.on(\"end\", () => { try { const parsed = JSON.parse(data); const id = parsed?.supervisor?.activeGenerationId; const port = id ? parsed?.supervisor?.generations?.[id]?.mainPort : null; if (Number.isInteger(port) && port > 0) process.stdout.write(String(port)); } catch {} });'\'' || true); if [ -z \"\$main_port\" ]; then main_port=$server_port; fi; curl -fsS http://127.0.0.1:\$main_port/system/remote-user-access'" 2>/dev/null || true
    )"
    is_enabled="$(
      printf '%s' "$status_raw" | EXPECTED_DEVICE_ID="$device_id" node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(0);
try {
  const parsed = JSON.parse(raw);
  const enabled = parsed?.status?.enabled === true || parsed?.enabled === true;
  const reportedDeviceId = parsed?.status?.deviceId ?? parsed?.deviceId;
  const expectedDeviceId = process.env.EXPECTED_DEVICE_ID || "";
  const tunnelUrl =
    parsed?.status?.tunnelUrl ??
    parsed?.tunnelUrl ??
    parsed?.status?.tunnelInfo?.url ??
    parsed?.tunnelInfo?.url ??
    parsed?.status?.publicUrl ??
    parsed?.publicUrl;
  if (
    enabled &&
    reportedDeviceId === expectedDeviceId &&
    typeof tunnelUrl === "string" &&
    tunnelUrl.trim()
  ) process.stdout.write("1");
} catch {}
' 2>/dev/null
    )"
    [[ "$is_enabled" == "1" ]]
  }
  local expected_guest_home
  expected_guest_home="$(
    run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc 'printf \"%s\" \"\$HOME\"'" 2>/dev/null || true
  )"
  local external_health_url="https://${device_id}-api.aglit.ai/remote-access/api/health"
  local check_external_alias
  check_external_alias() {
    external_health_raw="$(curl -fsS -m 15 "$external_health_url" 2>/dev/null || true)"
    external_alias_ok="$(
      printf '%s' "$external_health_raw" | EXPECTED_DEVICE_ID="$device_id" EXPECTED_GUEST_HOME="$expected_guest_home" node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(0);
try {
  const parsed = JSON.parse(raw);
  const upstream = parsed?.upstreamHealth ?? parsed;
  const runtime = upstream?.runtime ?? parsed?.runtime ?? null;
  const expectedDeviceId = process.env.EXPECTED_DEVICE_ID || "";
  const expectedGuestHome = process.env.EXPECTED_GUEST_HOME || "";
  const home = typeof runtime?.home === "string" ? runtime.home : "";
  const userDataPath = typeof runtime?.userDataPath === "string" ? runtime.userDataPath : "";
  const reportedDeviceId = typeof runtime?.deviceId === "string" ? runtime.deviceId : "";
  const statusOk = parsed?.status === "ok" && (upstream?.status === undefined || upstream.status === "ok");
  const supervisorOk =
    parsed?.status === "ok" &&
    parsed?.server === "deploy-supervisor" &&
    parsed?.generationHealth?.ok === true &&
    parsed?.generationHealth?.mainOk === true &&
    parsed?.generationHealth?.remoteOk === true;
  const deviceOk = !reportedDeviceId || reportedDeviceId === expectedDeviceId;
  const homeOk =
    expectedGuestHome &&
    (home === expectedGuestHome || userDataPath.startsWith(`${expectedGuestHome}/`));
  const runtimeOk = runtime?.managedDevice === true && runtime?.isPackaged === true;
  if (supervisorOk || (statusOk && deviceOk && homeOk && runtimeOk)) process.stdout.write("1");
} catch {}
' 2>/dev/null
    )"
    [[ "$external_alias_ok" == "1" ]]
  }
  for attempt in $(seq 1 "$max_attempts"); do
    if check_status; then
      if check_external_alias; then
        echo "Managed app reports ready Anywhere Access and the stable alias resolves to ${device_name} (${device_id}) inside ${vm_name}."
        return 0
      fi
      echo "Managed app is locally ready, but stable alias health does not yet prove guest ownership for ${device_id} (attempt ${attempt}/${max_attempts})." >&2
    fi
    sleep 5
  done
  echo "Managed guest Anywhere Access did not become externally ready for ${device_id}." >&2
  echo "Expected guest home: ${expected_guest_home:-unknown}" >&2
  echo "Local /system/remote-user-access status:" >&2
  printf '%s\n' "${status_raw:-<empty>}" | head -c 4000 >&2 || true
  printf '\nExternal alias health (%s):\n' "$external_health_url" >&2
  printf '%s\n' "${external_health_raw:-<empty>}" | head -c 4000 >&2 || true
  printf '\n' >&2
  return 1
}

run_host_shell "
set -e
mkdir -p '$DEPLOY_ROOT/backups'
mkdir -p '$host_payload_cache_root'
" >/dev/null
acquire_remote_lock
trap 'cleanup_remote_host_stage; release_remote_lock' EXIT INT TERM ERR
run_host_shell "rm -rf '$DEPLOY_ROOT/$deploy_id'" >/dev/null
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
    if [[ -d "$source_runtime_root/node_modules/@openai/codex" ]]; then
      runtime_delta_entries+=(node_modules/@openai/codex)
    fi
    for codex_native_dir in "$source_runtime_root"/node_modules/@openai/codex-darwin-*; do
      if [[ -d "$codex_native_dir" ]]; then
        runtime_delta_entries+=("node_modules/@openai/$(basename "$codex_native_dir")")
      fi
    done
    delta_entry_suffix="${deploy_id}-${HOST_IDENTIFIER}"
    delta_entry_suffix="${delta_entry_suffix//[^A-Za-z0-9._-]/-}"
    bundled_workspace_delta_entry="__aglit_bundled_workspaces-${delta_entry_suffix}"
    bundled_action_tools_delta_entry="__aglit_action_tools-${delta_entry_suffix}"
    bundled_chrome_extension_delta_entry="__aglit_chrome_extension-${delta_entry_suffix}"
    bundled_workspace_resources="$SOURCE_APP/Contents/Resources/workspaces"
    if [[ -d "$bundled_workspace_resources" ]]; then
      runtime_delta_entries+=("$bundled_workspace_delta_entry")
      rm -rf "$source_runtime_root/$bundled_workspace_delta_entry"
      cp -R "$bundled_workspace_resources" "$source_runtime_root/$bundled_workspace_delta_entry"
    fi
    bundled_action_tools_resources="$SOURCE_APP/Contents/Resources/action-tools"
    if [[ -d "$bundled_action_tools_resources" ]]; then
      runtime_delta_entries+=("$bundled_action_tools_delta_entry")
      rm -rf "$source_runtime_root/$bundled_action_tools_delta_entry"
      cp -R "$bundled_action_tools_resources" "$source_runtime_root/$bundled_action_tools_delta_entry"
    fi
    bundled_chrome_extension_resources="$ROOT_DIR/packages/chrome-extension"
    if [[ ! -d "$bundled_chrome_extension_resources" ]]; then
      bundled_chrome_extension_resources="$SOURCE_APP/Contents/Resources/chrome-extension"
    fi
    if [[ -d "$bundled_chrome_extension_resources" ]]; then
      runtime_delta_entries+=("$bundled_chrome_extension_delta_entry")
      rm -rf "$source_runtime_root/$bundled_chrome_extension_delta_entry"
      cp -R "$bundled_chrome_extension_resources" "$source_runtime_root/$bundled_chrome_extension_delta_entry"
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
        if [ -d \"\$incoming_dir/node_modules/@openai\" ]; then
          mkdir -p \"\$target_parent/node_modules/@openai\"
          for package_dir in \"\$incoming_dir\"/node_modules/@openai/*; do
            [ -d \"\$package_dir\" ] || continue
            package_name=\$(basename \"\$package_dir\")
            rm -rf \"\$target_parent/node_modules/@openai/\$package_name\"
            mv \"\$package_dir\" \"\$target_parent/node_modules/@openai/\$package_name\"
          done
          rmdir \"\$incoming_dir/node_modules/@openai\" 2>/dev/null || true
          rmdir \"\$incoming_dir/node_modules\" 2>/dev/null || true
        fi
        workspace_delta_dir=\"\"
        for candidate_dir in \"\$incoming_dir\"/__aglit_bundled_workspaces*; do
          [ -d \"\$candidate_dir\" ] || continue
          workspace_delta_dir=\"\$candidate_dir\"
          break
        done
        if [ -n \"\$workspace_delta_dir\" ]; then
          rm -rf \"\$target_resources/workspaces\"
          mv \"\$workspace_delta_dir\" \"\$target_resources/workspaces\"
        fi
        action_tools_delta_dir=\"\"
        for candidate_dir in \"\$incoming_dir\"/__aglit_action_tools*; do
          [ -d \"\$candidate_dir\" ] || continue
          action_tools_delta_dir=\"\$candidate_dir\"
          break
        done
        if [ -n \"\$action_tools_delta_dir\" ]; then
          rm -rf \"\$target_resources/action-tools\"
          mv \"\$action_tools_delta_dir\" \"\$target_resources/action-tools\"
        fi
        chrome_extension_delta_dir=\"\"
        for candidate_dir in \"\$incoming_dir\"/__aglit_chrome_extension*; do
          [ -d \"\$candidate_dir\" ] || continue
          chrome_extension_delta_dir=\"\$candidate_dir\"
          break
        done
        if [ -n \"\$chrome_extension_delta_dir\" ]; then
          rm -rf \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n rm -rf \"\$target_resources/chrome-extension\"
          mv \"\$chrome_extension_delta_dir\" \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n mv \"\$chrome_extension_delta_dir\" \"\$target_resources/chrome-extension\"
          chmod -R a+rX \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n chmod -R a+rX \"\$target_resources/chrome-extension\"
        fi
        rmdir \"\$incoming_dir\" || true
      "
    rm -rf "$source_runtime_root/$bundled_workspace_delta_entry"
    rm -rf "$source_runtime_root/$bundled_action_tools_delta_entry"
    rm -rf "$source_runtime_root/$bundled_chrome_extension_delta_entry"
    while IFS= read -r framework_lib; do
      [[ -n "$framework_lib" ]] || continue
      rsync_args=(-a --inplace)
      if [[ "${AGLIT_MANAGED_MAC_RSYNC_ITEMIZE:-0}" == "1" ]]; then
        rsync_args+=(--itemize-changes)
      fi
      rsync "${rsync_args[@]}" \
        "$framework_lib" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_frameworks_dir")/"
    done < <(find "$SOURCE_APP/Contents/Frameworks" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' | sort)
    host_payload_executable_q="$(shell_quote "$host_payload_app/Contents/MacOS/Aglit AI")"
    if ! run_host_shell "test -f $host_payload_executable_q" >/dev/null 2>&1; then
      echo "Host payload cache is missing the full app skeleton; copying the full bundle so guest fallback installs have an executable."
      run_host_shell "mkdir -p '$host_payload_app'" >/dev/null
      rsync_args=(-a --delete --partial)
      if [[ "${AGLIT_MANAGED_MAC_RSYNC_ITEMIZE:-0}" == "1" ]]; then
        rsync_args+=(--itemize-changes)
      fi
      if [[ -n "${AGLIT_MANAGED_MAC_HOST_RSYNC_BWLIMIT_KBPS:-}" ]]; then
        rsync_args+=(--bwlimit="${AGLIT_MANAGED_MAC_HOST_RSYNC_BWLIMIT_KBPS}")
      fi
      rsync "${rsync_args[@]}" \
        "$SOURCE_APP/" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app")/"
    fi
  else
    run_host_shell "mkdir -p '$host_payload_app'" >/dev/null
    echo "Copying bundle to host staging area..."
    rsync_args=(-a --delete --partial)
    if [[ "${AGLIT_MANAGED_MAC_RSYNC_ITEMIZE:-0}" == "1" ]]; then
      rsync_args+=(--itemize-changes)
    fi
    if [[ -n "${AGLIT_MANAGED_MAC_HOST_RSYNC_BWLIMIT_KBPS:-}" ]]; then
      rsync_args+=(--bwlimit="${AGLIT_MANAGED_MAC_HOST_RSYNC_BWLIMIT_KBPS}")
    fi
    rsync "${rsync_args[@]}" \
      "$SOURCE_APP/" \
      "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app")/"
  fi
fi

echo "Deploying from host into managed guest VMs..."
remote_env_cmd="$(
  printf 'PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH" HOST_FANOUT_DEPLOY_ROOT=%q HOST_FANOUT_DEPLOY_ID=%q HOST_FANOUT_HOST_IDENTIFIER=%q HOST_FANOUT_PAYLOAD_ROOT=%q HOST_FANOUT_PAYLOAD_NAME=%q HOST_FANOUT_TARGET_APP=%q HOST_FANOUT_SMOKE_WAIT_SECONDS=%q HOST_FANOUT_GUEST_TARGETS_B64=%q HOST_FANOUT_SIGN_STAGED_APP=%q HOST_FANOUT_SIGN_IDENTITY=%q HOST_FANOUT_DELTA_JS_ONLY=%q HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY=%q HOST_FANOUT_ALLOW_UNSUPERVISED_CUTOVER=%q HOST_FANOUT_CAPTURE_DISPLAY=%q AGLIT_CLOUDFLARE_TURN_KEY_ID=%q AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN=%q AGLIT_CLOUDFLARE_TURN_TTL_SECONDS=%q python3 -' \
    "$DEPLOY_ROOT" \
    "$deploy_id" \
    "$HOST_IDENTIFIER" \
    "$host_payload_root" \
    "$host_payload_name" \
    "$TARGET_APP" \
    "$SMOKE_WAIT_SECONDS" \
    "$GUEST_TARGETS_B64" \
    "$SIGN_STAGED_APP" \
    "$SIGN_IDENTITY" \
    "$DELTA_JS_ONLY" \
    "$DELTA_UNPACKED_RUNTIME_ONLY" \
    "$ALLOW_UNSUPERVISED_CUTOVER" \
    "$CAPTURE_DISPLAY" \
    "${AGLIT_CLOUDFLARE_TURN_KEY_ID:-}" \
    "${AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN:-}" \
    "${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}"
)"
if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
  env \
    HOST_FANOUT_DEPLOY_ROOT="$DEPLOY_ROOT" \
    HOST_FANOUT_DEPLOY_ID="$deploy_id" \
    HOST_FANOUT_HOST_IDENTIFIER="$HOST_IDENTIFIER" \
    HOST_FANOUT_PAYLOAD_ROOT="$host_payload_root" \
    HOST_FANOUT_PAYLOAD_NAME="$host_payload_name" \
    HOST_FANOUT_TARGET_APP="$TARGET_APP" \
    HOST_FANOUT_SMOKE_WAIT_SECONDS="$SMOKE_WAIT_SECONDS" \
    HOST_FANOUT_GUEST_TARGETS_B64="$GUEST_TARGETS_B64" \
    HOST_FANOUT_SIGN_STAGED_APP="$SIGN_STAGED_APP" \
    HOST_FANOUT_SIGN_IDENTITY="$SIGN_IDENTITY" \
    HOST_FANOUT_DELTA_JS_ONLY="$DELTA_JS_ONLY" \
    HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY="$DELTA_UNPACKED_RUNTIME_ONLY" \
    HOST_FANOUT_ALLOW_UNSUPERVISED_CUTOVER="$ALLOW_UNSUPERVISED_CUTOVER" \
    HOST_FANOUT_CAPTURE_DISPLAY="$CAPTURE_DISPLAY" \
    AGLIT_CLOUDFLARE_TURN_KEY_ID="${AGLIT_CLOUDFLARE_TURN_KEY_ID:-}" \
    AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN="${AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN:-}" \
    AGLIT_CLOUDFLARE_TURN_TTL_SECONDS="${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}" \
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
host_identifier = os.environ.get('HOST_FANOUT_HOST_IDENTIFIER', '')
deploy_temp_suffix = re.sub(r'[^A-Za-z0-9._-]', '-', f'{deploy_id}-{host_identifier}')
host_payload_root = os.environ['HOST_FANOUT_PAYLOAD_ROOT']
host_payload_name = os.environ['HOST_FANOUT_PAYLOAD_NAME']
target_app = os.environ['HOST_FANOUT_TARGET_APP']
smoke_wait_seconds = int(os.environ['HOST_FANOUT_SMOKE_WAIT_SECONDS'])
guest_targets = json.loads(base64.b64decode(os.environ['HOST_FANOUT_GUEST_TARGETS_B64']).decode('utf-8'))
sign_staged_app = os.environ['HOST_FANOUT_SIGN_STAGED_APP'] == '1'
sign_identity = os.environ['HOST_FANOUT_SIGN_IDENTITY']
delta_js_only = os.environ.get('HOST_FANOUT_DELTA_JS_ONLY') == '1'
delta_unpacked_runtime_only = os.environ.get('HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY') == '1'
allow_unsupervised_cutover = os.environ.get('HOST_FANOUT_ALLOW_UNSUPERVISED_CUTOVER') == '1'
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1920x1200px').strip() or '1920x1200px'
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
effective_remote_port = remote_port
start = time.time()
proc_pattern = f"{app_path}/Contents/MacOS/Aglit AI"

def has_process():
    result = subprocess.run(
        ["pgrep", "-f", proc_pattern],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0

def read_json(url, timeout=3):
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=3) as response:
        body = response.read().decode()
        data = json.loads(body)
        return response.status, body, data

def resolve_supervised_remote_port():
    try:
        status, _, data = read_json(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status", timeout=5)
    except Exception:
        return None
    if status != 200 or not data.get("success"):
        return None
    supervisor = data.get("supervisor") if isinstance(data.get("supervisor"), dict) else {}
    active_generation_id = supervisor.get("activeGenerationId")
    generations = supervisor.get("generations") if isinstance(supervisor.get("generations"), dict) else {}
    active_generation = generations.get(active_generation_id) if active_generation_id else None
    if not isinstance(active_generation, dict):
        return None
    try:
        return int(active_generation.get("remotePort") or 0) or None
    except Exception:
        return None

def check_health():
    global effective_remote_port
    try:
        status, body, data = read_json(f"http://127.0.0.1:{health_port}/health")
        if status == 200 and data.get("status") == "ok":
            effective_remote_port = remote_port
            return
        raise RuntimeError(f"health unexpected: status={status} body={body[:200]!r}")
    except Exception as direct_exc:
        status, body, data = read_json(f"http://127.0.0.1:{remote_port}/health")
        upstream = data.get("upstreamHealth") if isinstance(data.get("upstreamHealth"), dict) else None
        if (
            status == 200
            and data.get("status") == "ok"
            and data.get("server") == "deploy-supervisor"
            and upstream
            and upstream.get("status") == "ok"
        ):
            supervised_remote_port = resolve_supervised_remote_port()
            if supervised_remote_port:
                effective_remote_port = supervised_remote_port
            return
        if status == 200 and data.get("status") == "ok":
            effective_remote_port = remote_port
            return
        raise RuntimeError(
            f"health unexpected: direct={direct_exc} supervisor_status={status} body={body[:200]!r}"
        )

def check_auth():
    auth_paths = [
        "/remote-access/workspaces/api/auth",
        "/remote-access/api/auth",
    ]
    last_status = None
    last_body = ""
    for auth_path in auth_paths:
        url = (
            f"http://127.0.0.1:{effective_remote_port}{auth_path}"
            "?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent"
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                body = response.read().decode()
                status = response.status
        except urllib.error.HTTPError as error:
            body = error.read().decode()
            status = error.code
        if status == 200:
            return
        try:
            json.loads(body)
        except Exception:
            last_status = status
            last_body = body
            continue
        if status in (401, 403):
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

settings['remoteAccessDeviceId'] = device_id
settings['runInVirtualMachine'] = True
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['managedStartHidden'] = True
settings['toolApprovalMode'] = 'intelligent'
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

managed_account_seed_script = r'''
import base64
import os
import stat
import sys

app_support_name = sys.argv[1]
device_id = sys.argv[2]
accounts_b64 = sys.argv[3]

if not accounts_b64:
    raise SystemExit(0)

accounts_bytes = base64.b64decode(accounts_b64.encode('utf-8'))
accounts_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'managed-accounts', device_id)
)
os.makedirs(accounts_dir, exist_ok=True)
accounts_path = os.path.join(accounts_dir, 'accounts.json')
with open(accounts_path, 'wb') as handle:
    handle.write(accounts_bytes)
os.chmod(accounts_path, stat.S_IRUSR | stat.S_IWUSR)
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
        '--aglit-runtime-supervisor',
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
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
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
    openai_node_modules = os.path.join(host_runtime_root, 'node_modules', '@openai')
    codex_package = os.path.join(openai_node_modules, 'codex')
    if os.path.isdir(codex_package):
        runtime_entries.append(os.path.join('node_modules', '@openai', 'codex'))
    if os.path.isdir(openai_node_modules):
        for entry in sorted(os.listdir(openai_node_modules)):
            if entry.startswith('codex-darwin-') and os.path.isdir(os.path.join(openai_node_modules, entry)):
                runtime_entries.append(os.path.join('node_modules', '@openai', entry))
    bundled_workspaces = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'workspaces',
    )
    temp_workspace_name = f'__aglit_bundled_workspaces-{deploy_temp_suffix}'
    temp_workspace_entry = os.path.join(host_runtime_root, temp_workspace_name)
    if os.path.isdir(bundled_workspaces):
        if os.path.exists(temp_workspace_entry):
            shutil.rmtree(temp_workspace_entry)
        shutil.copytree(bundled_workspaces, temp_workspace_entry)
        runtime_entries.append(temp_workspace_name)
    bundled_action_tools = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'action-tools',
    )
    temp_action_tools_name = f'__aglit_action_tools-{deploy_temp_suffix}'
    temp_action_tools_entry = os.path.join(host_runtime_root, temp_action_tools_name)
    if os.path.isdir(bundled_action_tools):
        if os.path.exists(temp_action_tools_entry):
            shutil.rmtree(temp_action_tools_entry)
        shutil.copytree(bundled_action_tools, temp_action_tools_entry)
        runtime_entries.append(temp_action_tools_name)
    bundled_chrome_extension = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'chrome-extension',
    )
    temp_chrome_extension_name = f'__aglit_chrome_extension-{deploy_temp_suffix}'
    temp_chrome_extension_entry = os.path.join(host_runtime_root, temp_chrome_extension_name)
    if os.path.isdir(bundled_chrome_extension):
        if os.path.exists(temp_chrome_extension_entry):
            shutil.rmtree(temp_chrome_extension_entry)
        shutil.copytree(bundled_chrome_extension, temp_chrome_extension_entry)
        runtime_entries.append(temp_chrome_extension_name)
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
    if os.path.isdir(temp_chrome_extension_entry):
        shutil.rmtree(temp_chrome_extension_entry)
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

def open_tart_host_ui():
    if sys.platform != 'darwin':
        return
    run(['open', '-ga', 'Tart'], timeout=20, check=False)

def start_tart_vm(vm_name, *, use_vnc=False):
    if not use_vnc:
        open_tart_host_ui()
    args = [tart, 'run']
    if use_vnc:
        args.append('--vnc')
    args.append(vm_name)
    subprocess.Popen(
        args,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )

def ensure_vm_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            return
        except Exception:
            run([tart, 'stop', vm_name], timeout=60)
            wait_until_vm_stopped(vm_name)
    start_tart_vm(vm_name)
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
            return
        except Exception as exc:
            last_error = str(exc)
            time.sleep(2)
    raise RuntimeError(
        f'Timed out waiting for Tart guest agent in "{vm_name}" to become ready: {last_error}'
    )

def assert_guest_display_capture_ready(vm_name):
    result = tart_shell(
        vm_name,
        r'''
set -e
framebuffers="$(ioreg -r -c IOFramebuffer 2>/dev/null | grep -c IOFramebuffer || true)"
display_connects="$(ioreg -r -c IODisplayConnect 2>/dev/null | grep -c IODisplayConnect || true)"
displays="$(system_profiler SPDisplaysDataType -detailLevel mini 2>/dev/null | grep -E "Display Type|Resolution|Chipset Model" || true)"
paravirt_display="$(ioreg -l 2>/dev/null | grep -c AppleParavirtDisplay || true)"
window_server="$(pgrep -x WindowServer 2>/dev/null | wc -l | tr -d ' ')"
capture_path="/tmp/aglit-managed-display-preflight.png"
capture_error_path="/tmp/aglit-managed-display-preflight.err"
rm -f "$capture_path" "$capture_error_path"
if /usr/sbin/screencapture -x "$capture_path" >"$capture_error_path" 2>&1 && [ -s "$capture_path" ]; then
  exit 0
fi
capture_error="$(cat "$capture_error_path" 2>/dev/null || true)"
if [ "${paravirt_display:-0}" -gt 0 ] && [ "${window_server:-0}" -gt 0 ]; then
  printf 'Managed Mac guest display preflight warning: screencapture did not produce a non-empty file, but WindowServer and AppleParavirtDisplay are present (IOFramebuffer=%s IODisplayConnect=%s error=%s displays=%s)\n' "$framebuffers" "$display_connects" "$capture_error" "$displays" >&2
  exit 0
fi
printf 'Managed Mac guest has no captureable display surface (IOFramebuffer=%s IODisplayConnect=%s AppleParavirtDisplay=%s WindowServer=%s screencapture=0 error=%s displays=%s)\n' "$framebuffers" "$display_connects" "$paravirt_display" "$window_server" "$capture_error" "$displays" >&2
exit 64
''',
        timeout=25,
        check=False,
    )
    if result.returncode == 0:
        return
    stderr_text = result.stderr.decode(errors='replace').strip()
    stdout_text = result.stdout.decode(errors='replace').strip()
    detail = stderr_text or stdout_text or f'exit code {result.returncode}'
    raise RuntimeError(detail)

def wait_for_guest_agent(vm_name, timeout_s=180):
    deadline = time.time() + timeout_s
    last_error = 'guest agent not ready'
    while time.time() < deadline:
        try:
            info = tart_get(vm_name)
            if info.get('Running') is True:
                tart_shell(vm_name, 'true', timeout=10)
                sync_vm_guest_time(vm_name)
                return
        except Exception as exc:
            last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart guest agent in "{vm_name}" to boot: {last_error}')

def recover_guest_display_capture(vm_name, reason):
    print(f'  capture preflight failed for {vm_name}; restarting Tart display surface: {reason}')
    run([tart, 'stop', vm_name], timeout=90, check=False)
    wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--display', capture_display], timeout=60)
    run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)
    start_tart_vm(vm_name)
    wait_for_guest_agent(vm_name)
    try:
        assert_guest_display_capture_ready(vm_name)
        return
    except Exception as exc:
        print(f'  built-in Tart display did not recover capture for {vm_name}; retrying with Tart VNC: {exc}')
    run([tart, 'stop', vm_name], timeout=90, check=False)
    wait_until_vm_stopped(vm_name)
    start_tart_vm(vm_name, use_vnc=True)
    wait_for_guest_agent(vm_name)
    assert_guest_display_capture_ready(vm_name)

def ensure_guest_display_capture_ready(vm_name):
    try:
        assert_guest_display_capture_ready(vm_name)
    except Exception as exc:
        recover_guest_display_capture(vm_name, str(exc))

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
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<tart-python>", "exec"))'
    )
    return run(
        [tart, 'exec', vm_name, 'python3', '-c', runner, encoded_script, *argv],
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
archive_tmp="$guest_stage_dir/.payload-$archive_name"
fetched=0
for host_ip in {host_candidates}; do
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/$archive_name" >/dev/null 2>&1; then
    for attempt in 1 2 3; do
      rm -f "$archive_tmp"
      if curl --connect-timeout 3 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
        tar -xf "$archive_tmp" -C "$guest_stage_dir"
        fetched=1
        break
      fi
      echo "payload fetch attempt $attempt from $host_ip failed; retrying" >&2
      sleep 2
    done
    [ "$fetched" = "1" ] && break
  fi
done
rm -f "$archive_tmp"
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
    if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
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
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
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
uid="$(id -u)"
label="ai.aglit.desktop.managed"
matching_process_exists() {{
  pattern="$1"
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "$PPID" ] && continue
    return 0
  done <<EOF
$(pgrep -f "$pattern" 2>/dev/null || true)
EOF
  return 1
}}
terminate_matching_processes() {{
  pattern="$1"
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "$PPID" ] && continue
    kill "$pid" >/dev/null 2>&1 || true
  done <<EOF
$(pgrep -f "$pattern" 2>/dev/null || true)
EOF
}}
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
terminate_matching_processes "$target_app_path/Contents/MacOS/Aglit AI"
terminate_matching_processes 'Aglit AI'
terminate_matching_processes 'chrome-native-host'
terminate_matching_processes 'screen-capture-helper'
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! matching_process_exists "$target_app_path/Contents/MacOS/Aglit AI" &&
     ! matching_process_exists 'chrome-native-host' &&
     ! matching_process_exists 'screen-capture-helper'; then
    break
  fi
  sleep 0.5
done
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
if [ -d "$temp_unpack_root/node_modules/@openai" ]; then
  mkdir -p "$target_unpacked_parent/node_modules/@openai"
  for package_dir in "$temp_unpack_root"/node_modules/@openai/*; do
    [ -d "$package_dir" ] || continue
    package_name="$(basename "$package_dir")"
    rm -rf "$target_unpacked_parent/node_modules/@openai/$package_name"
    mv "$package_dir" "$target_unpacked_parent/node_modules/@openai/$package_name"
  done
  rmdir "$temp_unpack_root/node_modules/@openai" 2>/dev/null || true
  rmdir "$temp_unpack_root/node_modules" 2>/dev/null || true
fi
workspace_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_bundled_workspaces*; do
  [ -d "$candidate_dir" ] || continue
  workspace_delta_dir="$candidate_dir"
  break
done
if [ -n "$workspace_delta_dir" ]; then
  rm -rf "$target_resources_dir/workspaces"
  mv "$workspace_delta_dir" "$target_resources_dir/workspaces"
fi
action_tools_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_action_tools*; do
  [ -d "$candidate_dir" ] || continue
  action_tools_delta_dir="$candidate_dir"
  break
done
if [ -n "$action_tools_delta_dir" ]; then
  rm -rf "$target_resources_dir/action-tools"
  mv "$action_tools_delta_dir" "$target_resources_dir/action-tools"
fi
chrome_extension_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_chrome_extension*; do
  [ -d "$candidate_dir" ] || continue
  chrome_extension_delta_dir="$candidate_dir"
  break
done
if [ -n "$chrome_extension_delta_dir" ]; then
  rm -rf "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n rm -rf "$target_resources_dir/chrome-extension"
  mv "$chrome_extension_delta_dir" "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n mv "$chrome_extension_delta_dir" "$target_resources_dir/chrome-extension"
  chmod -R a+rX "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n chmod -R a+rX "$target_resources_dir/chrome-extension"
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
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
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

def supervisor_status(vm_name, remote_port):
    script = r'''
import json
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
last_error = None
for attempt in range(1, 6):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
        with urllib.request.urlopen(req, timeout=5) as response:
            body = response.read().decode()
            if response.status != 200:
                raise RuntimeError(f"status={response.status} body={body[:200]!r}")
            print(body)
            raise SystemExit(0)
    except Exception as exc:
        last_error = exc
        if attempt < 5:
            time.sleep(min(0.5 * attempt, 2.0))
raise RuntimeError(f"deploy supervisor status probe failed after retries: {last_error}")
'''.encode('utf-8')
    try:
        result = tart_python(vm_name, [str(remote_port)], script, timeout=40)
        return json.loads(result.stdout.decode('utf-8'))
    except Exception as exc:
        print(f'supervisor status probe failed for {vm_name} on port {remote_port}: {exc}', file=sys.stderr)
        return None

def supervisor_available(status):
    return bool(status and status.get('success') and status.get('supervisor'))

def cleanup_stopped_supervised_generation_processes(vm_name, remote_port):
    script = r'''
import json
import os
import signal
import sys
import time
import urllib.request

remote_port = int(sys.argv[1])
with urllib.request.urlopen(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/status",
    timeout=5,
) as response:
    status = json.loads(response.read().decode())

supervisor = status.get("supervisor") if isinstance(status, dict) else {}
active_id = supervisor.get("activeGenerationId")
generations = supervisor.get("generations") if isinstance(supervisor.get("generations"), dict) else {}
stale_pids = []
for generation_id, generation in generations.items():
    if generation_id == active_id or not isinstance(generation, dict):
        continue
    if generation.get("status") not in ("stopped", "failed"):
        continue
    pid = generation.get("pid")
    if isinstance(pid, int) and pid > 0:
        stale_pids.append(pid)

def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

for pid in stale_pids:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
deadline = time.time() + 2
while time.time() < deadline and any(pid_alive(pid) for pid in stale_pids):
    time.sleep(0.1)
for pid in stale_pids:
    if not pid_alive(pid):
        continue
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
print(json.dumps({"cleanedPids": stale_pids}))
'''.encode('utf-8')
    try:
        result = tart_python(vm_name, [str(remote_port)], script, timeout=30)
        output = result.stdout.decode('utf-8').strip()
        if output:
            print(f'cleaned stopped supervised generation processes: {output}')
    except Exception as exc:
        print(
            f'warning: failed to clean stopped supervised generation processes for {vm_name}: {exc}',
            file=sys.stderr,
        )

def refresh_guest_managed_launch_agent_if_idle(vm_name, expected_app_path, remote_port):
    script = f'''
set -e
label="ai.aglit.desktop.managed"
uid="$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
expected_executable={q(os.path.join(expected_app_path, 'Contents', 'MacOS', 'Aglit AI'))}
current_executable="$(launchctl print "gui/$uid/$label" 2>/dev/null | awk -F' = ' '/program = / {{ print $2; exit }}' || true)"
if [ "$current_executable" = "$expected_executable" ]; then
  echo "managed LaunchAgent already points at $expected_executable"
  exit 0
fi
drain_json="$(curl -fsS {q(f'http://127.0.0.1:{remote_port}/__aglit/runtime/drain-status')} 2>/dev/null || true)"
active_total="$(DRAIN_JSON="$drain_json" python3 -c 'import json, os; payload = os.environ.get("DRAIN_JSON") or "{{}}"; data = json.loads(payload) if payload else {{}}; print(sum(value for key in ("activeProviderInvocations", "activeTerminalSessions", "activeWebRtcSessions") for value in [data.get(key, 0)] if isinstance(value, int)))')"
if [ "$active_total" != "0" ]; then
  echo "managed LaunchAgent still points at ${{current_executable:-unknown}}; deferring reload because $active_total runtime session(s) are active"
  exit 0
fi
echo "reloading managed LaunchAgent from ${{current_executable:-unloaded}} to $expected_executable"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || launchctl unload -w "$plist" >/dev/null 2>&1 || true
deadline=$((SECONDS + 30))
while launchctl print "gui/$uid/$label" >/dev/null 2>&1 && [ "$SECONDS" -lt "$deadline" ]; do
  sleep 1
done
launchctl load -w "$plist" >/dev/null 2>&1 || launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1
deadline=$((SECONDS + 60))
while [ "$SECONDS" -lt "$deadline" ]; do
  loaded_executable="$(launchctl print "gui/$uid/$label" 2>/dev/null | awk -F' = ' '/program = / {{ print $2; exit }}' || true)"
  if [ "$loaded_executable" = "$expected_executable" ]; then
    exit 0
  fi
  sleep 1
done
echo "managed LaunchAgent did not load expected executable $expected_executable" >&2
launchctl print "gui/$uid/$label" >&2 || true
exit 1
'''
    try:
        tart_shell(vm_name, script, timeout=120)
    except Exception as exc:
        print(
            f'warning: failed to refresh managed LaunchAgent for {vm_name}: {exc}',
            file=sys.stderr,
        )

def promote_supervised_generation(vm_name, app_path, remote_port, generation_id):
    script = r'''
import json
import sys
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
payload = json.loads(sys.argv[2])
body = json.dumps(payload).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/promote",
    data=body,
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=480) as response:
        text = response.read().decode()
        if response.status != 200:
            raise RuntimeError(f"status={response.status} body={text[:400]!r}")
        print(text)
except urllib.error.HTTPError as error:
    text = error.read().decode()
    raise RuntimeError(f"status={error.code} body={text[:400]!r}")
'''.encode('utf-8')
    payload = json.dumps({'appPath': app_path, 'generationId': generation_id})
    result = tart_python(vm_name, [str(remote_port), payload], script, timeout=510)
    return json.loads(result.stdout.decode('utf-8'))

def install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(backup_app)}
if [ -d {q(target_app)} ]; then
  mv {q(target_app)} {q(backup_app)}
fi
mv {q(stage_app)} {q(target_app)}
''',
        timeout=60,
    )

def restore_supervised_canonical_app(vm_name, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
fi
''',
        timeout=60,
    )

def finalize_supervised_canonical_app(vm_name, stage_dir, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(stage_dir)}
if [ -d {q(backup_app)} ]; then
  echo "Preserving previous managed app backup during supervisor drain: {q(backup_app)}"
fi
''',
        timeout=30,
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

def install_chrome_file_url_policy(vm_name):
    tart_shell(
        vm_name,
        r'''
set -e
tmp_script="$(mktemp /tmp/aglit-chrome-file-policy.XXXXXX)"
	cat >"$tmp_script" <<-'AGLIT_CHROME_FILE_POLICY_PY'
import json
import os
import plistlib
import subprocess

known_ids = ["bbobmchijgohbkajmidhccpdgmdfinno", "eachkimkigjndnpfnaonddkfhpmahpkf"]

def discover_ids():
    roots = [
        os.path.expanduser("~/Library/Application Support/Google/Chrome"),
        os.path.expanduser("~/Library/Application Support/Chromium"),
    ]
    ids = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        for dirpath, _, filenames in os.walk(root):
            if "Preferences" not in filenames:
                continue
            try:
                with open(os.path.join(dirpath, "Preferences"), "r", encoding="utf-8") as handle:
                    prefs = json.load(handle)
            except Exception:
                continue
            settings = (((prefs.get("extensions") or {}).get("settings")) or {})
            if not isinstance(settings, dict):
                continue
            for extension_id, record in settings.items():
                if not isinstance(record, dict):
                    continue
                manifest = record.get("manifest") if isinstance(record.get("manifest"), dict) else {}
                path_value = record.get("path")
                if manifest.get("name") in {"Aglit AI", "Aglit AI (Dev)"} or (
                    isinstance(path_value, str) and "chrome-extension" in path_value
                ):
                    ids.append(extension_id)
    return ids

extension_ids = sorted({*known_ids, *discover_ids()})
policy_path = "/Library/Preferences/com.google.Chrome.plist"
payload = {}
if os.path.exists(policy_path):
    try:
        with open(policy_path, "rb") as handle:
            loaded = plistlib.load(handle)
        if isinstance(loaded, dict):
            payload = loaded
    except Exception:
        payload = {}
settings = payload.get("ExtensionSettings")
if not isinstance(settings, dict):
    settings = {}
for extension_id in extension_ids:
    record = settings.get(extension_id)
    if not isinstance(record, dict):
        record = {}
    record["file_url_navigation_allowed"] = True
    settings[extension_id] = record
payload["ExtensionSettings"] = settings
tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"
with open(tmp_path, "wb") as handle:
    plistlib.dump(payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", tmp_path, policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", policy_path], check=False)
print("Installed Chrome file URL policy for extension ids: " + ", ".join(extension_ids))
	AGLIT_CHROME_FILE_POLICY_PY
/usr/bin/python3 "$tmp_script"
rm -f "$tmp_script"
''',
        timeout=20,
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

def seed_guest_managed_accounts(vm_name, guest):
    accounts_b64 = guest.get('accountCredentialsBase64') or ''
    if not accounts_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    device_id = guest.get('deviceId') or ''
    tart_python(
        vm_name,
        [app_support_name, device_id, accounts_b64],
        managed_account_seed_script,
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
''',
        timeout=20,
    )

def guest_target_app_exists(vm_name, target_app):
    try:
        tart_shell(vm_name, f'test -d {q(target_app)}', timeout=10)
        return True
    except Exception:
        return False

def assert_guest_managed_launch_agent(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
plist="$HOME/Library/LaunchAgents/$label.plist"
managed_app_path="/Applications/Aglit AI.app"
launch_agent_ready() {
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}
deadline=$((SECONDS + 60))
while [ "$SECONDS" -lt "$deadline" ]; do
  if launch_agent_ready; then
    exit 0
  fi
  if [ -f "$plist" ]; then
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || launchctl load -w "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  fi
  sleep 2
done
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=75,
    )

def install_guest_managed_launch_agent(
    vm_name,
    app_path,
    device_id,
    device_name,
    email_task_triggers_enabled,
    managed_workspace_ids,
    restart_launch_agent=True,
):
    label = 'ai.aglit.desktop.managed'
    managed_workspace_ids_csv = ','.join(
        str(workspace_id).strip()
        for workspace_id in (managed_workspace_ids or [])
        if str(workspace_id).strip()
    )
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_CLOUDFLARE_TURN_KEY_ID={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', ''))} AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', ''))} AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy'))} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', 'http://127.0.0.1:49281/v1'))} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

app_path = os.environ['AGLIT_MANAGED_APP_PATH']
device_id = os.environ['AGLIT_MANAGED_DEVICE_ID']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
managed_workspace_ids = os.environ['AGLIT_MANAGED_WORKSPACE_IDS']
cloudflare_turn_key_id = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', '').strip()
cloudflare_turn_key_api_token = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', '').strip()
cloudflare_turn_ttl_seconds = os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', '').strip()
proxy_dummy_token = os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', '').strip()
local_model_proxy_base_url = os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', '').strip()
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--aglit-runtime-supervisor',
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
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
        'AGLIT_MANAGED_DEVICE_ID': device_id,
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
        'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
    }},
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}}
if cloudflare_turn_key_id and cloudflare_turn_key_api_token:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_KEY_ID'] = cloudflare_turn_key_id
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN'] = cloudflare_turn_key_api_token
    if cloudflare_turn_ttl_seconds:
        payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_TTL_SECONDS'] = cloudflare_turn_ttl_seconds
if proxy_dummy_token:
    payload['EnvironmentVariables']['AGLIT_PROXY_DUMMY_TOKEN'] = proxy_dummy_token
if local_model_proxy_base_url:
    payload['EnvironmentVariables']['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'] = local_model_proxy_base_url
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
	managed_app_path={q(app_path)}
	seed_managed_tcc_db() {{
	  tcc_db="$1"
	  [ -f "$tcc_db" ] || return 0
	  sqlite_bin="$(command -v sqlite3 || true)"
	  [ -n "$sqlite_bin" ] || return 0
	  sqlite_sudo=""
	  if [ ! -w "$tcc_db" ]; then
	    if command -v sudo >/dev/null 2>&1 && sudo -n "$sqlite_bin" "$tcc_db" "pragma table_info(access);" >/dev/null 2>&1; then
	      sqlite_sudo="sudo -n"
	    else
	      echo "Unable to seed managed TCC DB without write access: $tcc_db" >&2
	      return 0
	    fi
	  fi
	  run_tcc_sql() {{
	    if [ -n "$sqlite_sudo" ]; then
	      sudo -n "$sqlite_bin" "$tcc_db" "$1"
	    else
	      "$sqlite_bin" "$tcc_db" "$1"
	    fi
	  }}
	  tcc_now="$(date +%s)"
	  has_last_reminded="$(run_tcc_sql "pragma table_info(access);" 2>/dev/null | awk -F'|' '$2 == "last_reminded" {{ print "1"; exit }}')"
  csreq_hex_for_client() {{
    client_path="$1"
    [ -e "$client_path" ] || return 0
    designated_req="$(codesign -dr - "$client_path" 2>&1 | awk -F ' => ' '/designated/ {{ print $2; exit }}')"
    [ -n "$designated_req" ] || return 0
    csreq_path="/tmp/aglit-managed-tcc-csreq-$$.bin"
    rm -f "$csreq_path"
    /usr/bin/csreq -r="$designated_req" -b "$csreq_path" >/dev/null 2>&1 || return 0
    if command -v xxd >/dev/null 2>&1; then
      xxd -p "$csreq_path" | tr -d '\n'
    else
      od -An -tx1 -v "$csreq_path" | tr -d ' \n'
    fi
    rm -f "$csreq_path"
  }}
  codesign_identifier_for_client() {{
    client_path="$1"
    [ -e "$client_path" ] || return 0
    codesign -dv --verbose=4 "$client_path" 2>&1 | awk -F= '/^Identifier=/ {{ print $2; exit }}'
  }}
  insert_tcc_allow() {{
    service="$1"
    client="$2"
    client_type="$3"
    csreq_hex="${{4:-}}"
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    if [ -n "$csreq_hex" ]; then
	      if [ "$has_last_reminded" = "1" ]; then
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified,last_reminded) values ('$service','$escaped_client',$client_type,2,3,1,X'$csreq_hex',0,'UNUSED',0,$tcc_now,$tcc_now);" || true
	      else
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('$service','$escaped_client',$client_type,2,3,1,X'$csreq_hex',0,'UNUSED',0,$tcc_now);" || true
	      fi
	    else
	      if [ "$has_last_reminded" = "1" ]; then
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified,last_reminded) values ('$service','$escaped_client',$client_type,2,3,1,0,'UNUSED',0,$tcc_now,$tcc_now);" || true
	      else
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('$service','$escaped_client',$client_type,2,3,1,0,'UNUSED',0,$tcc_now);" || true
	      fi
	    fi
	  }}
	  app_exe="$managed_app_path/Contents/MacOS/Aglit AI"
	  app_bundle="$managed_app_path"
	  helper_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
	  helper_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper.app"
	  renderer_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
	  renderer_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app"
	  gpu_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app/Contents/MacOS/Aglit AI Helper (GPU)"
	  gpu_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app"
	  screen_helper_bundle_id="ai.aglit.desktop.screen-capture-helper"
	  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  legacy_screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
	  app_dir_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  app_dir_legacy_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper"
	  tart_guest_agent="$(command -v tart-guest-agent || true)"
	  tart_guest_agent_resolved=""
	  if [ -n "$tart_guest_agent" ] && [ -e "$tart_guest_agent" ]; then
	    tart_guest_agent_resolved="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$tart_guest_agent" 2>/dev/null || true)"
	  fi
	  for helper_candidate in "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper"; do
	    if [ -e "$helper_candidate" ]; then
	      screen_helper="$helper_candidate"
	      break
	    fi
	  done
	  screen_helper_csreq_hex=""
	  screen_helper_signed_id=""
	  if [ -e "$screen_helper" ]; then
	    screen_helper_csreq_hex="$(csreq_hex_for_client "$screen_helper")"
	    screen_helper_signed_id="$(codesign_identifier_for_client "$screen_helper")"
	  fi
	  for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServiceMicrophone kTCCServicePostEvent; do
	    for client_pair in \
	      "ai.aglit.desktop|$app_bundle" \
	      "ai.aglit.desktop.helper|$helper_bundle" \
	      "ai.aglit.desktop.helper.GPU|$gpu_bundle" \
	      "ai.aglit.desktop.helper.Renderer|$renderer_bundle"; do
	      client="${{client_pair%%|*}}"
	      bundle_path="${{client_pair#*|}}"
	      csreq_hex=""
	      [ -e "$bundle_path" ] && csreq_hex="$(csreq_hex_for_client "$bundle_path")"
	      insert_tcc_allow "$service" "$client" 0 "$csreq_hex"
	    done
	    if [ -n "$screen_helper_csreq_hex" ]; then
	      insert_tcc_allow "$service" "$screen_helper_bundle_id" 0 "$screen_helper_csreq_hex"
	      insert_tcc_allow "$service" "screen-capture-helper" 0 "$screen_helper_csreq_hex"
	      if [ -n "$screen_helper_signed_id" ] && [ "$screen_helper_signed_id" != "$screen_helper_bundle_id" ] && [ "$screen_helper_signed_id" != "screen-capture-helper" ]; then
	        insert_tcc_allow "$service" "$screen_helper_signed_id" 0 "$screen_helper_csreq_hex"
	      fi
	    fi
	    for client in "$app_bundle" "$helper_bundle" "$renderer_bundle" "$gpu_bundle" "$app_exe" "$helper_exe" "$renderer_exe" "$gpu_exe" "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper" "$tart_guest_agent" "$tart_guest_agent_resolved"; do
	      [ -e "$client" ] || continue
	      csreq_hex="$(csreq_hex_for_client "$client")"
	      insert_tcc_allow "$service" "$client" 1 "$csreq_hex"
    done
  done
	  for client_pair in \
	    "ai.aglit.desktop|$app_bundle" \
	    "ai.aglit.desktop.helper|$helper_bundle" \
	    "ai.aglit.desktop.helper.GPU|$gpu_bundle" \
	    "ai.aglit.desktop.helper.Renderer|$renderer_bundle"; do
	    client="${{client_pair%%|*}}"
	    bundle_path="${{client_pair#*|}}"
	    csreq_hex=""
	    [ -e "$bundle_path" ] && csreq_hex="$(csreq_hex_for_client "$bundle_path")"
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    if [ -n "$csreq_hex" ]; then
	      run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',0,2,4,1,X'$csreq_hex',0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	    else
	      run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',0,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	    fi
	  done
	  for client in "$app_bundle" "$helper_bundle" "$renderer_bundle" "$gpu_bundle" "$app_exe" "$helper_exe" "$renderer_exe" "$gpu_exe" "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper" "$tart_guest_agent" "$tart_guest_agent_resolved"; do
	    [ -e "$client" ] || continue
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',1,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	  done
	}}
	seed_managed_tcc_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" || true
	seed_managed_tcc_db "/Library/Application Support/com.apple.TCC/TCC.db" || true
	killall tccd >/dev/null 2>&1 || sudo -n killall tccd >/dev/null 2>&1 || true
	verify_screen_capture_helper_trust() {{
	  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  legacy_screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
	  app_dir_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  app_dir_legacy_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper"
	  for helper_candidate in "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper"; do
	    if [ -x "$helper_candidate" ]; then
	      screen_helper="$helper_candidate"
	      break
	    fi
	  done
	  if [ ! -x "$screen_helper" ]; then
	    echo "Managed macOS input helper app is missing or not executable: $screen_helper" >&2
	    return 1
	  fi
	  helper_codesign_target="$screen_helper"
	  case "$screen_helper" in
	    */screen-capture-helper.app/Contents/MacOS/screen-capture-helper)
	      helper_codesign_target="${{screen_helper%/Contents/MacOS/screen-capture-helper}}"
	      ;;
	  esac
	  helper_identifier="$(codesign -dv --verbose=4 "$helper_codesign_target" 2>&1 | awk -F= '/^Identifier=/ {{ print $2; exit }}')"
	  if [ -z "$helper_identifier" ]; then
	    echo "Managed macOS input helper has missing code signing identifier" >&2
	    return 1
	  fi
	  sqlite_bin="$(command -v sqlite3 || true)"
	  [ -n "$sqlite_bin" ] || return 0
	  escaped_helper="$(printf "%s" "$screen_helper" | sed "s/'/''/g")"
	  for tcc_db in "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "/Library/Application Support/com.apple.TCC/TCC.db"; do
	    [ -f "$tcc_db" ] || continue
	    if [ -w "$tcc_db" ]; then
	      helper_rows="$("$sqlite_bin" "$tcc_db" "select count(*) from access where service='kTCCServiceAccessibility' and auth_value=2 and ((client='ai.aglit.desktop.screen-capture-helper' and client_type=0) or (client='screen-capture-helper' and client_type=0) or (client='$helper_identifier' and client_type=0) or (client='$escaped_helper' and client_type=1));" 2>/dev/null || echo 0)"
	    elif command -v sudo >/dev/null 2>&1 && sudo -n "$sqlite_bin" "$tcc_db" "pragma table_info(access);" >/dev/null 2>&1; then
	      helper_rows="$(sudo -n "$sqlite_bin" "$tcc_db" "select count(*) from access where service='kTCCServiceAccessibility' and auth_value=2 and ((client='ai.aglit.desktop.screen-capture-helper' and client_type=0) or (client='screen-capture-helper' and client_type=0) or (client='$helper_identifier' and client_type=0) or (client='$escaped_helper' and client_type=1));" 2>/dev/null || echo 0)"
	    else
	      echo "Unable to verify managed macOS input helper TCC rows without write/read access: $tcc_db" >&2
	      return 1
	    fi
	    case "$helper_rows" in ''|*[!0-9]*) helper_rows=0 ;; esac
	    if [ "$helper_rows" -lt 2 ]; then
	      echo "Managed macOS input helper TCC Accessibility rows are missing in $tcc_db" >&2
	      return 1
	    fi
	  done
	}}
	verify_screen_capture_helper_trust
	restart_launch_agent={q('1' if restart_launch_agent else '0')}
	if [ "$restart_launch_agent" != "1" ]; then
	  exit 0
	fi
	for key in \
  SERVER_PORT \
  REMOTE_ACCESS_SERVER_PORT \
  REMOTE_CHAT_PORT \
  REMOTE_WEBHOOK_PORT \
  ELECTRON_BRIDGE_PORT \
  AGLIT_ALLOW_MULTIPLE_INSTANCES \
  AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT \
  AGLIT_USER_DATA_PATH
do
  launchctl unsetenv "$key" >/dev/null 2>&1 || true
done
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
for attempt in 1 2 3 4 5 6 7 8 9 10; do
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
        timeout=40,
    )
    if restart_launch_agent:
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

def stop_guest_app_path_processes(vm_name, app_path):
    tart_shell(vm_name, f'pkill -f {q(app_path)} || true', timeout=20)

def clear_guest_launch_env_overrides(vm_name):
    keys = [
        'SERVER_PORT',
        'REMOTE_ACCESS_SERVER_PORT',
        'REMOTE_CHAT_PORT',
        'REMOTE_WEBHOOK_PORT',
        'ELECTRON_BRIDGE_PORT',
        'AGLIT_ALLOW_MULTIPLE_INSTANCES',
        'NODE_ENV',
        'AGLIT_RUNTIME_MODE',
        'AGLIT_IS_PACKAGED',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID',
        'AGLIT_MANAGED_DEVICE_ID',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED',
        'AGLIT_MANAGED_WORKSPACE_IDS',
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT',
        'AGLIT_USER_DATA_PATH',
        'AGLIT_PROXY_DUMMY_TOKEN',
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
    ]
    tart_shell(
        vm_name,
        'set +e\n' + '\n'.join(f'launchctl unsetenv {q(key)}' for key in keys),
        timeout=20,
    )

def open_guest_app(vm_name, app_path, env_overrides=None):
    env_overrides = env_overrides or {}
    env = {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy'),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get(
            'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
            'http://127.0.0.1:49281/v1',
        ),
        **{str(key): str(value) for key, value in env_overrides.items()},
    }
    env_lines = '\n'.join(f'launchctl setenv {q(key)} {q(value)}' for key, value in env.items())
    tart_shell(
        vm_name,
        f'''
set -e
{env_lines}
open -n {q(app_path)} --args --aglit-managed-start-hidden
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app):
    fallback_stage_app = os.path.join(stage_dir, 'Aglit AI.app')
    rollback_command = f'''
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
elif [ ! -d {q(target_app)} ] && [ -d {q(fallback_stage_app)} ]; then
  mv {q(fallback_stage_app)} {q(target_app)}
fi
rm -rf {q(stage_dir)}
if [ -d {q(target_app)} ]; then
  uid="$(id -u)"
  label="ai.aglit.desktop.managed"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  launchctl setenv AGLIT_SDK_XPC_ONLY 0
  launchctl setenv AGLIT_MANAGED_DEVICE 1
  launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 0
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  launchctl setenv AGLIT_SKIP_STARTUP_RUNTIME_ENSURE 1
  launchctl setenv AGLIT_PROXY_DUMMY_TOKEN local-signed-proxy
  launchctl setenv AGLIT_LOCAL_MODEL_PROXY_BASE_URL http://127.0.0.1:49281/v1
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

if delta_js_only:
    for guest in guest_targets:
        ensure_vm_running(guest['vmName'])
        ensure_guest_display_capture_ready(guest['vmName'])
        if not guest_target_app_exists(guest['vmName'], target_app):
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break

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
        supervisor_port = int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118'))
        slug = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name or device_id or 'guest')
        stage_dir = os.path.join(deploy_root, f'{deploy_id}-{slug}.stage')
        stage_app = os.path.join(stage_dir, 'Aglit AI.app')
        backup_app = os.path.join(deploy_root, 'backups', f'Aglit AI-{deploy_id}-{slug}.app')
        asar_backup = None
        unpack_backup = None
        frameworks_backup = None
        supervised_promote_attempted = False
        supervised_canonical_replaced = False
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        ensure_guest_display_capture_ready(vm_name)
        try:
            seed_remote_access_device(vm_name, device_id, device_name)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            remove_guest_duplicate_apps(vm_name, target_app)
            target_exists = guest_target_app_exists(vm_name, target_app)
            if (delta_js_only or delta_unpacked_runtime_only) and not target_exists:
                print('canonical app is missing; falling back to full bundle install path')
                if not os.path.exists(http_archive_path):
                    run(
                        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
                        timeout=60 * 60,
                    )
                use_asar_patch = False
            else:
                free_kib = guest_free_kib(vm_name)
                use_asar_patch = delta_js_only or free_kib < (6 * 1024 * 1024)
            if use_asar_patch:
                if not allow_unsupervised_cutover:
                    raise RuntimeError(
                        'refusing unsafe in-place mac delta deploy; stage a full bundle through '
                        'the runtime supervisor or pass --allow-unsupervised-cutover for a one-time bootstrap'
                    )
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
                    device_id,
                    device_name,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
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

                supervisor_state = supervisor_status(vm_name, supervisor_port)
                if supervisor_available(supervisor_state):
                    generation_id = re.sub(r'[^A-Za-z0-9._-]+', '-', f'{deploy_id}-{slug}')
                    print(f'promoting staged app through runtime supervisor generation {generation_id}')
                    supervised_promote_attempted = True
                    promotion_result = promote_supervised_generation(
                        vm_name,
                        stage_app,
                        supervisor_port,
                        generation_id,
                    )
                    promoted_generation = (
                        promotion_result.get('generation')
                        if isinstance(promotion_result, dict)
                        else None
                    )
                    promoted_app_path = (
                        promoted_generation.get('appPath')
                        if isinstance(promoted_generation, dict)
                        and isinstance(promoted_generation.get('appPath'), str)
                        and promoted_generation.get('appPath').strip()
                        else stage_app
                    )
                    install_guest_managed_launch_agent(
                        vm_name,
                        promoted_app_path,
                        device_id,
                        device_name,
                        email_task_triggers_enabled,
                        guest.get('managedWorkspaceIds') or [],
                        restart_launch_agent=False,
                    )
                    tart_shell(
                        vm_name,
                        f'''
set -e
mkdir -p {q(deploy_root)}/current
printf '%s\\n' {q(promoted_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
''',
                        timeout=20,
                    )
                    cleanup_stopped_supervised_generation_processes(vm_name, supervisor_port)
                    refresh_guest_managed_launch_agent_if_idle(
                        vm_name,
                        promoted_app_path,
                        supervisor_port,
                    )
                else:
                    if not allow_unsupervised_cutover:
                        raise RuntimeError(
                            'runtime supervisor is unavailable; refusing legacy mac stop/start cutover. '
                            'Deploy once with --allow-unsupervised-cutover to bootstrap the supervisor, '
                            'then future deploys will promote through the app-level supervisor.'
                        )
                    candidate_remote_port = remote_port + 200
                    candidate_main_port = candidate_remote_port - 1
                    print(
                        f'preflighting staged app on isolated ports '
                        f'{candidate_main_port}/{candidate_remote_port} before stopping active app'
                    )
                    try:
                        managed_runtime_env = {
                            'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
                            'AGLIT_MANAGED_DEVICE_ID': device_id,
                            'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
                            'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': '1' if email_task_triggers_enabled else '0',
                            'AGLIT_MANAGED_WORKSPACE_IDS': ','.join(guest.get('managedWorkspaceIds') or []),
                            'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': os.path.join(stage_app, 'Contents', 'Resources', 'workspaces'),
                        }
                        preflight_env = {
                            **managed_runtime_env,
                            'AGLIT_USER_DATA_PATH': os.path.join(stage_dir, 'preflight-user-data'),
                        }
                        open_guest_app(
                            vm_name,
                            stage_app,
                            {
                                **preflight_env,
                                'AGLIT_ALLOW_MULTIPLE_INSTANCES': '1',
                                'SERVER_PORT': candidate_main_port,
                                'REMOTE_ACCESS_SERVER_PORT': candidate_remote_port,
                                'REMOTE_CHAT_PORT': candidate_remote_port + 1,
                                'REMOTE_WEBHOOK_PORT': candidate_remote_port + 2,
                                'ELECTRON_BRIDGE_PORT': candidate_remote_port + 3,
                            },
                        )
                        try:
                            smoke_check(vm_name, stage_app, candidate_remote_port)
                        except Exception as preflight_exc:
                            print(
                                'isolated staged preflight failed before legacy bootstrap cutover; '
                                f'continuing under --allow-unsupervised-cutover with post-cutover rollback safety: {preflight_exc}'
                            )
                    finally:
                        stop_guest_app_path_processes(vm_name, stage_app)
                        clear_guest_launch_env_overrides(vm_name)
                        tart_shell(
                            vm_name,
                            f'rm -rf {q(os.path.join(stage_dir, "preflight-user-data"))}',
                            timeout=20,
                            check=False,
                        )

                    stop_guest_processes(vm_name)
                    open_guest_app(vm_name, stage_app, managed_runtime_env)
                    smoke_check(vm_name, stage_app, remote_port)
                    stop_guest_processes(vm_name, f'{stage_app}/Contents/MacOS/Aglit AI')
                    clear_guest_launch_env_overrides(vm_name)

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
                        device_id,
                        device_name,
                        email_task_triggers_enabled,
                        guest.get('managedWorkspaceIds') or [],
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
            if supervised_promote_attempted:
                if supervised_canonical_replaced:
                    try:
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                    except Exception:
                        pass
                print('supervised promotion failed or became uncertain; preserving existing active generation and staged app')
            else:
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
host_identifier = os.environ.get('HOST_FANOUT_HOST_IDENTIFIER', '')
deploy_temp_suffix = re.sub(r'[^A-Za-z0-9._-]', '-', f'{deploy_id}-{host_identifier}')
host_payload_root = os.environ['HOST_FANOUT_PAYLOAD_ROOT']
host_payload_name = os.environ['HOST_FANOUT_PAYLOAD_NAME']
target_app = os.environ['HOST_FANOUT_TARGET_APP']
smoke_wait_seconds = int(os.environ['HOST_FANOUT_SMOKE_WAIT_SECONDS'])
guest_targets = json.loads(base64.b64decode(os.environ['HOST_FANOUT_GUEST_TARGETS_B64']).decode('utf-8'))
sign_staged_app = os.environ['HOST_FANOUT_SIGN_STAGED_APP'] == '1'
sign_identity = os.environ['HOST_FANOUT_SIGN_IDENTITY']
delta_js_only = os.environ.get('HOST_FANOUT_DELTA_JS_ONLY') == '1'
delta_unpacked_runtime_only = os.environ.get('HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY') == '1'
allow_unsupervised_cutover = os.environ.get('HOST_FANOUT_ALLOW_UNSUPERVISED_CUTOVER') == '1'
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1920x1200px').strip() or '1920x1200px'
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
effective_remote_port = remote_port
start = time.time()
proc_pattern = f"{app_path}/Contents/MacOS/Aglit AI"

def has_process():
    result = subprocess.run(
        ["pgrep", "-f", proc_pattern],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0

def read_json(url, timeout=3):
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=3) as response:
        body = response.read().decode()
        data = json.loads(body)
        return response.status, body, data

def resolve_supervised_remote_port():
    try:
        status, _, data = read_json(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status", timeout=5)
    except Exception:
        return None
    if status != 200 or not data.get("success"):
        return None
    supervisor = data.get("supervisor") if isinstance(data.get("supervisor"), dict) else {}
    active_generation_id = supervisor.get("activeGenerationId")
    generations = supervisor.get("generations") if isinstance(supervisor.get("generations"), dict) else {}
    active_generation = generations.get(active_generation_id) if active_generation_id else None
    if not isinstance(active_generation, dict):
        return None
    try:
        return int(active_generation.get("remotePort") or 0) or None
    except Exception:
        return None

def check_health():
    global effective_remote_port
    try:
        status, body, data = read_json(f"http://127.0.0.1:{health_port}/health")
        if status == 200 and data.get("status") == "ok":
            effective_remote_port = remote_port
            return
        raise RuntimeError(f"health unexpected: status={status} body={body[:200]!r}")
    except Exception as direct_exc:
        status, body, data = read_json(f"http://127.0.0.1:{remote_port}/health")
        upstream = data.get("upstreamHealth") if isinstance(data.get("upstreamHealth"), dict) else None
        if (
            status == 200
            and data.get("status") == "ok"
            and data.get("server") == "deploy-supervisor"
            and upstream
            and upstream.get("status") == "ok"
        ):
            supervised_remote_port = resolve_supervised_remote_port()
            if supervised_remote_port:
                effective_remote_port = supervised_remote_port
            return
        if status == 200 and data.get("status") == "ok":
            effective_remote_port = remote_port
            return
        raise RuntimeError(
            f"health unexpected: direct={direct_exc} supervisor_status={status} body={body[:200]!r}"
        )

def check_auth():
    auth_paths = [
        "/remote-access/workspaces/api/auth",
        "/remote-access/api/auth",
    ]
    last_status = None
    last_body = ""
    for auth_path in auth_paths:
        url = (
            f"http://127.0.0.1:{effective_remote_port}{auth_path}"
            "?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent"
        )
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as response:
                body = response.read().decode()
                status = response.status
        except urllib.error.HTTPError as error:
            body = error.read().decode()
            status = error.code
        if status == 200:
            return
        try:
            json.loads(body)
        except Exception:
            last_status = status
            last_body = body
            continue
        if status in (401, 403):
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

settings['remoteAccessDeviceId'] = device_id
settings['runInVirtualMachine'] = True
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['managedStartHidden'] = True
settings['toolApprovalMode'] = 'intelligent'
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

managed_account_seed_script = r'''
import base64
import os
import stat
import sys

app_support_name = sys.argv[1]
device_id = sys.argv[2]
accounts_b64 = sys.argv[3]

if not accounts_b64:
    raise SystemExit(0)

accounts_bytes = base64.b64decode(accounts_b64.encode('utf-8'))
accounts_dir = os.path.expanduser(
    os.path.join('~/Library/Application Support', app_support_name, 'managed-accounts', device_id)
)
os.makedirs(accounts_dir, exist_ok=True)
accounts_path = os.path.join(accounts_dir, 'accounts.json')
with open(accounts_path, 'wb') as handle:
    handle.write(accounts_bytes)
os.chmod(accounts_path, stat.S_IRUSR | stat.S_IWUSR)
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
        '--aglit-runtime-supervisor',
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
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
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
    openai_node_modules = os.path.join(host_runtime_root, 'node_modules', '@openai')
    codex_package = os.path.join(openai_node_modules, 'codex')
    if os.path.isdir(codex_package):
        runtime_entries.append(os.path.join('node_modules', '@openai', 'codex'))
    if os.path.isdir(openai_node_modules):
        for entry in sorted(os.listdir(openai_node_modules)):
            if entry.startswith('codex-darwin-') and os.path.isdir(os.path.join(openai_node_modules, entry)):
                runtime_entries.append(os.path.join('node_modules', '@openai', entry))
    bundled_workspaces = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'workspaces',
    )
    temp_workspace_name = f'__aglit_bundled_workspaces-{deploy_temp_suffix}'
    temp_workspace_entry = os.path.join(host_runtime_root, temp_workspace_name)
    if os.path.isdir(bundled_workspaces):
        if os.path.exists(temp_workspace_entry):
            shutil.rmtree(temp_workspace_entry)
        shutil.copytree(bundled_workspaces, temp_workspace_entry)
        runtime_entries.append(temp_workspace_name)
    bundled_action_tools = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'action-tools',
    )
    temp_action_tools_name = f'__aglit_action_tools-{deploy_temp_suffix}'
    temp_action_tools_entry = os.path.join(host_runtime_root, temp_action_tools_name)
    if os.path.isdir(bundled_action_tools):
        if os.path.exists(temp_action_tools_entry):
            shutil.rmtree(temp_action_tools_entry)
        shutil.copytree(bundled_action_tools, temp_action_tools_entry)
        runtime_entries.append(temp_action_tools_name)
    bundled_chrome_extension = os.path.join(
        host_payload_root,
        host_payload_name,
        'Contents',
        'Resources',
        'chrome-extension',
    )
    temp_chrome_extension_name = f'__aglit_chrome_extension-{deploy_temp_suffix}'
    temp_chrome_extension_entry = os.path.join(host_runtime_root, temp_chrome_extension_name)
    if os.path.isdir(bundled_chrome_extension):
        if os.path.exists(temp_chrome_extension_entry):
            shutil.rmtree(temp_chrome_extension_entry)
        shutil.copytree(bundled_chrome_extension, temp_chrome_extension_entry)
        runtime_entries.append(temp_chrome_extension_name)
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
    if os.path.isdir(temp_chrome_extension_entry):
        shutil.rmtree(temp_chrome_extension_entry)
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

def open_tart_host_ui():
    if sys.platform != 'darwin':
        return
    run(['open', '-ga', 'Tart'], timeout=20, check=False)

def start_tart_vm(vm_name, *, use_vnc=False):
    if not use_vnc:
        open_tart_host_ui()
    args = [tart, 'run']
    if use_vnc:
        args.append('--vnc')
    args.append(vm_name)
    subprocess.Popen(
        args,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )

def ensure_vm_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            tart_shell(vm_name, 'true', timeout=15)
            return
        except Exception:
            run([tart, 'stop', vm_name], timeout=60)
            wait_until_vm_stopped(vm_name)
    start_tart_vm(vm_name)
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
            return
        except Exception as exc:
            last_error = str(exc)
            time.sleep(2)
    raise RuntimeError(
        f'Timed out waiting for Tart guest agent in "{vm_name}" to become ready: {last_error}'
    )

def assert_guest_display_capture_ready(vm_name):
    result = tart_shell(
        vm_name,
        r'''
set -e
framebuffers="$(ioreg -r -c IOFramebuffer 2>/dev/null | grep -c IOFramebuffer || true)"
display_connects="$(ioreg -r -c IODisplayConnect 2>/dev/null | grep -c IODisplayConnect || true)"
displays="$(system_profiler SPDisplaysDataType -detailLevel mini 2>/dev/null | grep -E "Display Type|Resolution|Chipset Model" || true)"
paravirt_display="$(ioreg -l 2>/dev/null | grep -c AppleParavirtDisplay || true)"
window_server="$(pgrep -x WindowServer 2>/dev/null | wc -l | tr -d ' ')"
capture_path="/tmp/aglit-managed-display-preflight.png"
capture_error_path="/tmp/aglit-managed-display-preflight.err"
rm -f "$capture_path" "$capture_error_path"
if /usr/sbin/screencapture -x "$capture_path" >"$capture_error_path" 2>&1 && [ -s "$capture_path" ]; then
  exit 0
fi
capture_error="$(cat "$capture_error_path" 2>/dev/null || true)"
if [ "${paravirt_display:-0}" -gt 0 ] && [ "${window_server:-0}" -gt 0 ]; then
  printf 'Managed Mac guest display preflight warning: screencapture did not produce a non-empty file, but WindowServer and AppleParavirtDisplay are present (IOFramebuffer=%s IODisplayConnect=%s error=%s displays=%s)\n' "$framebuffers" "$display_connects" "$capture_error" "$displays" >&2
  exit 0
fi
printf 'Managed Mac guest has no captureable display surface (IOFramebuffer=%s IODisplayConnect=%s AppleParavirtDisplay=%s WindowServer=%s screencapture=0 error=%s displays=%s)\n' "$framebuffers" "$display_connects" "$paravirt_display" "$window_server" "$capture_error" "$displays" >&2
exit 64
''',
        timeout=25,
        check=False,
    )
    if result.returncode == 0:
        return
    stderr_text = result.stderr.decode(errors='replace').strip()
    stdout_text = result.stdout.decode(errors='replace').strip()
    detail = stderr_text or stdout_text or f'exit code {result.returncode}'
    raise RuntimeError(detail)

def wait_for_guest_agent(vm_name, timeout_s=180):
    deadline = time.time() + timeout_s
    last_error = 'guest agent not ready'
    while time.time() < deadline:
        try:
            info = tart_get(vm_name)
            if info.get('Running') is True:
                tart_shell(vm_name, 'true', timeout=10)
                sync_vm_guest_time(vm_name)
                return
        except Exception as exc:
            last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart guest agent in "{vm_name}" to boot: {last_error}')

def recover_guest_display_capture(vm_name, reason):
    print(f'  capture preflight failed for {vm_name}; restarting Tart display surface: {reason}')
    run([tart, 'stop', vm_name], timeout=90, check=False)
    wait_until_vm_stopped(vm_name)
    run([tart, 'set', vm_name, '--display', capture_display], timeout=60)
    run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)
    start_tart_vm(vm_name)
    wait_for_guest_agent(vm_name)
    try:
        assert_guest_display_capture_ready(vm_name)
        return
    except Exception as exc:
        print(f'  built-in Tart display did not recover capture for {vm_name}; retrying with Tart VNC: {exc}')
    run([tart, 'stop', vm_name], timeout=90, check=False)
    wait_until_vm_stopped(vm_name)
    start_tart_vm(vm_name, use_vnc=True)
    wait_for_guest_agent(vm_name)
    assert_guest_display_capture_ready(vm_name)

def ensure_guest_display_capture_ready(vm_name):
    try:
        assert_guest_display_capture_ready(vm_name)
    except Exception as exc:
        recover_guest_display_capture(vm_name, str(exc))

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
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<tart-python>", "exec"))'
    )
    return run(
        [tart, 'exec', vm_name, 'python3', '-c', runner, encoded_script, *argv],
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
archive_tmp="$guest_stage_dir/.payload-$archive_name"
fetched=0
for host_ip in {host_candidates}; do
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/$archive_name" >/dev/null 2>&1; then
    for attempt in 1 2 3; do
      rm -f "$archive_tmp"
      if curl --connect-timeout 3 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
        tar -xf "$archive_tmp" -C "$guest_stage_dir"
        fetched=1
        break
      fi
      echo "payload fetch attempt $attempt from $host_ip failed; retrying" >&2
      sleep 2
    done
    [ "$fetched" = "1" ] && break
  fi
done
rm -f "$archive_tmp"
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
    if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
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
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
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
uid="$(id -u)"
label="ai.aglit.desktop.managed"
matching_process_exists() {{
  pattern="$1"
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "$PPID" ] && continue
    return 0
  done <<EOF
$(pgrep -f "$pattern" 2>/dev/null || true)
EOF
  return 1
}}
terminate_matching_processes() {{
  pattern="$1"
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    [ "$pid" = "$$" ] && continue
    [ "$pid" = "$PPID" ] && continue
    kill "$pid" >/dev/null 2>&1 || true
  done <<EOF
$(pgrep -f "$pattern" 2>/dev/null || true)
EOF
}}
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
terminate_matching_processes "$target_app_path/Contents/MacOS/Aglit AI"
terminate_matching_processes 'Aglit AI'
terminate_matching_processes 'chrome-native-host'
terminate_matching_processes 'screen-capture-helper'
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! matching_process_exists "$target_app_path/Contents/MacOS/Aglit AI" &&
     ! matching_process_exists 'chrome-native-host' &&
     ! matching_process_exists 'screen-capture-helper'; then
    break
  fi
  sleep 0.5
done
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
if [ -d "$temp_unpack_root/node_modules/@openai" ]; then
  mkdir -p "$target_unpacked_parent/node_modules/@openai"
  for package_dir in "$temp_unpack_root"/node_modules/@openai/*; do
    [ -d "$package_dir" ] || continue
    package_name="$(basename "$package_dir")"
    rm -rf "$target_unpacked_parent/node_modules/@openai/$package_name"
    mv "$package_dir" "$target_unpacked_parent/node_modules/@openai/$package_name"
  done
  rmdir "$temp_unpack_root/node_modules/@openai" 2>/dev/null || true
  rmdir "$temp_unpack_root/node_modules" 2>/dev/null || true
fi
workspace_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_bundled_workspaces*; do
  [ -d "$candidate_dir" ] || continue
  workspace_delta_dir="$candidate_dir"
  break
done
if [ -n "$workspace_delta_dir" ]; then
  rm -rf "$target_resources_dir/workspaces"
  mv "$workspace_delta_dir" "$target_resources_dir/workspaces"
fi
action_tools_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_action_tools*; do
  [ -d "$candidate_dir" ] || continue
  action_tools_delta_dir="$candidate_dir"
  break
done
if [ -n "$action_tools_delta_dir" ]; then
  rm -rf "$target_resources_dir/action-tools"
  mv "$action_tools_delta_dir" "$target_resources_dir/action-tools"
fi
chrome_extension_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_chrome_extension*; do
  [ -d "$candidate_dir" ] || continue
  chrome_extension_delta_dir="$candidate_dir"
  break
done
if [ -n "$chrome_extension_delta_dir" ]; then
  rm -rf "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n rm -rf "$target_resources_dir/chrome-extension"
  mv "$chrome_extension_delta_dir" "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n mv "$chrome_extension_delta_dir" "$target_resources_dir/chrome-extension"
  chmod -R a+rX "$target_resources_dir/chrome-extension" 2>/dev/null || sudo -n chmod -R a+rX "$target_resources_dir/chrome-extension"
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
  if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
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

def supervisor_status(vm_name, remote_port):
    script = r'''
import json
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
last_error = None
for attempt in range(1, 6):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
        with urllib.request.urlopen(req, timeout=5) as response:
            body = response.read().decode()
            if response.status != 200:
                raise RuntimeError(f"status={response.status} body={body[:200]!r}")
            print(body)
            raise SystemExit(0)
    except Exception as exc:
        last_error = exc
        if attempt < 5:
            time.sleep(min(0.5 * attempt, 2.0))
raise RuntimeError(f"deploy supervisor status probe failed after retries: {last_error}")
'''.encode('utf-8')
    try:
        result = tart_python(vm_name, [str(remote_port)], script, timeout=40)
        return json.loads(result.stdout.decode('utf-8'))
    except Exception as exc:
        print(f'supervisor status probe failed for {vm_name} on port {remote_port}: {exc}', file=sys.stderr)
        return None

def supervisor_available(status):
    return bool(status and status.get('success') and status.get('supervisor'))

def cleanup_stopped_supervised_generation_processes(vm_name, remote_port):
    script = r'''
import json
import os
import signal
import sys
import time
import urllib.request

remote_port = int(sys.argv[1])
with urllib.request.urlopen(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/status",
    timeout=5,
) as response:
    status = json.loads(response.read().decode())

supervisor = status.get("supervisor") if isinstance(status, dict) else {}
active_id = supervisor.get("activeGenerationId")
generations = supervisor.get("generations") if isinstance(supervisor.get("generations"), dict) else {}
stale_pids = []
for generation_id, generation in generations.items():
    if generation_id == active_id or not isinstance(generation, dict):
        continue
    if generation.get("status") not in ("stopped", "failed"):
        continue
    pid = generation.get("pid")
    if isinstance(pid, int) and pid > 0:
        stale_pids.append(pid)

def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

for pid in stale_pids:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
deadline = time.time() + 2
while time.time() < deadline and any(pid_alive(pid) for pid in stale_pids):
    time.sleep(0.1)
for pid in stale_pids:
    if not pid_alive(pid):
        continue
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
print(json.dumps({"cleanedPids": stale_pids}))
'''.encode('utf-8')
    try:
        result = tart_python(vm_name, [str(remote_port)], script, timeout=30)
        output = result.stdout.decode('utf-8').strip()
        if output:
            print(f'cleaned stopped supervised generation processes: {output}')
    except Exception as exc:
        print(
            f'warning: failed to clean stopped supervised generation processes for {vm_name}: {exc}',
            file=sys.stderr,
        )

def refresh_guest_managed_launch_agent_if_idle(vm_name, expected_app_path, remote_port):
    script = f'''
set -e
label="ai.aglit.desktop.managed"
uid="$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
expected_executable={q(os.path.join(expected_app_path, 'Contents', 'MacOS', 'Aglit AI'))}
current_executable="$(launchctl print "gui/$uid/$label" 2>/dev/null | awk -F' = ' '/program = / {{ print $2; exit }}' || true)"
if [ "$current_executable" = "$expected_executable" ]; then
  echo "managed LaunchAgent already points at $expected_executable"
  exit 0
fi
drain_json="$(curl -fsS {q(f'http://127.0.0.1:{remote_port}/__aglit/runtime/drain-status')} 2>/dev/null || true)"
active_total="$(DRAIN_JSON="$drain_json" python3 -c 'import json, os; payload = os.environ.get("DRAIN_JSON") or "{{}}"; data = json.loads(payload) if payload else {{}}; print(sum(value for key in ("activeProviderInvocations", "activeTerminalSessions", "activeWebRtcSessions") for value in [data.get(key, 0)] if isinstance(value, int)))')"
if [ "$active_total" != "0" ]; then
  echo "managed LaunchAgent still points at ${{current_executable:-unknown}}; deferring reload because $active_total runtime session(s) are active"
  exit 0
fi
echo "reloading managed LaunchAgent from ${{current_executable:-unloaded}} to $expected_executable"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || launchctl unload -w "$plist" >/dev/null 2>&1 || true
deadline=$((SECONDS + 30))
while launchctl print "gui/$uid/$label" >/dev/null 2>&1 && [ "$SECONDS" -lt "$deadline" ]; do
  sleep 1
done
launchctl load -w "$plist" >/dev/null 2>&1 || launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1
deadline=$((SECONDS + 60))
while [ "$SECONDS" -lt "$deadline" ]; do
  loaded_executable="$(launchctl print "gui/$uid/$label" 2>/dev/null | awk -F' = ' '/program = / {{ print $2; exit }}' || true)"
  if [ "$loaded_executable" = "$expected_executable" ]; then
    exit 0
  fi
  sleep 1
done
echo "managed LaunchAgent did not load expected executable $expected_executable" >&2
launchctl print "gui/$uid/$label" >&2 || true
exit 1
'''
    try:
        tart_shell(vm_name, script, timeout=120)
    except Exception as exc:
        print(
            f'warning: failed to refresh managed LaunchAgent for {vm_name}: {exc}',
            file=sys.stderr,
        )

def promote_supervised_generation(vm_name, app_path, remote_port, generation_id):
    script = r'''
import json
import sys
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
payload = json.loads(sys.argv[2])
body = json.dumps(payload).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/promote",
    data=body,
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=480) as response:
        text = response.read().decode()
        if response.status != 200:
            raise RuntimeError(f"status={response.status} body={text[:400]!r}")
        print(text)
except urllib.error.HTTPError as error:
    text = error.read().decode()
    raise RuntimeError(f"status={error.code} body={text[:400]!r}")
'''.encode('utf-8')
    payload = json.dumps({'appPath': app_path, 'generationId': generation_id})
    result = tart_python(vm_name, [str(remote_port), payload], script, timeout=510)
    return json.loads(result.stdout.decode('utf-8'))

def install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(backup_app)}
if [ -d {q(target_app)} ]; then
  mv {q(target_app)} {q(backup_app)}
fi
mv {q(stage_app)} {q(target_app)}
''',
        timeout=60,
    )

def restore_supervised_canonical_app(vm_name, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
fi
''',
        timeout=60,
    )

def finalize_supervised_canonical_app(vm_name, stage_dir, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(stage_dir)}
if [ -d {q(backup_app)} ]; then
  echo "Preserving previous managed app backup during supervisor drain: {q(backup_app)}"
fi
''',
        timeout=30,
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

def install_chrome_file_url_policy(vm_name):
    tart_shell(
        vm_name,
        r'''
set -e
tmp_script="$(mktemp /tmp/aglit-chrome-file-policy.XXXXXX)"
	cat >"$tmp_script" <<-'AGLIT_CHROME_FILE_POLICY_PY'
import json
import os
import plistlib
import subprocess

known_ids = ["bbobmchijgohbkajmidhccpdgmdfinno", "eachkimkigjndnpfnaonddkfhpmahpkf"]

def discover_ids():
    roots = [
        os.path.expanduser("~/Library/Application Support/Google/Chrome"),
        os.path.expanduser("~/Library/Application Support/Chromium"),
    ]
    ids = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        for dirpath, _, filenames in os.walk(root):
            if "Preferences" not in filenames:
                continue
            try:
                with open(os.path.join(dirpath, "Preferences"), "r", encoding="utf-8") as handle:
                    prefs = json.load(handle)
            except Exception:
                continue
            settings = (((prefs.get("extensions") or {}).get("settings")) or {})
            if not isinstance(settings, dict):
                continue
            for extension_id, record in settings.items():
                if not isinstance(record, dict):
                    continue
                manifest = record.get("manifest") if isinstance(record.get("manifest"), dict) else {}
                path_value = record.get("path")
                if manifest.get("name") in {"Aglit AI", "Aglit AI (Dev)"} or (
                    isinstance(path_value, str) and "chrome-extension" in path_value
                ):
                    ids.append(extension_id)
    return ids

extension_ids = sorted({*known_ids, *discover_ids()})
policy_path = "/Library/Preferences/com.google.Chrome.plist"
payload = {}
if os.path.exists(policy_path):
    try:
        with open(policy_path, "rb") as handle:
            loaded = plistlib.load(handle)
        if isinstance(loaded, dict):
            payload = loaded
    except Exception:
        payload = {}
settings = payload.get("ExtensionSettings")
if not isinstance(settings, dict):
    settings = {}
for extension_id in extension_ids:
    record = settings.get(extension_id)
    if not isinstance(record, dict):
        record = {}
    record["file_url_navigation_allowed"] = True
    settings[extension_id] = record
payload["ExtensionSettings"] = settings
tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"
with open(tmp_path, "wb") as handle:
    plistlib.dump(payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", tmp_path, policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", policy_path], check=False)
print("Installed Chrome file URL policy for extension ids: " + ", ".join(extension_ids))
	AGLIT_CHROME_FILE_POLICY_PY
/usr/bin/python3 "$tmp_script"
rm -f "$tmp_script"
''',
        timeout=20,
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

def seed_guest_managed_accounts(vm_name, guest):
    accounts_b64 = guest.get('accountCredentialsBase64') or ''
    if not accounts_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    device_id = guest.get('deviceId') or ''
    tart_python(
        vm_name,
        [app_support_name, device_id, accounts_b64],
        managed_account_seed_script,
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
''',
        timeout=20,
    )

def guest_target_app_exists(vm_name, target_app):
    try:
        tart_shell(vm_name, f'test -d {q(target_app)}', timeout=10)
        return True
    except Exception:
        return False

def assert_guest_managed_launch_agent(vm_name):
    tart_shell(
        vm_name,
        '''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
plist="$HOME/Library/LaunchAgents/$label.plist"
managed_app_path="/Applications/Aglit AI.app"
launch_agent_ready() {
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}
deadline=$((SECONDS + 60))
while [ "$SECONDS" -lt "$deadline" ]; do
  if launch_agent_ready; then
    exit 0
  fi
  if [ -f "$plist" ]; then
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || launchctl load -w "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  fi
  sleep 2
done
launchctl print "gui/$uid/$label" >/dev/null
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        timeout=75,
    )

def install_guest_managed_launch_agent(
    vm_name,
    app_path,
    device_id,
    device_name,
    email_task_triggers_enabled,
    managed_workspace_ids,
    restart_launch_agent=True,
):
    label = 'ai.aglit.desktop.managed'
    managed_workspace_ids_csv = ','.join(
        str(workspace_id).strip()
        for workspace_id in (managed_workspace_ids or [])
        if str(workspace_id).strip()
    )
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
	AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_CLOUDFLARE_TURN_KEY_ID={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', ''))} AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', ''))} AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy'))} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', 'http://127.0.0.1:49281/v1'))} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

app_path = os.environ['AGLIT_MANAGED_APP_PATH']
device_id = os.environ['AGLIT_MANAGED_DEVICE_ID']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
managed_workspace_ids = os.environ['AGLIT_MANAGED_WORKSPACE_IDS']
cloudflare_turn_key_id = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', '').strip()
cloudflare_turn_key_api_token = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', '').strip()
cloudflare_turn_ttl_seconds = os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', '').strip()
proxy_dummy_token = os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', '').strip()
local_model_proxy_base_url = os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', '').strip()
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--aglit-runtime-supervisor',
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
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
        'AGLIT_MANAGED_DEVICE_ID': device_id,
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
        'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
    }},
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
}}
if cloudflare_turn_key_id and cloudflare_turn_key_api_token:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_KEY_ID'] = cloudflare_turn_key_id
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN'] = cloudflare_turn_key_api_token
    if cloudflare_turn_ttl_seconds:
        payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_TURN_TTL_SECONDS'] = cloudflare_turn_ttl_seconds
if proxy_dummy_token:
    payload['EnvironmentVariables']['AGLIT_PROXY_DUMMY_TOKEN'] = proxy_dummy_token
if local_model_proxy_base_url:
    payload['EnvironmentVariables']['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'] = local_model_proxy_base_url
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
managed_app_path={q(app_path)}
	seed_managed_tcc_db() {{
	  tcc_db="$1"
	  [ -f "$tcc_db" ] || return 0
	  sqlite_bin="$(command -v sqlite3 || true)"
	  [ -n "$sqlite_bin" ] || return 0
	  sqlite_sudo=""
	  if [ ! -w "$tcc_db" ]; then
	    if command -v sudo >/dev/null 2>&1 && sudo -n "$sqlite_bin" "$tcc_db" "pragma table_info(access);" >/dev/null 2>&1; then
	      sqlite_sudo="sudo -n"
	    else
	      echo "Unable to seed managed TCC DB without write access: $tcc_db" >&2
	      return 0
	    fi
	  fi
	  run_tcc_sql() {{
	    if [ -n "$sqlite_sudo" ]; then
	      sudo -n "$sqlite_bin" "$tcc_db" "$1"
	    else
	      "$sqlite_bin" "$tcc_db" "$1"
	    fi
	  }}
	  tcc_now="$(date +%s)"
	  has_last_reminded="$(run_tcc_sql "pragma table_info(access);" 2>/dev/null | awk -F'|' '$2 == "last_reminded" {{ print "1"; exit }}')"
  csreq_hex_for_client() {{
    client_path="$1"
    [ -e "$client_path" ] || return 0
    designated_req="$(codesign -dr - "$client_path" 2>&1 | awk -F ' => ' '/designated/ {{ print $2; exit }}')"
    [ -n "$designated_req" ] || return 0
    csreq_path="/tmp/aglit-managed-tcc-csreq-$$.bin"
    rm -f "$csreq_path"
    /usr/bin/csreq -r="$designated_req" -b "$csreq_path" >/dev/null 2>&1 || return 0
    if command -v xxd >/dev/null 2>&1; then
      xxd -p "$csreq_path" | tr -d '\n'
    else
      od -An -tx1 -v "$csreq_path" | tr -d ' \n'
    fi
    rm -f "$csreq_path"
  }}
  codesign_identifier_for_client() {{
    client_path="$1"
    [ -e "$client_path" ] || return 0
    codesign -dv --verbose=4 "$client_path" 2>&1 | awk -F= '/^Identifier=/ {{ print $2; exit }}'
  }}
  insert_tcc_allow() {{
    service="$1"
    client="$2"
    client_type="$3"
    csreq_hex="${{4:-}}"
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    if [ -n "$csreq_hex" ]; then
	      if [ "$has_last_reminded" = "1" ]; then
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified,last_reminded) values ('$service','$escaped_client',$client_type,2,3,1,X'$csreq_hex',0,'UNUSED',0,$tcc_now,$tcc_now);" || true
	      else
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('$service','$escaped_client',$client_type,2,3,1,X'$csreq_hex',0,'UNUSED',0,$tcc_now);" || true
	      fi
	    else
	      if [ "$has_last_reminded" = "1" ]; then
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified,last_reminded) values ('$service','$escaped_client',$client_type,2,3,1,0,'UNUSED',0,$tcc_now,$tcc_now);" || true
	      else
	        run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('$service','$escaped_client',$client_type,2,3,1,0,'UNUSED',0,$tcc_now);" || true
	      fi
	    fi
	  }}
	  app_exe="$managed_app_path/Contents/MacOS/Aglit AI"
	  app_bundle="$managed_app_path"
	  helper_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
	  helper_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper.app"
	  renderer_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
	  renderer_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper (Renderer).app"
	  gpu_exe="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app/Contents/MacOS/Aglit AI Helper (GPU)"
	  gpu_bundle="$managed_app_path/Contents/Frameworks/Aglit AI Helper (GPU).app"
	  screen_helper_bundle_id="ai.aglit.desktop.screen-capture-helper"
	  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  legacy_screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
	  app_dir_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  app_dir_legacy_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper"
	  tart_guest_agent="$(command -v tart-guest-agent || true)"
	  tart_guest_agent_resolved=""
	  if [ -n "$tart_guest_agent" ] && [ -e "$tart_guest_agent" ]; then
	    tart_guest_agent_resolved="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$tart_guest_agent" 2>/dev/null || true)"
	  fi
	  for helper_candidate in "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper"; do
	    if [ -e "$helper_candidate" ]; then
	      screen_helper="$helper_candidate"
	      break
	    fi
	  done
	  screen_helper_csreq_hex=""
	  screen_helper_signed_id=""
	  if [ -e "$screen_helper" ]; then
	    screen_helper_csreq_hex="$(csreq_hex_for_client "$screen_helper")"
	    screen_helper_signed_id="$(codesign_identifier_for_client "$screen_helper")"
	  fi
	  for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServiceMicrophone kTCCServicePostEvent; do
	    for client_pair in \
	      "ai.aglit.desktop|$app_bundle" \
	      "ai.aglit.desktop.helper|$helper_bundle" \
	      "ai.aglit.desktop.helper.GPU|$gpu_bundle" \
	      "ai.aglit.desktop.helper.Renderer|$renderer_bundle"; do
	      client="${{client_pair%%|*}}"
	      bundle_path="${{client_pair#*|}}"
	      csreq_hex=""
	      [ -e "$bundle_path" ] && csreq_hex="$(csreq_hex_for_client "$bundle_path")"
	      insert_tcc_allow "$service" "$client" 0 "$csreq_hex"
	    done
	    if [ -n "$screen_helper_csreq_hex" ]; then
	      insert_tcc_allow "$service" "$screen_helper_bundle_id" 0 "$screen_helper_csreq_hex"
	      insert_tcc_allow "$service" "screen-capture-helper" 0 "$screen_helper_csreq_hex"
	      if [ -n "$screen_helper_signed_id" ] && [ "$screen_helper_signed_id" != "$screen_helper_bundle_id" ] && [ "$screen_helper_signed_id" != "screen-capture-helper" ]; then
	        insert_tcc_allow "$service" "$screen_helper_signed_id" 0 "$screen_helper_csreq_hex"
	      fi
	    fi
	    for client in "$app_bundle" "$helper_bundle" "$renderer_bundle" "$gpu_bundle" "$app_exe" "$helper_exe" "$renderer_exe" "$gpu_exe" "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper" "$tart_guest_agent" "$tart_guest_agent_resolved"; do
	      [ -e "$client" ] || continue
	      csreq_hex="$(csreq_hex_for_client "$client")"
	      insert_tcc_allow "$service" "$client" 1 "$csreq_hex"
    done
  done
	  for client_pair in \
	    "ai.aglit.desktop|$app_bundle" \
	    "ai.aglit.desktop.helper|$helper_bundle" \
	    "ai.aglit.desktop.helper.GPU|$gpu_bundle" \
	    "ai.aglit.desktop.helper.Renderer|$renderer_bundle"; do
	    client="${{client_pair%%|*}}"
	    bundle_path="${{client_pair#*|}}"
	    csreq_hex=""
	    [ -e "$bundle_path" ] && csreq_hex="$(csreq_hex_for_client "$bundle_path")"
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    if [ -n "$csreq_hex" ]; then
	      run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,csreq,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',0,2,4,1,X'$csreq_hex',0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	    else
	      run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',0,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	    fi
	  done
	  for client in "$app_bundle" "$helper_bundle" "$renderer_bundle" "$gpu_bundle" "$app_exe" "$helper_exe" "$renderer_exe" "$gpu_exe" "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper" "$tart_guest_agent" "$tart_guest_agent_resolved"; do
	    [ -e "$client" ] || continue
	    escaped_client="$(printf "%s" "$client" | sed "s/'/''/g")"
	    run_tcc_sql "insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCServiceAppleEvents','$escaped_client',1,2,4,1,0,'com.apple.systemevents',0,cast(strftime('%s','now') as integer));" || true
	  done
	}}
	seed_managed_tcc_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" || true
	seed_managed_tcc_db "/Library/Application Support/com.apple.TCC/TCC.db" || true
	killall tccd >/dev/null 2>&1 || sudo -n killall tccd >/dev/null 2>&1 || true
	verify_screen_capture_helper_trust() {{
	  screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  legacy_screen_helper="$managed_app_path/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper"
	  app_dir_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
	  app_dir_legacy_screen_helper="$managed_app_path/Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper"
	  for helper_candidate in "$screen_helper" "$legacy_screen_helper" "$app_dir_screen_helper" "$app_dir_legacy_screen_helper"; do
	    if [ -x "$helper_candidate" ]; then
	      screen_helper="$helper_candidate"
	      break
	    fi
	  done
	  if [ ! -x "$screen_helper" ]; then
	    echo "Managed macOS input helper app is missing or not executable: $screen_helper" >&2
	    return 1
	  fi
	  helper_codesign_target="$screen_helper"
	  case "$screen_helper" in
	    */screen-capture-helper.app/Contents/MacOS/screen-capture-helper)
	      helper_codesign_target="${{screen_helper%/Contents/MacOS/screen-capture-helper}}"
	      ;;
	  esac
	  helper_identifier="$(codesign -dv --verbose=4 "$helper_codesign_target" 2>&1 | awk -F= '/^Identifier=/ {{ print $2; exit }}')"
	  if [ -z "$helper_identifier" ]; then
	    echo "Managed macOS input helper has missing code signing identifier" >&2
	    return 1
	  fi
	  sqlite_bin="$(command -v sqlite3 || true)"
	  [ -n "$sqlite_bin" ] || return 0
	  escaped_helper="$(printf "%s" "$screen_helper" | sed "s/'/''/g")"
	  for tcc_db in "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "/Library/Application Support/com.apple.TCC/TCC.db"; do
	    [ -f "$tcc_db" ] || continue
	    if [ -w "$tcc_db" ]; then
	      helper_rows="$("$sqlite_bin" "$tcc_db" "select count(*) from access where service='kTCCServiceAccessibility' and auth_value=2 and ((client='ai.aglit.desktop.screen-capture-helper' and client_type=0) or (client='screen-capture-helper' and client_type=0) or (client='$helper_identifier' and client_type=0) or (client='$escaped_helper' and client_type=1));" 2>/dev/null || echo 0)"
	    elif command -v sudo >/dev/null 2>&1 && sudo -n "$sqlite_bin" "$tcc_db" "pragma table_info(access);" >/dev/null 2>&1; then
	      helper_rows="$(sudo -n "$sqlite_bin" "$tcc_db" "select count(*) from access where service='kTCCServiceAccessibility' and auth_value=2 and ((client='ai.aglit.desktop.screen-capture-helper' and client_type=0) or (client='screen-capture-helper' and client_type=0) or (client='$helper_identifier' and client_type=0) or (client='$escaped_helper' and client_type=1));" 2>/dev/null || echo 0)"
	    else
	      echo "Unable to verify managed macOS input helper TCC rows without write/read access: $tcc_db" >&2
	      return 1
	    fi
	    case "$helper_rows" in ''|*[!0-9]*) helper_rows=0 ;; esac
	    if [ "$helper_rows" -lt 2 ]; then
	      echo "Managed macOS input helper TCC Accessibility rows are missing in $tcc_db" >&2
	      return 1
	    fi
	  done
	}}
	verify_screen_capture_helper_trust
	restart_launch_agent={q('1' if restart_launch_agent else '0')}
	if [ "$restart_launch_agent" != "1" ]; then
	  exit 0
	fi
	for key in \
  SERVER_PORT \
  REMOTE_ACCESS_SERVER_PORT \
  REMOTE_CHAT_PORT \
  REMOTE_WEBHOOK_PORT \
  ELECTRON_BRIDGE_PORT \
  AGLIT_ALLOW_MULTIPLE_INSTANCES \
  AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT \
  AGLIT_USER_DATA_PATH
do
  launchctl unsetenv "$key" >/dev/null 2>&1 || true
done
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
for attempt in 1 2 3 4 5 6 7 8 9 10; do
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
        timeout=40,
    )
    if restart_launch_agent:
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

def stop_guest_app_path_processes(vm_name, app_path):
    tart_shell(vm_name, f'pkill -f {q(app_path)} || true', timeout=20)

def clear_guest_launch_env_overrides(vm_name):
    keys = [
        'SERVER_PORT',
        'REMOTE_ACCESS_SERVER_PORT',
        'REMOTE_CHAT_PORT',
        'REMOTE_WEBHOOK_PORT',
        'ELECTRON_BRIDGE_PORT',
        'AGLIT_ALLOW_MULTIPLE_INSTANCES',
        'NODE_ENV',
        'AGLIT_RUNTIME_MODE',
        'AGLIT_IS_PACKAGED',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID',
        'AGLIT_MANAGED_DEVICE_ID',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED',
        'AGLIT_MANAGED_WORKSPACE_IDS',
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT',
        'AGLIT_USER_DATA_PATH',
        'AGLIT_PROXY_DUMMY_TOKEN',
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
    ]
    tart_shell(
        vm_name,
        'set +e\n' + '\n'.join(f'launchctl unsetenv {q(key)}' for key in keys),
        timeout=20,
    )

def open_guest_app(vm_name, app_path, env_overrides=None):
    env_overrides = env_overrides or {}
    env = {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_START_HIDDEN': '1',
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy'),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get(
            'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
            'http://127.0.0.1:49281/v1',
        ),
        **{str(key): str(value) for key, value in env_overrides.items()},
    }
    env_lines = '\n'.join(f'launchctl setenv {q(key)} {q(value)}' for key, value in env.items())
    tart_shell(
        vm_name,
        f'''
set -e
{env_lines}
open -n {q(app_path)} --args --aglit-managed-start-hidden
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app):
    fallback_stage_app = os.path.join(stage_dir, 'Aglit AI.app')
    rollback_command = f'''
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
elif [ ! -d {q(target_app)} ] && [ -d {q(fallback_stage_app)} ]; then
  mv {q(fallback_stage_app)} {q(target_app)}
fi
rm -rf {q(stage_dir)}
if [ -d {q(target_app)} ]; then
  uid="$(id -u)"
  label="ai.aglit.desktop.managed"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  launchctl setenv AGLIT_SDK_XPC_ONLY 0
  launchctl setenv AGLIT_MANAGED_DEVICE 1
  launchctl setenv AGLIT_MANAGED_START_HIDDEN 1
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 0
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  launchctl setenv AGLIT_SKIP_STARTUP_RUNTIME_ENSURE 1
  launchctl setenv AGLIT_PROXY_DUMMY_TOKEN local-signed-proxy
  launchctl setenv AGLIT_LOCAL_MODEL_PROXY_BASE_URL http://127.0.0.1:49281/v1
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

if delta_js_only:
    for guest in guest_targets:
        ensure_vm_running(guest['vmName'])
        ensure_guest_display_capture_ready(guest['vmName'])
        if not guest_target_app_exists(guest['vmName'], target_app):
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break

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
        supervisor_port = int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118'))
        slug = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name or device_id or 'guest')
        stage_dir = os.path.join(deploy_root, f'{deploy_id}-{slug}.stage')
        stage_app = os.path.join(stage_dir, 'Aglit AI.app')
        backup_app = os.path.join(deploy_root, 'backups', f'Aglit AI-{deploy_id}-{slug}.app')
        asar_backup = None
        unpack_backup = None
        frameworks_backup = None
        supervised_promote_attempted = False
        supervised_canonical_replaced = False
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        ensure_guest_display_capture_ready(vm_name)
        try:
            seed_remote_access_device(vm_name, device_id, device_name)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            remove_guest_duplicate_apps(vm_name, target_app)
            target_exists = guest_target_app_exists(vm_name, target_app)
            if (delta_js_only or delta_unpacked_runtime_only) and not target_exists:
                print('canonical app is missing; falling back to full bundle install path')
                if not os.path.exists(http_archive_path):
                    run(
                        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
                        timeout=60 * 60,
                    )
                use_asar_patch = False
            else:
                free_kib = guest_free_kib(vm_name)
                use_asar_patch = delta_js_only or free_kib < (6 * 1024 * 1024)
            if use_asar_patch:
                if not allow_unsupervised_cutover:
                    raise RuntimeError(
                        'refusing unsafe in-place mac delta deploy; stage a full bundle through '
                        'the runtime supervisor or pass --allow-unsupervised-cutover for a one-time bootstrap'
                    )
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
                    device_id,
                    device_name,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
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

                supervisor_state = supervisor_status(vm_name, supervisor_port)
                if supervisor_available(supervisor_state):
                    generation_id = re.sub(r'[^A-Za-z0-9._-]+', '-', f'{deploy_id}-{slug}')
                    print(f'promoting staged app through runtime supervisor generation {generation_id}')
                    supervised_promote_attempted = True
                    promotion_result = promote_supervised_generation(
                        vm_name,
                        stage_app,
                        supervisor_port,
                        generation_id,
                    )
                    promoted_generation = (
                        promotion_result.get('generation')
                        if isinstance(promotion_result, dict)
                        else None
                    )
                    promoted_app_path = (
                        promoted_generation.get('appPath')
                        if isinstance(promoted_generation, dict)
                        and isinstance(promoted_generation.get('appPath'), str)
                        and promoted_generation.get('appPath').strip()
                        else stage_app
                    )
                    install_guest_managed_launch_agent(
                        vm_name,
                        promoted_app_path,
                        device_id,
                        device_name,
                        email_task_triggers_enabled,
                        guest.get('managedWorkspaceIds') or [],
                        restart_launch_agent=False,
                    )
                    tart_shell(
                        vm_name,
                        f'''
set -e
mkdir -p {q(deploy_root)}/current
printf '%s\\n' {q(promoted_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
''',
                        timeout=20,
                    )
                    cleanup_stopped_supervised_generation_processes(vm_name, supervisor_port)
                    refresh_guest_managed_launch_agent_if_idle(
                        vm_name,
                        promoted_app_path,
                        supervisor_port,
                    )
                else:
                    if not allow_unsupervised_cutover:
                        raise RuntimeError(
                            'runtime supervisor is unavailable; refusing legacy mac stop/start cutover. '
                            'Deploy once with --allow-unsupervised-cutover to bootstrap the supervisor, '
                            'then future deploys will promote through the app-level supervisor.'
                        )
                    candidate_remote_port = remote_port + 200
                    candidate_main_port = candidate_remote_port - 1
                    print(
                        f'preflighting staged app on isolated ports '
                        f'{candidate_main_port}/{candidate_remote_port} before stopping active app'
                    )
                    try:
                        managed_stage_env = {
                            'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
                            'AGLIT_MANAGED_DEVICE_ID': device_id,
                            'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
                            'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': '1' if email_task_triggers_enabled else '0',
                            'AGLIT_MANAGED_WORKSPACE_IDS': ','.join(guest.get('managedWorkspaceIds') or []),
                            'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': os.path.join(stage_app, 'Contents', 'Resources', 'workspaces'),
                            'AGLIT_USER_DATA_PATH': os.path.join(stage_dir, 'preflight-user-data'),
                        }
                        open_guest_app(
                            vm_name,
                            stage_app,
                            {
                                **managed_stage_env,
                                'AGLIT_ALLOW_MULTIPLE_INSTANCES': '1',
                                'SERVER_PORT': candidate_main_port,
                                'REMOTE_ACCESS_SERVER_PORT': candidate_remote_port,
                                'REMOTE_CHAT_PORT': candidate_remote_port + 1,
                                'REMOTE_WEBHOOK_PORT': candidate_remote_port + 2,
                                'ELECTRON_BRIDGE_PORT': candidate_remote_port + 3,
                            },
                        )
                        try:
                            smoke_check(vm_name, stage_app, candidate_remote_port)
                        except Exception as preflight_exc:
                            print(
                                'isolated staged preflight failed before legacy bootstrap cutover; '
                                f'continuing under --allow-unsupervised-cutover with post-cutover rollback safety: {preflight_exc}'
                            )
                    finally:
                        stop_guest_app_path_processes(vm_name, stage_app)
                        clear_guest_launch_env_overrides(vm_name)
                        tart_shell(
                            vm_name,
                            f'rm -rf {q(os.path.join(stage_dir, "preflight-user-data"))}',
                            timeout=20,
                            check=False,
                        )

                    stop_guest_processes(vm_name)
                    open_guest_app(vm_name, stage_app, managed_stage_env)
                    smoke_check(vm_name, stage_app, remote_port)
                    stop_guest_processes(vm_name, f'{stage_app}/Contents/MacOS/Aglit AI')
                    clear_guest_launch_env_overrides(vm_name)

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
                        device_id,
                        device_name,
                        email_task_triggers_enabled,
                        guest.get('managedWorkspaceIds') or [],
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
            if supervised_promote_attempted:
                if supervised_canonical_replaced:
                    try:
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                    except Exception:
                        pass
                print('supervised promotion failed or became uncertain; preserving existing active generation and staged app')
            else:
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
    verify_managed_guest_anywhere_access "$device_id" "$device_name" "$vm_name" "$remote_port"
  fi
done

echo "Remote host fanout deploy succeeded."
