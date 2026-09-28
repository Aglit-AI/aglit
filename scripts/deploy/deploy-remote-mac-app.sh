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
  --allow-active-work-promotion   Permit explicit interrupting promotion when
                                  stale/active runtime work blocks cutover
  --help                          Show this help

Examples:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host-id agle.tailnet.ts.net

  scripts/deploy/deploy-remote-mac-app.sh \
    --device-id 6ff440cb793a8849
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ -f "$ROOT_DIR/.env.local" ]]; then
  while IFS='=' read -r key value; do
    [[ "$key" == AGLIT_CLOUDFLARE_TURN_KEY_ID || "$key" == AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN || "$key" == AGLIT_CLOUDFLARE_TURN_TTL_SECONDS || "$key" == AGLIT_WEBRTC_MEDIA_FANOUT || "$key" == AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL || "$key" == AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL ]] || continue
    value="${value%$'\r'}"
    value="${value%\"}"
    value="${value#\"}"
    export "$key=$value"
  done < <(grep -E '^(AGLIT_CLOUDFLARE_TURN_KEY_ID|AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN|AGLIT_CLOUDFLARE_TURN_TTL_SECONDS|AGLIT_WEBRTC_MEDIA_FANOUT|AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL|AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL)=' "$ROOT_DIR/.env.local" || true)
fi
REMOTE_WORKER_PUBLIC_KEY_HELPER="$ROOT_DIR/scripts/deploy/derive-remote-worker-public-key.mjs"
if [[ -z "${AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY:-}" ]]; then
  if [[ ! -f "$REMOTE_WORKER_PUBLIC_KEY_HELPER" ]]; then
    echo "Managed remote-worker public-key helper not found: $REMOTE_WORKER_PUBLIC_KEY_HELPER" >&2
    exit 1
  fi
  AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY="$(node "$REMOTE_WORKER_PUBLIC_KEY_HELPER")"
  export AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY
fi
if [[ -z "$AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY" ]]; then
  echo "Managed deploy requires AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY." >&2
  exit 1
fi

# Secret deployment inputs cross process and SSH boundaries on stdin. Keep the
# bootstrap itself constant so neither the local nor remote process argv
# contains TURN credentials or worker identity material.
PYTHON_STDIN_ENV_BOOTSTRAP='import base64,json,os,sys; values=json.loads(base64.b64decode(sys.stdin.buffer.readline())); os.environ.update({str(k):str(v) for k,v in values.items()}); source=sys.stdin.buffer.read(); exec(compile(source, "<managed-deploy-stdin>", "exec"))'
PYTHON_FD_ENV_BOOTSTRAP='import base64,json,os,sys; values=json.loads(base64.b64decode(os.fdopen(3, "rb").readline())); os.environ.update({str(k):str(v) for k,v in values.items()}); source=sys.stdin.buffer.read(); exec(compile(source, "<managed-deploy-fd>", "exec"))'

emit_managed_secret_env_preamble() {
  python3 - <<'PY'
import base64
import json
import os

keys = (
    'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY',
    'AGLIT_CLOUDFLARE_TURN_KEY_ID',
    'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN',
    'HOST_RUNTIME_TARGETS_B64',
    'HOST_FANOUT_GUEST_TARGETS_B64',
)
payload = {key: os.environ.get(key, '') for key in keys}
print(base64.b64encode(json.dumps(payload, separators=(',', ':')).encode('utf-8')).decode('ascii'))
PY
}

MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="$ROOT_DIR/release/mac-arm64/Aglit AI.app"
TARGET_APP="/Applications/Aglit AI.app"
DEPLOY_ROOT="/Applications/.aglit-deploys"
SMOKE_WAIT_SECONDS=90
SIGN_STAGED_APP=1
SIGN_IDENTITY="${AGLIT_MANAGED_MAC_SIGN_IDENTITY:-Developer ID Application: Aglit AI, Inc. (8DVJD3J343)}"
REMOTE_PORT="49118"
TAILSCALE_HOST=""
HOST_LOCAL_MODE=0
GUEST_SIGN_TIMEOUT_SECONDS=600
REMOTE_LOCK_TTL_SECONDS="${AGLIT_MANAGED_MAC_DEPLOY_LOCK_TTL_SECONDS:-1200}"
GUEST_LOCK_TTL_SECONDS="${AGLIT_MANAGED_MAC_GUEST_DEPLOY_LOCK_TTL_SECONDS:-1800}"
PROMOTE_TIMEOUT_SECONDS="${AGLIT_MANAGED_MAC_PROMOTE_TIMEOUT_SECONDS:-1500}"
ALLOW_ACTIVE_WEBRTC_PROMOTION="${AGLIT_DEPLOY_ALLOW_ACTIVE_WEBRTC_PROMOTION:-0}"
# Screen capture is a release gate; HTTP health cannot prove macOS privacy access.
SKIP_DESKTOP_CAPTURE_READY_GATE="${AGLIT_DEPLOY_SKIP_DESKTOP_CAPTURE_READY_GATE:-0}"
GUEST_METADATA_TIMEOUT_SECONDS="${AGLIT_MANAGED_MAC_GUEST_METADATA_TIMEOUT_SECONDS:-60}"
DELTA_JS_ONLY=0
DELTA_UNPACKED_RUNTIME_ONLY=0
SKIP_MODEL_PROXY_BOOTSTRAP="${AGLIT_SKIP_MODEL_PROXY_BOOTSTRAP:-0}"
CAPTURE_DISPLAY="${AGLIT_MANAGED_MAC_VM_DISPLAY:-1440x900px}"
MANAGED_MACOS_TCC_SCRIPT_PATH="$ROOT_DIR/scripts/deploy/managed-macos-tcc.py"
if [[ ! -f "$MANAGED_MACOS_TCC_SCRIPT_PATH" ]]; then
  echo "Managed macOS TCC repair script not found: $MANAGED_MACOS_TCC_SCRIPT_PATH" >&2
  exit 1
fi
MANAGED_MACOS_TCC_SCRIPT_B64="$(base64 < "$MANAGED_MACOS_TCC_SCRIPT_PATH" | tr -d '\n')"
MANAGED_MACOS_RETENTION_SCRIPT_B64="$(base64 < "$ROOT_DIR/scripts/deploy/managed-macos-deploy-retention.py" | tr -d '\n')"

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
      DELTA_JS_ONLY=1
      DELTA_UNPACKED_RUNTIME_ONLY=1
      shift
      ;;
    --allow-active-work-promotion)
      ALLOW_ACTIVE_WEBRTC_PROMOTION=1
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

if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" && "$SIGN_STAGED_APP" != "1" ]]; then
  echo "Managed macOS runtime-only deploy will apply a deployer-sealed signature; guests will not re-sign."
fi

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

  if [[ -x /opt/homebrew/bin/tart-guest-agent || -x /usr/local/bin/tart-guest-agent ]]; then
    echo "Skipping physical host app cleanup because the Tart guest agent is installed in this guest."
    return 0
  fi

  if pgrep -f '[t]art-guest-agent' >/dev/null 2>&1; then
    echo "Skipping physical host app cleanup because this deploy command is running inside a Tart guest."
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

  local home_app="$HOME/Applications/Aglit AI.app"
  if [[ "$SOURCE_APP" == "/Applications/Aglit AI.app" || "$SOURCE_APP" == "$home_app" ]]; then
    echo "Refusing managed rollout with a physical host install as --source-app: $SOURCE_APP" >&2
    echo "Package into release/mac-arm64 and deploy that artifact to the managed guests instead." >&2
    exit 1
  fi

  echo "Ensuring physical host does not have a runnable Aglit AI install..."
  pkill -f "$(process_match_pattern "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$home_app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$home_app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/Resources/app.asar.unpacked/node_modules/cloudflared")" >/dev/null 2>&1 || true
  pkill -f "$(process_match_pattern "$SOURCE_APP/Contents/Resources/app/node_modules/cloudflared")" >/dev/null 2>&1 || true

  launchctl bootout "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1 || true
  rm -f "$HOME/Library/LaunchAgents/ai.aglit.desktop.managed.plist"
  rm -rf "/Applications/Aglit AI.app" "$home_app"
  find /Applications -maxdepth 1 -type d \( \
    -name 'Aglit AI.app.backup*' -o \
    -name 'Aglit AI.app.prev*' -o \
    -name 'Aglit AI.app.broken*' -o \
    -name 'Aglit AI.app.failed*' \
  \) -exec rm -rf {} + 2>/dev/null || true

  if pgrep -f "$(process_match_pattern "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1 ||
    pgrep -f "$(process_match_pattern "$home_app/Contents/MacOS/Aglit AI")" >/dev/null 2>&1; then
    echo "Physical host Aglit AI process is still running after cleanup; aborting managed rollout." >&2
    exit 1
  fi
}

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

DEMO_CLEAN_REPLACEMENT_VERIFIED=0
# Reject a leaking demo artifact locally, before host cache transfer or guest copy.
# Remote staged validation remains defense in depth, not the first source boundary.
if [[ "$(printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const host = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(String([...(host.guestTargets || []), ...(host.hostTargets || [])]
  .some(target => target.sourceAccess === "demo-only")));
')" == "true" ]]; then
  python3 "$ROOT_DIR/scripts/deploy/managed-demo-isolation.py" --bundle-only "$SOURCE_APP"
  # Unsigned JS-only patches are forbidden. --unpacked-runtime-only also sets
  # DELTA_JS_ONLY, so a deployer-sealed runtime delta with --no-sign must still
  # be allowed after isolation and Developer ID verification.
  if [[ "$SIGN_STAGED_APP" != "0" || ( "$DELTA_JS_ONLY" != "0" && "$DELTA_UNPACKED_RUNTIME_ONLY" == "0" ) ]]; then
    echo "Demo source remediation requires a complete locally signed replacement with --no-sign." >&2
    exit 1
  fi
  /usr/bin/codesign --verify --deep --strict "$SOURCE_APP"
  demo_signature="$(/usr/bin/codesign -dv --verbose=2 "$SOURCE_APP" 2>&1)"
  if [[ "$demo_signature" != *"TeamIdentifier=8DVJD3J343"* || "$demo_signature" != *"Authority=Developer ID Application: Aglit AI"* ]]; then
    echo "Demo replacement must have the Aglit Developer ID signature." >&2
    exit 1
  fi
  DEMO_CLEAN_REPLACEMENT_VERIFIED=1
fi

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
  printf '%s' "$resolved_host_json" | ROOT_DIR="$ROOT_DIR" DEMO_CLEAN_REPLACEMENT_VERIFIED="$DEMO_CLEAN_REPLACEMENT_VERIFIED" node -e '
const fs = require("fs");
const path = require("path");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const repoRoot = process.env.ROOT_DIR || process.cwd();
const targets = data.guestTargets || [];
// Explicit bootstrap only: never copy login.keychain or change the default keychain.
const signingKeychainPath = process.env.AGLIT_MANAGED_SIGNING_KEYCHAIN_PATH;
let signingKeychainBase64;
if (signingKeychainPath) {
  // Check the complete recipient set before reading any private signing bytes.
  // Host-wide rollout selection must never fan production keys out to developers.
  require(path.join(repoRoot, "scripts/deploy/managed-production-access.cjs"))
    .assertProductionSigningRecipients(targets);
  const resolved = fs.realpathSync(signingKeychainPath);
  const stat = fs.statSync(resolved);
  if (path.basename(resolved) !== "aglit-signing.keychain-db" ||
      !stat.isFile() || stat.size <= 0 || stat.size > 16 * 1024 * 1024) {
    throw new Error("Signing bootstrap requires the dedicated aglit-signing.keychain-db (maximum 16 MiB)");
  }
  signingKeychainBase64 = fs.readFileSync(resolved).toString("base64");
}
for (const target of targets) {
  target.demoCleanReplacementVerified = target.sourceAccess === "demo-only" &&
    process.env.DEMO_CLEAN_REPLACEMENT_VERIFIED === "1";
  const deviceId = typeof target.deviceId === "string" ? target.deviceId.trim() : "";
  if (!deviceId) continue;
  if (signingKeychainBase64) {
    target.signingKeychainBase64 = signingKeychainBase64;
    target.signingKeychainPassword = process.env.AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD || "admin";
    target.signingKeychainSeedScriptBase64 = fs.readFileSync(
      path.join(repoRoot, "scripts/deploy/managed-macos-signing-keychain.py")
    ).toString("base64");
  }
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
HOST_TARGETS_B64="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(Buffer.from(JSON.stringify(data.hostTargets || []), "utf8").toString("base64"));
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
GUEST_TARGET_COUNT="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(String((data.guestTargets || []).length));
'
)"
HOST_TARGET_LABELS="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const labels = (data.hostTargets || []).map(entry => `${entry.deviceName} [host]`);
process.stdout.write(labels.join(", "));
'
)"
HOST_TARGET_COUNT="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(String((data.hostTargets || []).length));
'
)"
# Physical-host installation still stops the app and connector. Broad fleet
# selection must not silently authorize that maintenance path.
if [[ "$HOST_TARGET_COUNT" != "0" && "$ALLOW_ACTIVE_WEBRTC_PROMOTION" != "1" ]]; then
  echo "Physical Mac host deployment requires an interrupting app/tunnel replacement; refusing normal rollout before host mutations." >&2
  echo "Use --allow-active-work-promotion only for explicitly authorized maintenance." >&2
  exit 1
fi
if [[ "$GUEST_TARGET_COUNT" != "0" && "$SKIP_MODEL_PROXY_BOOTSTRAP" != "1" ]]; then
  # Model transport is a runtime prerequisite, including on demo guests. Repair it
  # before promotion using each guest's own identity and preserve loaded signers.
  model_proxy_args=(--codex-proxy-only)
  if [[ -n "$TARGET_DEVICE_ID" ]]; then
    model_proxy_args+=(--device-id "$TARGET_DEVICE_ID")
  else
    model_proxy_args+=(--host-id "$HOST_ID")
  fi
  "$ROOT_DIR/scripts/deploy/bootstrap-remote-mac-vm.sh" "${model_proxy_args[@]}"
fi
GUEST_IOS_DEVICE_TARGET_COUNT="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const count = (data.guestTargets || []).filter(entry => Array.isArray(entry.iosDevices) && entry.iosDevices.length > 0).length;
process.stdout.write(String(count));
'
)"
GUEST_IOS_DEVICES_JSON="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const devices = [];
for (const target of data.guestTargets || []) {
  for (const device of target.iosDevices || []) {
    if (device && typeof device === "object") devices.push(device);
  }
}
process.stdout.write(JSON.stringify(devices));
'
)"

# Prefer the bridge endpoint declared for the selected managed device. Tart's
# host-only subnet can change when its network mode is reconfigured, so a
# process-wide default such as 192.168.64.1 can silently point at an obsolete
# bridge after a VM migration.
if [[ -z "${AGLIT_HOST_IOS_BRIDGE_BIND:-}" || -z "${AGLIT_HOST_IOS_BRIDGE_PORT:-}" ]]; then
  IFS=$'\t' read -r configured_ios_bridge_bind configured_ios_bridge_port < <(
    printf '%s' "$GUEST_IOS_DEVICES_JSON" | node -e '
const fs = require("fs");
const devices = JSON.parse(fs.readFileSync(0, "utf8"));
for (const device of devices) {
  if (!device || typeof device.bridgeUrl !== "string" || !device.bridgeUrl.trim()) continue;
  try {
    const url = new URL(device.bridgeUrl);
    process.stdout.write(`${url.hostname}\t${url.port || "51873"}\n`);
    break;
  } catch {}
}
'
  ) || true
  if [[ -z "${AGLIT_HOST_IOS_BRIDGE_BIND:-}" && -n "$configured_ios_bridge_bind" ]]; then
    AGLIT_HOST_IOS_BRIDGE_BIND="$configured_ios_bridge_bind"
  fi
  if [[ -z "${AGLIT_HOST_IOS_BRIDGE_PORT:-}" && -n "$configured_ios_bridge_port" ]]; then
    AGLIT_HOST_IOS_BRIDGE_PORT="$configured_ios_bridge_port"
  fi
fi

if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
  remove_physical_host_app_copies
else
  echo "Host runtime target selected; preserving physical host Aglit install for managed runtime."
fi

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
if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" != "1" && ! -d "$SOURCE_APP/Contents/Resources/workspaces" ]]; then
  echo "Source app is missing bundled workspace resources: $SOURCE_APP/Contents/Resources/workspaces" >&2
  echo "Build/package the managed macOS app with bundled workspaces before signing; deploy must not mutate the signed app bundle." >&2
  exit 1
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
if [[ "${AGLIT_MANAGED_MAC_HOST_LOCAL_MODE:-0}" == "1" ]]; then
  HOST_LOCAL_MODE=1
  host_payload_root="$(cd "$(dirname "$SOURCE_APP")" && pwd)"
  host_payload_app="$SOURCE_APP"
fi
RUNNING_INSIDE_TART_GUEST=0
if pgrep -f '[t]art-guest-agent' >/dev/null 2>&1; then
  RUNNING_INSIDE_TART_GUEST=1
fi

RSYNC_BASE_CMD=(rsync)
SSH_CONNECT_TIMEOUT_SECONDS="${AGLIT_MANAGED_HOST_SSH_CONNECT_TIMEOUT_SECONDS:-8}"
SSH_CONNECTION_ATTEMPTS="${AGLIT_MANAGED_HOST_SSH_CONNECTION_ATTEMPTS:-1}"
SSH_BASE_ARGS=(
  -o BatchMode=yes
  -o "ConnectTimeout=$SSH_CONNECT_TIMEOUT_SECONDS"
  -o "ConnectionAttempts=$SSH_CONNECTION_ATTEMPTS"
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=2
)

# A managed Tart guest and its owning physical host share a vmnet gateway. Sending a large
# signed bundle from that guest back to its own host through MagicDNS can hairpin through DERP,
# turning a local transfer into a 30+ minute upload. Prefer the gateway only after its Tailscale
# self identity exactly matches the registry-selected host; identifiers remain routing context,
# while SSH authentication still protects the transport boundary.
if [[ "$HOST_LOCAL_MODE" != "1" && "$RUNNING_INSIDE_TART_GUEST" == "1" ]]; then
  host_gateway="$(/sbin/route -n get default 2>/dev/null | awk '/gateway:/{print $2; exit}')"
  if [[ "$host_gateway" =~ ^[0-9A-Fa-f:.]+$ ]]; then
    host_ssh_user_prefix=""
    if [[ "$TAILSCALE_HOST" == *@* ]]; then
      host_ssh_user_prefix="${TAILSCALE_HOST%%@*}@"
    fi
    # Discovery is optional: a failed scan must retain the authenticated registry
    # SSH route, not abort deployment under set -e/pipefail.
    registry_host_keys="$(ssh-keyscan -T 5 "$host_endpoint" 2>/dev/null | awk '$2 ~ /^(ssh-|ecdsa-)/ {print $2 " " $3}' | sort -u || true)"
    gateway_host_keys="$(ssh-keyscan -T 5 "$host_gateway" 2>/dev/null | awk '$2 ~ /^(ssh-|ecdsa-)/ {print $2 " " $3}' | sort -u || true)"
    gateway_tailscale_dns="$(
      ssh "${SSH_BASE_ARGS[@]}" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        "${host_ssh_user_prefix}${host_gateway}" \
        "'/Applications/Tailscale.app/Contents/MacOS/Tailscale' status --json 2>/dev/null | python3 -c 'import json,sys; print(str(((json.load(sys.stdin).get(\"Self\") or {}).get(\"DNSName\") or \"\")).rstrip(\".\"))'" \
        2>/dev/null || true
    )"
    if [[ -n "$registry_host_keys" && "$registry_host_keys" == "$gateway_host_keys" &&
      -n "$gateway_tailscale_dns" && "$gateway_tailscale_dns" == "${host_endpoint%.}" ]]; then
      TAILSCALE_HOST="${host_ssh_user_prefix}${host_gateway}"
      SSH_BASE_ARGS+=( -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null )
      echo "Using verified Tart host gateway $host_gateway for managed host transport."
    fi
  fi
fi
export RSYNC_RSH="ssh ${SSH_BASE_ARGS[*]}"

echo "Deploy host: $TAILSCALE_HOST"
echo "Host identifier: ${HOST_ID:-$HOST_IDENTIFIER}"
echo "Guest targets: $GUEST_TARGET_LABELS"
echo "Host targets: ${HOST_TARGET_LABELS:-<none>}"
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
    ssh "${SSH_BASE_ARGS[@]}" "$TAILSCALE_HOST" "$host_path_prefix $command"
  fi
}

install_host_ios_bridge_for_guest_targets() {
  if [[ "$GUEST_IOS_DEVICE_TARGET_COUNT" == "0" ]]; then
    return 0
  fi

  local source_dir="$ROOT_DIR/packages/desktop-app/scripts/iphone"
  local installer="$source_dir/install-host-ios-device-bridge.js"
  local runtime_source_list
  runtime_source_list="$(node -e 'const fs=require("fs"); const sources=require(process.argv[1]).requiredRuntimeSources(); for (const source of sources) { fs.accessSync(source); console.log(source); }' "$installer")"
  local runtime_sources=()
  local runtime_js_sources=()
  local runtime_source
  local installed_bridge_dir='${HOME}/Library/Application Support/Aglit AI/host-ios-bridge'
  local installed_js_paths=""
  local installed_js_checks=""
  while IFS= read -r runtime_source; do
    runtime_sources+=("$runtime_source")
    if [[ "$runtime_source" == *.js ]]; then
      runtime_js_sources+=("$runtime_source")
      local installed_path="$installed_bridge_dir/$(basename "$runtime_source")"
      installed_js_paths+=" \"$installed_path\""
      installed_js_checks+="test -f \"$installed_path\" && "
    fi
  done <<< "$runtime_source_list"
  local bridge_runtime_fingerprint
  bridge_runtime_fingerprint="$(cat "${runtime_js_sources[@]}" | shasum -a 256 | awk '{print $1}')"
  local installed_bridge_fingerprint_check
  installed_bridge_fingerprint_check="${installed_js_checks}test \"\$(cat $installed_js_paths | shasum -a 256 | awk '{print \$1}')\" = '$bridge_runtime_fingerprint'"
  local bridge_install_arg=""
  if run_host_shell 'test -f "${HOME}/Library/LaunchAgents/ai.aglit.host-ios-bridge.plist" && test -x "${HOME}/Library/Application Support/Aglit AI/host-ios-bridge/iphone-video-capture"'; then
    # Preserve the configured native capture identity and existing LaunchAgent settings.
    # The installer rejects an incompatible adapter before updating any runtime files.
    bridge_install_arg="--update-runtime-only"
  fi

  local tunneld_label="${AGLIT_HOST_IOS_TUNNELD_LABEL:-ai.aglit.ios-tunneld}"
  local tunneld_host="${AGLIT_HOST_IOS_TUNNELD_HOST:-127.0.0.1}"
  local tunneld_port="${AGLIT_HOST_IOS_TUNNELD_PORT:-49151}"
  # The bridge only requires a reachable tunneld endpoint. Developers may already run
  # tunneld outside the canonical LaunchDaemon (for example from pymobiledevice3), and
  # requiring the exact launchd label turns an otherwise healthy physical-device setup
  # into a sudo-gated failure for unrelated desktop runtime-only rollouts.
  local tunneld_check="nc -z '$tunneld_host' '$tunneld_port' >/dev/null 2>&1"
  if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" ]]; then
    local existing_bridge_url="http://${AGLIT_HOST_IOS_BRIDGE_BIND:-192.168.64.1}:${AGLIT_HOST_IOS_BRIDGE_PORT:-51873}"
    if run_host_shell "curl -fsS -m 3 $(shell_quote "$existing_bridge_url/health") >/dev/null" && \
      run_host_shell "$installed_bridge_fingerprint_check" && \
      run_host_shell "$tunneld_check"; then
      echo "Host iOS bridge and tunneld are healthy, and the bridge matches source fingerprint $bridge_runtime_fingerprint; preserving them during desktop runtime-only rollout."
      return 0
    fi
    echo "Host iOS bridge or tunneld is missing, unhealthy, or stale; continuing desktop runtime-only rollout without refreshing the physical-iPhone toolchain."
    return 0
  fi

  echo "Installing host iOS bridge for $GUEST_IOS_DEVICE_TARGET_COUNT managed guest target(s) with physical iOS devices..."
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    (
      cd "$source_dir"
      if ! /bin/sh -lc "$tunneld_check"; then
        if ! sudo -n env \
          AGLIT_HOST_IOS_TUNNELD_LABEL="$tunneld_label" \
          AGLIT_HOST_IOS_TUNNELD_HOST="$tunneld_host" \
          AGLIT_HOST_IOS_TUNNELD_PORT="$tunneld_port" \
          node install-host-ios-device-bridge.js --install-tunneld; then
          echo "Managed host iOS tunneld is not provisioned. Run once on the physical host:" >&2
          echo "  cd $source_dir && sudo node install-host-ios-device-bridge.js --install-tunneld" >&2
          exit 1
        fi
      fi
      AGLIT_HOST_IOS_BRIDGE_BIND="${AGLIT_HOST_IOS_BRIDGE_BIND:-192.168.64.1}" \
        AGLIT_HOST_IOS_BRIDGE_PORT="${AGLIT_HOST_IOS_BRIDGE_PORT:-51873}" \
        AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK="${AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK:-1}" \
        AGLIT_IOS_WDA_TIMEOUT_MS="${AGLIT_IOS_WDA_TIMEOUT_MS:-30000}" \
        AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS="${AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS:-60000}" \
        AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS="${AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS:-180000}" \
        AGLIT_HOST_IOS_WATCHDOG_IOS_DEVICES_JSON="$GUEST_IOS_DEVICES_JSON" \
        node install-host-ios-device-bridge.js ${bridge_install_arg:+$bridge_install_arg}
    )
    local bridge_url="http://${AGLIT_HOST_IOS_BRIDGE_BIND:-192.168.64.1}:${AGLIT_HOST_IOS_BRIDGE_PORT:-51873}"
    local bridge_ready=0
    for _ in $(seq 1 30); do
      if curl -fsS -m 2 "$bridge_url/health" >/dev/null; then
        bridge_ready=1
        break
      fi
      sleep 1
    done
    if [[ "$bridge_ready" != "1" ]]; then
      echo "Host iOS bridge did not become healthy at $bridge_url/health" >&2
      exit 1
    fi
    local devices_response
    devices_response="$(curl -fsS -m 10 "$bridge_url/devices")"
    AGLIT_EXPECTED_IOS_DEVICES_JSON="$GUEST_IOS_DEVICES_JSON" node -e '
const expected = JSON.parse(process.env.AGLIT_EXPECTED_IOS_DEVICES_JSON || "[]");
const response = JSON.parse(process.argv[1] || "{}");
const devices = Array.isArray(response.devices) ? response.devices : [];
if (devices.length === 0) {
  throw new Error("Host iOS bridge returned no USB devices.");
}
const missing = expected.filter(config => {
  if (!config || typeof config !== "object") return false;
  const udid = typeof config.udid === "string" ? config.udid.trim() : "";
  const name = typeof config.name === "string" ? config.name.trim() : "";
  if (!udid && !name) return false;
  return !devices.some(device => (udid && device.udid === udid) || (name && device.name === name));
});
if (missing.length > 0) {
  throw new Error(`Host iOS bridge is missing configured USB device(s): ${missing.map(device => device.udid || device.name).join(", ")}`);
}
' "$devices_response"
    return 0
  fi

  local remote_bridge_stage="$DEPLOY_ROOT/$deploy_id/host-ios-bridge"
  local remote_bridge_stage_q
  local guest_ios_devices_json_q
  remote_bridge_stage_q="$(shell_quote "$remote_bridge_stage")"
  guest_ios_devices_json_q="$(shell_quote "$GUEST_IOS_DEVICES_JSON")"
  run_host_shell "rm -rf $remote_bridge_stage_q && mkdir -p $remote_bridge_stage_q" >/dev/null
  "${RSYNC_BASE_CMD[@]}" -a "$installer" "${runtime_sources[@]}" "${TAILSCALE_HOST}:$(printf '%q' "$remote_bridge_stage")/"
  if ! run_host_shell "$tunneld_check"; then
    if ! run_host_shell "
cd $remote_bridge_stage_q
sudo -n env \
  AGLIT_HOST_IOS_TUNNELD_LABEL=$(shell_quote "$tunneld_label") \
  AGLIT_HOST_IOS_TUNNELD_HOST=$(shell_quote "$tunneld_host") \
  AGLIT_HOST_IOS_TUNNELD_PORT=$(shell_quote "$tunneld_port") \
  node install-host-ios-device-bridge.js --install-tunneld
"; then
      echo "Managed host iOS tunneld is not provisioned and non-interactive sudo is unavailable." >&2
      echo "Run this once on the physical host, then retry the deploy:" >&2
      echo "  cd $remote_bridge_stage && sudo node install-host-ios-device-bridge.js --install-tunneld" >&2
      exit 1
    fi
  fi
  if ! run_host_shell "$tunneld_check"; then
    echo "Managed host iOS tunneld did not become healthy at $tunneld_host:$tunneld_port" >&2
    exit 1
  fi
  run_host_shell "
set -e
cd $remote_bridge_stage_q
AGLIT_HOST_IOS_BRIDGE_BIND='${AGLIT_HOST_IOS_BRIDGE_BIND:-192.168.64.1}' \
  AGLIT_HOST_IOS_BRIDGE_PORT='${AGLIT_HOST_IOS_BRIDGE_PORT:-51873}' \
  AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK='${AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK:-1}' \
  AGLIT_IOS_WDA_TIMEOUT_MS='${AGLIT_IOS_WDA_TIMEOUT_MS:-30000}' \
  AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS='${AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS:-60000}' \
  AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS='${AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS:-180000}' \
  AGLIT_HOST_IOS_WATCHDOG_IOS_DEVICES_JSON=$guest_ios_devices_json_q \
  node install-host-ios-device-bridge.js $bridge_install_arg
bridge_url='http://${AGLIT_HOST_IOS_BRIDGE_BIND:-192.168.64.1}:${AGLIT_HOST_IOS_BRIDGE_PORT:-51873}'
bridge_ready=0
for _ in \$(seq 1 30); do
  if curl -fsS -m 2 \"\$bridge_url/health\" >/dev/null; then
    bridge_ready=1
    break
  fi
  sleep 1
done
if [ \"\$bridge_ready\" != \"1\" ]; then
  echo \"Host iOS bridge did not become healthy at \$bridge_url/health\" >&2
  exit 1
fi
devices_response=\"\$(curl -fsS -m 10 \"\$bridge_url/devices\")\"
AGLIT_EXPECTED_IOS_DEVICES_JSON=$guest_ios_devices_json_q node -e '
const expected = JSON.parse(process.env.AGLIT_EXPECTED_IOS_DEVICES_JSON || \"[]\");
const response = JSON.parse(process.argv[1] || \"{}\");
const devices = Array.isArray(response.devices) ? response.devices : [];
if (devices.length === 0) {
  throw new Error(\"Host iOS bridge returned no USB devices.\");
}
const missing = expected.filter(config => {
  if (!config || typeof config !== \"object\") return false;
  const udid = typeof config.udid === \"string\" ? config.udid.trim() : \"\";
  const name = typeof config.name === \"string\" ? config.name.trim() : \"\";
  if (!udid && !name) return false;
  return !devices.some(device => (udid && device.udid === udid) || (name && device.name === name));
});
if (missing.length > 0) {
  throw new Error(\`Host iOS bridge is missing configured USB device(s): \${missing.map(device => device.udid || device.name).join(\", \")}\`);
}
' \"\$devices_response\"
"
}

disable_remote_physical_host_managed_runtime_for_vm_target() {
  echo "Ensuring remote physical host managed runtime is disabled for VM-only rollout..."
  run_host_shell '
set +e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
plist="$HOME/Library/LaunchAgents/$label.plist"
if launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
fi
launchctl disable "gui/$uid/$label" >/dev/null 2>&1 || true
if [ -f "$plist" ]; then
  backup="$plist.disabled-vm-target-$(date +%Y%m%d%H%M%S)"
  mv "$plist" "$backup" >/dev/null 2>&1 || true
  echo "Disabled physical host managed runtime plist: $backup"
fi
pkill -TERM -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
pkill -TERM -f "/Applications/Aglit AI.app/Contents/Resources/app/node_modules/cloudflared" >/dev/null 2>&1 || true
pkill -TERM -f "/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared" >/dev/null 2>&1 || true
sleep 2
if launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  echo "Warning: physical host managed runtime is still loaded after cleanup; continuing VM-only rollout." >&2
fi
if pgrep -f "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1; then
  echo "Warning: physical host Aglit AI process is still running after cleanup; continuing VM-only rollout." >&2
fi
' || echo "Warning: unable to verify physical host cleanup over SSH; continuing VM-only rollout." >&2
}

if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
  disable_remote_physical_host_managed_runtime_for_vm_target
fi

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

# Three parallel Tailscale runtime-delta tars routinely exceed 5 minutes.
# Bound the copy, but give the host transfer a Windows-class 30 minute budget.
HOST_TRANSFER_TIMEOUT_SECONDS="${AGLIT_MANAGED_HOST_TRANSFER_TIMEOUT_SECONDS:-1800}"

run_host_transfer_ssh() {
  # ServerAlive detects dead transports, but not an SSH channel that remains connected without
  # ever starting its remote command. Bound the entire transfer so pipefail tears down tar/gzip
  # and a retry can establish a fresh channel instead of retaining the payload for hours.
  /usr/bin/perl -e 'alarm shift; exec @ARGV' \
    "$HOST_TRANSFER_TIMEOUT_SECONDS" \
    /usr/bin/ssh \
    -o BatchMode=yes \
    -o ConnectTimeout=10 \
    -o ServerAliveInterval=15 \
    -o ServerAliveCountMax=4 \
    "$@"
}

run_managed_guest_shell() {
  local vm_name="$1"
  local guest_dns="$2"
  local guest_command="$3"
  local quoted_vm
  local quoted_command
  quoted_vm="$(shell_quote "$vm_name")"
  quoted_command="$(shell_quote "$guest_command")"

  if [[ -z "$guest_dns" ]]; then
    guest_dns="$(
      run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart ip $quoted_vm" 2>/dev/null \
        | tail -n 1 | tr -d '[:space:]'
    )"
  fi

  if [[ -n "$guest_dns" ]]; then
    local quoted_endpoint
    quoted_endpoint="$(shell_quote "admin@$guest_dns")"
    run_host_shell "
if ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 $quoted_endpoint true; then
  ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 $quoted_endpoint /bin/sh -lc $quoted_command
else
  PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc $quoted_command
fi
"
    return
  fi

  run_host_shell "PATH=\"\$HOME/.local/bin:\$PATH\" tart exec $quoted_vm /bin/sh -lc $quoted_command"
}

copy_full_bundle_to_host_cache() {
  local reason="${1:-full bundle}"
  local source_parent
  local source_name
  local host_payload_cache_root_q
  local host_payload_app_q
  local incoming_name
  local incoming_q
  local archive_name
  local archive_q
  local archive_sha256
  local archive_sha256_name
  local archive_sha256_q
  local extracted_sha256_q
  local source_build_info
  local source_build_info_sha256
  local host_cache_status
  local local_archive
  local extract_root
  local extract_root_q

  source_parent="$(cd "$(dirname "$SOURCE_APP")" && pwd)"
  source_name="$(basename "$SOURCE_APP")"
  host_payload_cache_root_q="$(shell_quote "$host_payload_cache_root")"
  host_payload_app_q="$(shell_quote "$host_payload_app")"
  # Transfer one deterministic compressed archive so high-latency hosts avoid a round trip for
  # every file. The stable remote archive name lets rsync preserve and resume partial bytes across
  # deploy retries; extraction and cache promotion happen only after the transfer completes.
  incoming_name=".$source_name.incoming"
  incoming_q="$(shell_quote "$host_payload_cache_root/$incoming_name")"
  archive_name=".$source_name.bundle.tar.gz"
  archive_q="$(shell_quote "$host_payload_cache_root/$archive_name")"
  archive_sha256_name="$archive_name.sha256"
  archive_sha256_q="$(shell_quote "$host_payload_cache_root/$archive_sha256_name")"
  extracted_sha256_q="$(shell_quote "$host_payload_cache_root/.$source_name.extracted.sha256")"
  source_build_info="$SOURCE_APP/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json"
  if [[ ! -f "$source_build_info" ]]; then
    source_build_info="$SOURCE_APP/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
  fi
  [[ -f "$source_build_info" ]] || die "Managed source bundle is missing build-info.json: $SOURCE_APP"
  source_build_info_sha256="$(shasum -a 256 "$source_build_info" | awk '{print $1}')"
  local_archive="${TMPDIR:-/tmp}/aglit-managed-${HOST_IDENTIFIER//[^A-Za-z0-9._-]/-}.tar.gz"
  extract_root="$host_payload_cache_root/.bundle-extract-$deploy_id"
  extract_root_q="$(shell_quote "$extract_root")"

  echo "Preparing deterministic compressed archive for $reason..."
  COPYFILE_DISABLE=1 tar -C "$source_parent" -cf - "$source_name" | gzip -1n > "$local_archive"
  archive_sha256="$(shasum -a 256 "$local_archive" | awk '{print $1}')"
  host_cache_status="$(run_host_shell "
    set -e
    mkdir -p $host_payload_cache_root_q
    expected_hash='$archive_sha256'
    expected_build_info_hash='$source_build_info_sha256'
    previous_extracted_hash=\$(cat $extracted_sha256_q 2>/dev/null || true)
    previous_transfer_hash=\$(cat $archive_sha256_q 2>/dev/null || true)
    remote_build_info=$host_payload_app_q/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json
    if [ ! -f \"\$remote_build_info\" ]; then
      remote_build_info=$host_payload_app_q/Contents/Resources/app/dist-electron/desktop-app/build-info.json
    fi
    remote_build_info_hash=\$(shasum -a 256 \"\$remote_build_info\" 2>/dev/null | awk '{print \$1}')
    if { [ \"\$previous_extracted_hash\" = \"\$expected_hash\" ] ||
         [ \"\$previous_transfer_hash\" = \"\$expected_hash\" ]; } &&
       [ \"\$remote_build_info_hash\" = \"\$expected_build_info_hash\" ] &&
       codesign --verify --deep --strict $host_payload_app_q >/dev/null 2>&1; then
      printf '%s\\n' \"\$expected_hash\" > $extracted_sha256_q
      printf 'ready\\n'
    fi
  ")"
  if [[ "$host_cache_status" == "ready" ]]; then
    rm -f "$local_archive"
    echo "Reusing verified extracted $reason from managed host cache."
    return 0
  fi
  echo "Copying $reason to host staging area with resumable archive transfer..."
  run_host_shell "
    set -e
    mkdir -p $host_payload_cache_root_q
    expected_hash='$archive_sha256'
    previous_hash=\$(cat $archive_sha256_q 2>/dev/null || true)
    if [ \"\$previous_hash\" != \"\$expected_hash\" ]; then
      rm -f $archive_q $archive_sha256_q
    fi
    printf '%s\\n' \"\$expected_hash\" > $archive_sha256_q
  " >/dev/null
  local host_transfer_io_timeout_seconds="${AGLIT_MANAGED_HOST_TRANSFER_IO_TIMEOUT_SECONDS:-60}"
  "${RSYNC_BASE_CMD[@]}" -a --inplace --append --partial \
      --timeout="$host_transfer_io_timeout_seconds" \
      "$local_archive" \
      "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_cache_root/$archive_name")"
  rm -f "$local_archive"
  run_host_shell "
    set -e
    incoming=$incoming_q
    target=$host_payload_app_q
    archive=$archive_q
    archive_hash_file=$archive_sha256_q
    extract_root=$extract_root_q
    expected_hash='$archive_sha256'
    actual_hash=\$(shasum -a 256 \"\$archive\" | awk '{print \$1}')
    test \"\$actual_hash\" = \"\$expected_hash\"
    rm -rf \"\$extract_root\" \"\$incoming\"
    mkdir -p \"\$extract_root\"
    gunzip -c \"\$archive\" | tar -xf - -C \"\$extract_root\"
    test -x \"\$extract_root/$source_name/Contents/MacOS/Aglit AI\"
    mv \"\$extract_root/$source_name\" \"\$incoming\"
    rmdir \"\$extract_root\"
    rm -rf \"\$target\"
    mv \"\$incoming\" \"\$target\"
    touch \"\$target\"
    printf '%s\\n' \"\$expected_hash\" > $extracted_sha256_q
    rm -f \"\$archive\" \"\$archive_hash_file\"
  "
}

verify_managed_guest_anywhere_access() {
  local device_id="$1"
  local device_name="$2"
  local vm_name="$3"
  local remote_port="$4"
  local guest_dns="${5:-}"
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
      run_managed_guest_shell "$vm_name" "$guest_dns" "python3 - $(shell_quote "$remote_port") <<'PY_ACCESS'
import json
import os
import sys
import urllib.request

remote_port = int(sys.argv[1])
config_path = (os.environ.get(\"AGLIT_API_SDK_IPC_CONFIG_PATH\") or os.environ.get(\"AGLIT_SDK_IPC_CONFIG_PATH\") or os.path.join(os.environ.get(\"AGLIT_SDK_IPC_DIR\") or os.path.expanduser(\"~/Library/Application Support/Aglit AI/ipc\"), \"sdk-ipc.json\"))
with open(config_path, \"r\", encoding=\"utf-8\") as sdk_config:
    token = str((json.load(sdk_config) or {}).get(\"token\") or \"\").strip()
if not token:
    raise RuntimeError(\"SDK credential unavailable; refusing access verification\")
headers = {\"x-aglit-sdk-authorization\": token}
def read_local(port, route):
    request = urllib.request.Request(f\"http://127.0.0.1:{port}{route}\", headers=headers)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)
read_local(remote_port, \"/health\")
status = read_local(remote_port, \"/__aglit/deploy/status\").get(\"supervisor\") or {}
generation = (status.get(\"generations\") or {}).get(status.get(\"activeGenerationId\")) or {}
main_port = generation.get(\"mainPort\")
if not isinstance(main_port, int) or not 0 < main_port < 65536:
    raise RuntimeError(\"Active generation port unavailable; refusing access verification\")
print(json.dumps(read_local(main_port, \"/system/remote-user-access\")))
PY_ACCESS" 2>/dev/null || true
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
    run_managed_guest_shell "$vm_name" "$guest_dns" 'printf "%s" "$HOME"' 2>/dev/null || true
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
    local local_status_ok=0
    if check_status; then
      local_status_ok=1
    fi
    # The device-specific stable alias is the canonical external route and its deploy-supervisor
    # health payload already proves active-generation remote health. Do not make that proof depend
    # on a second SSH/Tart guest-shell hop that can be saturated while the app itself is healthy.
    if check_external_alias; then
      if (( local_status_ok == 1 )); then
        echo "Managed app reports ready Anywhere Access and the stable alias resolves to ${device_name} (${device_id}) inside ${vm_name}."
      else
        echo "Stable device alias reports a healthy managed generation for ${device_name} (${device_id}); guest-shell ownership probe was unavailable."
      fi
      return 0
    fi
    if (( local_status_ok == 1 )); then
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
  if [[ "${AGLIT_MANAGED_MAC_SKIP_HOST_DELTA_COPY:-0}" == "1" ]]; then
    echo "Skipping host delta payload copy; reusing existing host payload cache."
  elif [[ "$DELTA_JS_ONLY" == "1" ]]; then
    host_payload_resources_q="$(shell_quote "$host_payload_app/Contents/Resources")"
    host_payload_unpacked_q="$(shell_quote "$host_payload_app/Contents/Resources/app.asar.unpacked")"
    run_host_shell "mkdir -p '$host_payload_app/Contents/Resources/app.asar.unpacked/dist-electron' '$host_payload_frameworks_dir'" >/dev/null
    echo "Copying JS/runtime delta payload to host staging area..."
    if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" != "1" ]]; then
      gzip -1 -c "$SOURCE_APP/Contents/Resources/app.asar" | \
        run_host_transfer_ssh "$TAILSCALE_HOST" "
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
    if [[ -d "$source_runtime_root/node_modules/@aglit-ai/sdk" ]]; then
      runtime_delta_entries+=(node_modules/@aglit-ai/sdk)
    fi
    if [[ -d "$source_runtime_root/node_modules/node-pty" ]]; then
      runtime_delta_entries+=(node_modules/node-pty)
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
    runtime_delta_stage_root="$(mktemp -d "${TMPDIR:-/tmp}/aglit-managed-runtime-delta.${delta_entry_suffix}.XXXXXX")"
    runtime_delta_tar_args=(-C "$source_runtime_root" "${runtime_delta_entries[@]}")
    bundled_workspace_resources="$SOURCE_APP/Contents/Resources/workspaces"
    if [[ -d "$bundled_workspace_resources" ]]; then
      cp -R "$bundled_workspace_resources" "$runtime_delta_stage_root/$bundled_workspace_delta_entry"
      runtime_delta_tar_args+=(-C "$runtime_delta_stage_root" "$bundled_workspace_delta_entry")
    fi
    bundled_action_tools_resources="$SOURCE_APP/Contents/Resources/action-tools"
    if [[ -d "$bundled_action_tools_resources" ]]; then
      cp -R "$bundled_action_tools_resources" "$runtime_delta_stage_root/$bundled_action_tools_delta_entry"
      runtime_delta_tar_args+=(-C "$runtime_delta_stage_root" "$bundled_action_tools_delta_entry")
    fi
    # Preserve the version and bytes already sealed into the source artifact.
    bundled_chrome_extension_resources="$SOURCE_APP/Contents/Resources/chrome-extension"
    if [[ ! -f "$bundled_chrome_extension_resources/manifest.json" ]]; then
      echo "Managed source artifact is missing its Chrome extension manifest" >&2
      exit 1
    fi
    if [[ -d "$bundled_chrome_extension_resources" ]]; then
      cp -R "$bundled_chrome_extension_resources" "$runtime_delta_stage_root/$bundled_chrome_extension_delta_entry"
      runtime_delta_tar_args+=(-C "$runtime_delta_stage_root" "$bundled_chrome_extension_delta_entry")
    fi
    (
      trap 'rm -rf "$runtime_delta_stage_root"' EXIT INT TERM
      COPYFILE_DISABLE=1 tar -cf - "${runtime_delta_tar_args[@]}" | gzip -1 | \
        run_host_transfer_ssh "$TAILSCALE_HOST" "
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
        if [ -d \"\$incoming_dir/node_modules/@aglit-ai\" ]; then
          mkdir -p \"\$target_parent/node_modules/@aglit-ai\"
          for package_dir in \"\$incoming_dir\"/node_modules/@aglit-ai/*; do
            [ -d \"\$package_dir\" ] || continue
            package_name=\$(basename \"\$package_dir\")
            rm -rf \"\$target_parent/node_modules/@aglit-ai/\$package_name\"
            mv \"\$package_dir\" \"\$target_parent/node_modules/@aglit-ai/\$package_name\"
          done
          rmdir \"\$incoming_dir/node_modules/@aglit-ai\" 2>/dev/null || true
          rmdir \"\$incoming_dir/node_modules\" 2>/dev/null || true
        fi
        if [ -d \"\$incoming_dir/node_modules/node-pty\" ]; then
          mkdir -p \"\$target_parent/node_modules\"
          rm -rf \"\$target_parent/node_modules/node-pty\"
          mv \"\$incoming_dir/node_modules/node-pty\" \"\$target_parent/node_modules/node-pty\"
          rmdir \"\$incoming_dir/node_modules\" 2>/dev/null || true
        fi
        workspace_delta_dir=\$(find \"\$incoming_dir\" -maxdepth 1 -type d -name '__aglit_bundled_workspaces*' -print -quit)
        if [ -n \"\$workspace_delta_dir\" ]; then
          rm -rf \"\$target_resources/workspaces\"
          mv \"\$workspace_delta_dir\" \"\$target_resources/workspaces\"
        fi
        action_tools_delta_dir=\$(find \"\$incoming_dir\" -maxdepth 1 -type d -name '__aglit_action_tools*' -print -quit)
        if [ -n \"\$action_tools_delta_dir\" ]; then
          rm -rf \"\$target_resources/action-tools\"
          mv \"\$action_tools_delta_dir\" \"\$target_resources/action-tools\"
        fi
        chrome_extension_delta_dir=\$(find \"\$incoming_dir\" -maxdepth 1 -type d -name '__aglit_chrome_extension*' -print -quit)
        if [ -n \"\$chrome_extension_delta_dir\" ]; then
          rm -rf \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n rm -rf \"\$target_resources/chrome-extension\"
          mv \"\$chrome_extension_delta_dir\" \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n mv \"\$chrome_extension_delta_dir\" \"\$target_resources/chrome-extension\"
          chmod -R a+rX \"\$target_resources/chrome-extension\" 2>/dev/null || sudo -n chmod -R a+rX \"\$target_resources/chrome-extension\"
        fi
        rmdir \"\$incoming_dir\" || true
        "
    )
    if [[ -d "$SOURCE_APP/Contents/Frameworks" ]]; then
      while IFS= read -r framework_lib; do
        [[ -n "$framework_lib" ]] || continue
        rsync_args=(-a --inplace)
        if [[ "${AGLIT_MANAGED_MAC_RSYNC_ITEMIZE:-0}" == "1" ]]; then
          rsync_args+=(--itemize-changes)
        fi
        "${RSYNC_BASE_CMD[@]}" "${rsync_args[@]}" \
          "$framework_lib" \
          "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_frameworks_dir")/"
      done < <(find "$SOURCE_APP/Contents/Frameworks" -maxdepth 1 -type f -name 'libvips-cpp*.dylib' | sort)
    fi
    if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" && -d "$SOURCE_APP/Contents/_CodeSignature" ]]; then
      echo "Copying deployer-sealed CodeSignature so guests do not need the Developer ID key."
      rsync_args=(-a --inplace)
      if [[ "${AGLIT_MANAGED_MAC_RSYNC_ITEMIZE:-0}" == "1" ]]; then
        rsync_args+=(--itemize-changes)
      fi
      "${RSYNC_BASE_CMD[@]}" "${rsync_args[@]}" \
        "$SOURCE_APP/Contents/_CodeSignature/" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app/Contents/_CodeSignature")/"
      if [[ -f "$SOURCE_APP/Contents/CodeResources" ]]; then
        "${RSYNC_BASE_CMD[@]}" "${rsync_args[@]}" \
          "$SOURCE_APP/Contents/CodeResources" \
          "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app/Contents/CodeResources")"
      fi
    fi
    host_payload_executable_q="$(shell_quote "$host_payload_app/Contents/MacOS/Aglit AI")"
    if ! run_host_shell "test -f $host_payload_executable_q" >/dev/null 2>&1; then
      if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" ]]; then
        echo "Host payload cache contains a runtime delta only; the guest will clone its canonical app before applying it."
      else
        echo "Host payload cache is missing the full app skeleton; copying the full bundle so guest fallback installs have an executable."
        copy_full_bundle_to_host_cache "full app skeleton"
      fi
    fi
  else
    # Build metadata does not identify every byte or nested signature in an app bundle.
    # Reuse only through the deterministic archive path, which validates the exact archive,
    # extracted build metadata, and deep code signature before accepting the host cache.
    copy_full_bundle_to_host_cache "full bundle"
  fi
fi

install_host_ios_bridge_for_guest_targets

ensure_host_google_chrome() {
  if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
    return 0
  fi

  local install_script
  install_script='set -euo pipefail
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [[ -x "$chrome" ]]; then
  exit 0
fi
tmp="$(mktemp -d /tmp/aglit-chrome-bootstrap.XXXXXX)"
mount=""
cleanup() {
  if [[ -n "$mount" ]]; then hdiutil detach "$mount" -quiet >/dev/null 2>&1 || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
for url in \
  https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg \
  https://dl.google.com/chrome/mac/stable/GGRO/googlechrome.dmg; do
  if curl -fL --retry 3 --connect-timeout 20 -o "$tmp/googlechrome.dmg" "$url"; then break; fi
done
[[ -s "$tmp/googlechrome.dmg" ]] || { echo "Google Chrome download failed" >&2; exit 1; }
mount="$(hdiutil attach "$tmp/googlechrome.dmg" -nobrowse -readonly | awk '\''/\/Volumes\// {sub(/^.*\/Volumes\//,"/Volumes/"); print; exit}'\'')"
[[ -n "$mount" && -d "$mount/Google Chrome.app" ]] || { echo "Google Chrome DMG did not contain the app" >&2; exit 1; }
rm -rf "/Applications/Google Chrome.app" 2>/dev/null || sudo -n rm -rf "/Applications/Google Chrome.app"
cp -R "$mount/Google Chrome.app" "/Applications/Google Chrome.app" 2>/dev/null || sudo -n cp -R "$mount/Google Chrome.app" "/Applications/Google Chrome.app"
[[ -x "$chrome" ]] || { echo "Google Chrome installation did not produce an executable" >&2; exit 1; }
echo "Installed Google Chrome for managed host runtime."'

  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    /bin/bash -lc "$install_script"
  else
    ssh "${SSH_BASE_ARGS[@]}" "$TAILSCALE_HOST" /bin/bash -lc "$(printf '%q' "$install_script")"
  fi
}

deploy_host_runtime_targets() {
  if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
    return 0
  fi

  echo "Deploying managed mac host runtime target(s)..."
  local host_env_cmd host_runtime_python
  host_runtime_python="$host_payload_app/Contents/Resources/python-standalone/python/bin/python3.11"
  if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" ]]; then
    # Runtime deltas intentionally omit the standalone Python payload. Use the
    # canonical installed bundle to apply the delta on physical host targets.
    host_runtime_python="$TARGET_APP/Contents/Resources/python-standalone/python/bin/python3.11"
  elif [[ "$HOST_LOCAL_MODE" == "1" && ! -x "$host_runtime_python" ]]; then
    host_runtime_python="$(command -v python3)"
  fi
  host_env_cmd="$(
    printf 'env PATH=%q PYTHONDONTWRITEBYTECODE=%q HOST_RUNTIME_DEPLOY_ROOT=%q HOST_RUNTIME_DEPLOY_ID=%q HOST_RUNTIME_PAYLOAD_APP=%q HOST_RUNTIME_TARGET_APP=%q HOST_RUNTIME_SMOKE_WAIT_SECONDS=%q AGLIT_CLOUDFLARE_TURN_TTL_SECONDS=%q AGLIT_WEBRTC_MEDIA_FANOUT=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL=%q AGLIT_MANAGED_GENERATION_NICE=%q AGLIT_MANAGED_GENERATIONS_KEEP=%q %q -c %q' \
      '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' \
      '1' \
      "$DEPLOY_ROOT" \
      "$deploy_id" \
      "$host_payload_app" \
      "$TARGET_APP" \
      "$SMOKE_WAIT_SECONDS" \
      "${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}" \
      "${AGLIT_WEBRTC_MEDIA_FANOUT:-}" \
      "${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL:-}" \
      "${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL:-}" \
      "${AGLIT_MANAGED_GENERATION_NICE:-0}" \
      "${AGLIT_MANAGED_GENERATIONS_KEEP:-1}" \
      "$host_runtime_python" \
      "$PYTHON_STDIN_ENV_BOOTSTRAP"
  )"
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    env \
      -u AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY \
      -u AGLIT_CLOUDFLARE_TURN_KEY_ID \
      -u AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN \
      PYTHONDONTWRITEBYTECODE=1 \
      HOST_RUNTIME_DEPLOY_ROOT="$DEPLOY_ROOT" \
      HOST_RUNTIME_DEPLOY_ID="$deploy_id" \
      HOST_RUNTIME_PAYLOAD_APP="$host_payload_app" \
      HOST_RUNTIME_TARGET_APP="$TARGET_APP" \
      HOST_RUNTIME_SMOKE_WAIT_SECONDS="$SMOKE_WAIT_SECONDS" \
      AGLIT_CLOUDFLARE_TURN_TTL_SECONDS="${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}" \
      AGLIT_WEBRTC_MEDIA_FANOUT="${AGLIT_WEBRTC_MEDIA_FANOUT:-}" \
      AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL="${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL:-}" \
      AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL="${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL:-}" \
      AGLIT_MANAGED_GENERATION_NICE="${AGLIT_MANAGED_GENERATION_NICE:-0}" \
      AGLIT_MANAGED_GENERATIONS_KEEP="${AGLIT_MANAGED_GENERATIONS_KEEP:-1}" \
      python3 -c "$PYTHON_FD_ENV_BOOTSTRAP" 3< <(HOST_RUNTIME_TARGETS_B64="$HOST_TARGETS_B64" emit_managed_secret_env_preamble) <<'PY'
import base64
import json
import os
import plistlib
import shutil
import subprocess
import time
import urllib.request

def run(cmd, check=False, input_bytes=None):
    return subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)

def stop_label(label):
    uid = str(os.getuid())
    run(['launchctl', 'bootout', f'gui/{uid}/{label}'])

def choose_target_app(requested):
    if requested.startswith('/Applications') and not os.access('/Applications', os.W_OK):
        return os.path.expanduser('~/Applications/Aglit AI.app')
    return requested

def copy_app(source, target, deploy_root, deploy_id):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    backup_root = os.path.join(deploy_root, 'backups')
    os.makedirs(backup_root, exist_ok=True)
    if os.path.exists(target):
        backup = os.path.join(backup_root, f'host-Aglit-AI-{deploy_id}.app')
        if os.path.exists(backup):
            shutil.rmtree(backup)
        shutil.move(target, backup)
    incoming = f'{target}.incoming-{deploy_id}'
    if os.path.exists(incoming):
        shutil.rmtree(incoming)
    shutil.copytree(source, incoming, symlinks=True)
    os.rename(incoming, target)

def write_launch_agent(app_path, target):
    label = 'ai.aglit.desktop.managed'
    launch_agents = os.path.expanduser('~/Library/LaunchAgents')
    log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
    os.makedirs(launch_agents, exist_ok=True)
    os.makedirs(log_dir, exist_ok=True)
    workspace_ids = ','.join(str(value).strip() for value in target.get('managedWorkspaceIds') or [] if str(value).strip())
    executable = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
    bundled_workspaces = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
    env = {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': target.get('deviceId') or '',
        'AGLIT_MANAGED_DEVICE_ID': target.get('deviceId') or '',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': target.get('deviceName') or 'Agle',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': '1' if target.get('requireAnywhereAccessTwoFactor') else '0',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': '1' if target.get('emailTaskTriggersEnabled') else '0',
        'AGLIT_MANAGED_WORKSPACE_IDS': workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspaces,
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'PYTHONDONTWRITEBYTECODE': '1',
        'AGLIT_CLOUDFLARE_TURN_KEY_ID': os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', ''),
        'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN': os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', ''),
        'AGLIT_CLOUDFLARE_TURN_TTL_SECONDS': os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''),
        'AGLIT_WEBRTC_MEDIA_FANOUT': os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''),
        'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL': os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''),
        'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL': os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''),
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_MANAGED_APP_RENICE': '0',
        'AGLIT_MANAGED_APP_NICE': '0',
        'AGLIT_MANAGED_GENERATIONS_KEEP': os.environ.get('AGLIT_MANAGED_GENERATIONS_KEEP', '1'),
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
            'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
            os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
        ),
        'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': os.environ.get(
            'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', ''
        ),
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', ''),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', ''),
        'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
    }
    payload = {
        'Label': label,
        'ProgramArguments': [
            executable,
            '--aglit-runtime-supervisor',
        ],
        'WorkingDirectory': os.path.expanduser('~'),
        'RunAtLoad': True,
        'KeepAlive': True,
        'AbandonProcessGroup': True,
        'Nice': 0,
        'EnvironmentVariables': env,
        'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
        'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
    }
    plist_path = os.path.join(launch_agents, f'{label}.plist')
    with open(plist_path, 'wb') as handle:
        plistlib.dump(payload, handle)
    return label, plist_path

def seed_identity(target):
    identity = target.get('deviceIdentity') if isinstance(target.get('deviceIdentity'), dict) else {}
    private_key = identity.get('privateKeyBase64') if isinstance(identity.get('privateKeyBase64'), str) else ''
    if not private_key:
        return
    state_dir = os.path.expanduser('~/Library/Application Support/Aglit AI')
    os.makedirs(state_dir, exist_ok=True)
    key_path = os.path.join(state_dir, 'app-rsa-key.pem')
    with open(key_path, 'wb') as handle:
        handle.write(base64.b64decode(private_key))
    os.chmod(key_path, 0o600)


def find_tart_binary():
    for candidate in (
        shutil.which('tart'),
        os.path.expanduser('~/.local/bin/tart'),
        os.path.expanduser('~/.local/opt/tart.app/Contents/MacOS/tart'),
        '/opt/homebrew/bin/tart',
        '/usr/local/bin/tart',
    ):
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError('Tart is not installed on the managed host or is not on PATH.')

def is_source_vm_running(tart, vm_name):
    result = run([tart, 'get', vm_name, '--format', 'json'])
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode('utf-8', 'replace') or result.stdout.decode('utf-8', 'replace'))
    try:
        return json.loads(result.stdout.decode('utf-8')).get('Running') is True
    except Exception as exc:
        raise RuntimeError(f'could not parse Tart state for {vm_name}: {exc}') from exc

def stop_source_vm_runtime(target):
    vm_name = str(target.get('vmName') or '').strip()
    if not vm_name:
        return
    tart = find_tart_binary()
    if not is_source_vm_running(tart, vm_name):
        print(f'source VM {vm_name} is not running; no duplicate managed runtime to stop')
        return
    script = '''
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared' >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/Resources/app/node_modules/cloudflared' >/dev/null 2>&1 || true
'''
    result = run([tart, 'exec', vm_name, '/bin/sh', '-lc', script])
    if result.returncode != 0:
        raise RuntimeError(
            f'failed to stop source VM managed runtime in {vm_name}: '
            f'{result.stderr.decode("utf-8", "replace") or result.stdout.decode("utf-8", "replace")}'
        )

def migrate_state_from_source_vm(target, deploy_root, deploy_id):
    vm_name = str(target.get('vmName') or '').strip()
    if not vm_name:
        return
    tart = find_tart_binary()
    if not is_source_vm_running(tart, vm_name):
        print(f'source VM {vm_name} is not running; skipping VM-to-host state migration')
        return
    source_state_check = run([
        tart,
        'exec',
        vm_name,
        '/bin/sh',
        '-lc',
        'test -d "$HOME/Library/Application Support/Aglit AI"',
    ])
    if source_state_check.returncode != 0:
        print(f'source VM {vm_name} has no Aglit state directory to migrate')
        return
    state_parent = os.path.expanduser('~/Library/Application Support')
    state_dir = os.path.join(state_parent, 'Aglit AI')
    safe_vm_name = ''.join(ch if ch.isalnum() or ch in '._-' else '-' for ch in vm_name)
    marker_path = os.path.join(state_dir, f'.host-runtime-migrated-from-{safe_vm_name}')
    if os.path.exists(marker_path):
        print(f'host state already migrated from {vm_name}')
        return
    os.makedirs(state_parent, exist_ok=True)
    backup_root = os.path.join(deploy_root, 'backups')
    os.makedirs(backup_root, exist_ok=True)
    if os.path.isdir(state_dir) and os.listdir(state_dir):
        backup_dir = os.path.join(backup_root, f'host-state-before-{deploy_id}')
        if not os.path.exists(backup_dir):
            shutil.copytree(state_dir, backup_dir, symlinks=True)
    excludes = [
        'Aglit AI/logs',
        'Aglit AI/logs/*',
        'Aglit AI/Cache',
        'Aglit AI/Cache/*',
        'Aglit AI/Caches',
        'Aglit AI/Caches/*',
        'Aglit AI/Code Cache',
        'Aglit AI/Code Cache/*',
        'Aglit AI/DawnCache',
        'Aglit AI/DawnCache/*',
        'Aglit AI/GPUCache',
        'Aglit AI/GPUCache/*',
        'Aglit AI/Crashpad',
        'Aglit AI/Crashpad/*',
        'Aglit AI/Service Worker/CacheStorage',
        'Aglit AI/Service Worker/CacheStorage/*',
        'Aglit AI/ipc',
        'Aglit AI/ipc/*',
        'Aglit AI/tmp',
        'Aglit AI/tmp/*',
        'Aglit AI/temp',
        'Aglit AI/temp/*',
        'Aglit AI/Singleton*',
        'Aglit AI/*.sock',
        'Aglit AI/**/*.sock',
        'Aglit AI/*.socket',
        'Aglit AI/**/*.socket',
    ]
    exclude_args = ' '.join(f'--exclude {json.dumps(pattern)}' for pattern in excludes)
    source_script = f'''set -e
src="$HOME/Library/Application Support"
if [ ! -d "$src/Aglit AI" ]; then
  exit 0
fi
tar {exclude_args} -C "$src" -cf - "Aglit AI"
'''
    source = subprocess.Popen(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', source_script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    extract = subprocess.run(['tar', '-xf', '-', '-C', state_parent], stdin=source.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if source.stdout:
        source.stdout.close()
    source_stderr = source.stderr.read().decode('utf-8', 'replace') if source.stderr else ''
    source_rc = source.wait()
    if source_rc != 0:
        raise RuntimeError(f'failed to archive source VM state from {vm_name}: {source_stderr}')
    if extract.returncode != 0:
        raise RuntimeError(f'failed to extract migrated host state: {extract.stderr.decode("utf-8", "replace")}')
    os.makedirs(state_dir, exist_ok=True)
    with open(marker_path, 'w', encoding='utf-8') as handle:
        handle.write(f'{deploy_id}\n')
    print(f'migrated durable Aglit state from source VM {vm_name} to host')

def wait_health(remote_port, timeout_s):
    deadline = time.time() + timeout_s
    urls = [
        f'http://127.0.0.1:{remote_port}/health',
        f'http://127.0.0.1:{remote_port - 1}/health',
    ]
    last_error = ''
    while time.time() < deadline:
        for url in urls:
            try:
                with urllib.request.urlopen(url, timeout=3) as response:
                    body = response.read().decode('utf-8', 'replace')
                    if response.status == 200 and '"ok"' in body:
                        return url
            except Exception as exc:
                last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f'host runtime health did not become ready: {last_error}')

deploy_root = os.environ['HOST_RUNTIME_DEPLOY_ROOT']
deploy_id = os.environ['HOST_RUNTIME_DEPLOY_ID']
payload_app = os.environ['HOST_RUNTIME_PAYLOAD_APP']
requested_target_app = os.environ['HOST_RUNTIME_TARGET_APP']
targets = json.loads(base64.b64decode(os.environ['HOST_RUNTIME_TARGETS_B64']).decode('utf-8'))
if len(targets) != 1:
    raise RuntimeError(f'expected exactly one host runtime target, got {len(targets)}')
target = targets[0]
remote_port = int(target.get('remotePort') or 49118)
smoke_wait = int(os.environ.get('HOST_RUNTIME_SMOKE_WAIT_SECONDS') or '90')
target_app = choose_target_app(requested_target_app)
if not os.path.isfile(os.path.join(payload_app, 'Contents', 'MacOS', 'Aglit AI')):
    raise RuntimeError('Host runtime requires a complete app bundle; retry with --managed-full-bundle before stopping the installed runtime.')
label = 'ai.aglit.desktop.managed'
stop_label(label)
legacy_label = 'ai.aglit.desktop.prod'
stop_label(legacy_label)
run(['launchctl', 'disable', f'gui/{os.getuid()}/{legacy_label}'])
run(['pkill', '-f', f'{target_app}/Contents/MacOS/Aglit AI'])
run(['pkill', '-f', 'Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared'])
stop_source_vm_runtime(target)
migrate_state_from_source_vm(target, deploy_root, deploy_id)
copy_app(payload_app, target_app, deploy_root, deploy_id)
seed_identity(target)
label, plist_path = write_launch_agent(target_app, target)
uid = str(os.getuid())
run(['launchctl', 'enable', f'gui/{uid}/{label}'])
run(['launchctl', 'bootstrap', f'gui/{uid}', plist_path])
run(['launchctl', 'kickstart', '-k', f'gui/{uid}/{label}'])
ready_url = wait_health(remote_port, smoke_wait)
print(json.dumps({'ok': True, 'targetApp': target_app, 'readyUrl': ready_url, 'deviceId': target.get('deviceId')}))
PY
  else
    {
      HOST_RUNTIME_TARGETS_B64="$HOST_TARGETS_B64" emit_managed_secret_env_preamble
      cat <<'PY'
import base64
import json
import os
import plistlib
import shutil
import subprocess
import time
import urllib.request

def run(cmd, check=False, input_bytes=None):
    return subprocess.run(cmd, input=input_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)

def stop_label(label):
    uid = str(os.getuid())
    run(['launchctl', 'bootout', f'gui/{uid}/{label}'])

def choose_target_app(requested):
    if requested.startswith('/Applications') and not os.access('/Applications', os.W_OK):
        return os.path.expanduser('~/Applications/Aglit AI.app')
    return requested

def copy_app(source, target, deploy_root, deploy_id):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    backup_root = os.path.join(deploy_root, 'backups')
    os.makedirs(backup_root, exist_ok=True)
    if os.path.exists(target):
        backup = os.path.join(backup_root, f'host-Aglit-AI-{deploy_id}.app')
        if os.path.exists(backup):
            shutil.rmtree(backup)
        shutil.move(target, backup)
    incoming = f'{target}.incoming-{deploy_id}'
    if os.path.exists(incoming):
        shutil.rmtree(incoming)
    shutil.copytree(source, incoming, symlinks=True)
    os.rename(incoming, target)

def write_launch_agent(app_path, target):
    label = 'ai.aglit.desktop.managed'
    launch_agents = os.path.expanduser('~/Library/LaunchAgents')
    log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
    os.makedirs(launch_agents, exist_ok=True)
    os.makedirs(log_dir, exist_ok=True)
    workspace_ids = ','.join(str(value).strip() for value in target.get('managedWorkspaceIds') or [] if str(value).strip())
    executable = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
    bundled_workspaces = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')
    env = {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': target.get('deviceId') or '',
        'AGLIT_MANAGED_DEVICE_ID': target.get('deviceId') or '',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': target.get('deviceName') or 'Agle',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': '1' if target.get('requireAnywhereAccessTwoFactor') else '0',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': '1' if target.get('emailTaskTriggersEnabled') else '0',
        'AGLIT_MANAGED_WORKSPACE_IDS': workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspaces,
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_SDK_XPC_ONLY': '0',
        'PYTHONDONTWRITEBYTECODE': '1',
        'AGLIT_CLOUDFLARE_TURN_KEY_ID': os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', ''),
        'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN': os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', ''),
        'AGLIT_CLOUDFLARE_TURN_TTL_SECONDS': os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''),
        'AGLIT_WEBRTC_MEDIA_FANOUT': os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''),
        'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL': os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''),
        'AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL': os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''),
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_MANAGED_APP_RENICE': '0',
        'AGLIT_MANAGED_APP_NICE': '0',
        'AGLIT_MANAGED_GENERATIONS_KEEP': os.environ.get('AGLIT_MANAGED_GENERATIONS_KEEP', '1'),
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
            'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
            os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
        ),
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', ''),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', ''),
        'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
    }
    payload = {
        'Label': label,
        'ProgramArguments': [
            executable,
            '--aglit-runtime-supervisor',
        ],
        'WorkingDirectory': os.path.expanduser('~'),
        'RunAtLoad': True,
        'KeepAlive': True,
        'AbandonProcessGroup': True,
        'Nice': 0,
        'EnvironmentVariables': env,
        'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
        'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
    }
    plist_path = os.path.join(launch_agents, f'{label}.plist')
    with open(plist_path, 'wb') as handle:
        plistlib.dump(payload, handle)
    return label, plist_path

def seed_identity(target):
    identity = target.get('deviceIdentity') if isinstance(target.get('deviceIdentity'), dict) else {}
    private_key = identity.get('privateKeyBase64') if isinstance(identity.get('privateKeyBase64'), str) else ''
    if not private_key:
        return
    state_dir = os.path.expanduser('~/Library/Application Support/Aglit AI')
    os.makedirs(state_dir, exist_ok=True)
    key_path = os.path.join(state_dir, 'app-rsa-key.pem')
    with open(key_path, 'wb') as handle:
        handle.write(base64.b64decode(private_key))
    os.chmod(key_path, 0o600)


def find_tart_binary():
    for candidate in (
        shutil.which('tart'),
        os.path.expanduser('~/.local/bin/tart'),
        os.path.expanduser('~/.local/opt/tart.app/Contents/MacOS/tart'),
        '/opt/homebrew/bin/tart',
        '/usr/local/bin/tart',
    ):
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError('Tart is not installed on the managed host or is not on PATH.')

def is_source_vm_running(tart, vm_name):
    result = run([tart, 'get', vm_name, '--format', 'json'])
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode('utf-8', 'replace') or result.stdout.decode('utf-8', 'replace'))
    try:
        return json.loads(result.stdout.decode('utf-8')).get('Running') is True
    except Exception as exc:
        raise RuntimeError(f'could not parse Tart state for {vm_name}: {exc}') from exc

def stop_source_vm_runtime(target):
    vm_name = str(target.get('vmName') or '').strip()
    if not vm_name:
        return
    tart = find_tart_binary()
    if not is_source_vm_running(tart, vm_name):
        print(f'source VM {vm_name} is not running; no duplicate managed runtime to stop')
        return
    script = '''
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared' >/dev/null 2>&1 || true
pkill -f '[A]glit AI.app/Contents/Resources/app/node_modules/cloudflared' >/dev/null 2>&1 || true
'''
    result = run([tart, 'exec', vm_name, '/bin/sh', '-lc', script])
    if result.returncode != 0:
        raise RuntimeError(
            f'failed to stop source VM managed runtime in {vm_name}: '
            f'{result.stderr.decode("utf-8", "replace") or result.stdout.decode("utf-8", "replace")}'
        )

def migrate_state_from_source_vm(target, deploy_root, deploy_id):
    vm_name = str(target.get('vmName') or '').strip()
    if not vm_name:
        return
    tart = find_tart_binary()
    if not is_source_vm_running(tart, vm_name):
        print(f'source VM {vm_name} is not running; skipping VM-to-host state migration')
        return
    source_state_check = run([
        tart,
        'exec',
        vm_name,
        '/bin/sh',
        '-lc',
        'test -d "$HOME/Library/Application Support/Aglit AI"',
    ])
    if source_state_check.returncode != 0:
        print(f'source VM {vm_name} has no Aglit state directory to migrate')
        return
    state_parent = os.path.expanduser('~/Library/Application Support')
    state_dir = os.path.join(state_parent, 'Aglit AI')
    safe_vm_name = ''.join(ch if ch.isalnum() or ch in '._-' else '-' for ch in vm_name)
    marker_path = os.path.join(state_dir, f'.host-runtime-migrated-from-{safe_vm_name}')
    if os.path.exists(marker_path):
        print(f'host state already migrated from {vm_name}')
        return
    os.makedirs(state_parent, exist_ok=True)
    backup_root = os.path.join(deploy_root, 'backups')
    os.makedirs(backup_root, exist_ok=True)
    if os.path.isdir(state_dir) and os.listdir(state_dir):
        backup_dir = os.path.join(backup_root, f'host-state-before-{deploy_id}')
        if not os.path.exists(backup_dir):
            shutil.copytree(state_dir, backup_dir, symlinks=True)
    excludes = [
        'Aglit AI/logs',
        'Aglit AI/logs/*',
        'Aglit AI/Cache',
        'Aglit AI/Cache/*',
        'Aglit AI/Caches',
        'Aglit AI/Caches/*',
        'Aglit AI/Code Cache',
        'Aglit AI/Code Cache/*',
        'Aglit AI/DawnCache',
        'Aglit AI/DawnCache/*',
        'Aglit AI/GPUCache',
        'Aglit AI/GPUCache/*',
        'Aglit AI/Crashpad',
        'Aglit AI/Crashpad/*',
        'Aglit AI/Service Worker/CacheStorage',
        'Aglit AI/Service Worker/CacheStorage/*',
        'Aglit AI/ipc',
        'Aglit AI/ipc/*',
        'Aglit AI/tmp',
        'Aglit AI/tmp/*',
        'Aglit AI/temp',
        'Aglit AI/temp/*',
        'Aglit AI/Singleton*',
        'Aglit AI/*.sock',
        'Aglit AI/**/*.sock',
        'Aglit AI/*.socket',
        'Aglit AI/**/*.socket',
    ]
    exclude_args = ' '.join(f'--exclude {json.dumps(pattern)}' for pattern in excludes)
    source_script = f'''set -e
src="$HOME/Library/Application Support"
if [ ! -d "$src/Aglit AI" ]; then
  exit 0
fi
tar {exclude_args} -C "$src" -cf - "Aglit AI"
'''
    source = subprocess.Popen(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', source_script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    extract = subprocess.run(['tar', '-xf', '-', '-C', state_parent], stdin=source.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if source.stdout:
        source.stdout.close()
    source_stderr = source.stderr.read().decode('utf-8', 'replace') if source.stderr else ''
    source_rc = source.wait()
    if source_rc != 0:
        raise RuntimeError(f'failed to archive source VM state from {vm_name}: {source_stderr}')
    if extract.returncode != 0:
        raise RuntimeError(f'failed to extract migrated host state: {extract.stderr.decode("utf-8", "replace")}')
    os.makedirs(state_dir, exist_ok=True)
    with open(marker_path, 'w', encoding='utf-8') as handle:
        handle.write(f'{deploy_id}\n')
    print(f'migrated durable Aglit state from source VM {vm_name} to host')

def wait_health(remote_port, timeout_s):
    deadline = time.time() + timeout_s
    urls = [
        f'http://127.0.0.1:{remote_port}/health',
        f'http://127.0.0.1:{remote_port - 1}/health',
    ]
    last_error = ''
    while time.time() < deadline:
        for url in urls:
            try:
                with urllib.request.urlopen(url, timeout=3) as response:
                    body = response.read().decode('utf-8', 'replace')
                    if response.status == 200 and '"ok"' in body:
                        return url
            except Exception as exc:
                last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f'host runtime health did not become ready: {last_error}')

deploy_root = os.environ['HOST_RUNTIME_DEPLOY_ROOT']
deploy_id = os.environ['HOST_RUNTIME_DEPLOY_ID']
payload_app = os.environ['HOST_RUNTIME_PAYLOAD_APP']
requested_target_app = os.environ['HOST_RUNTIME_TARGET_APP']
targets = json.loads(base64.b64decode(os.environ['HOST_RUNTIME_TARGETS_B64']).decode('utf-8'))
if len(targets) != 1:
    raise RuntimeError(f'expected exactly one host runtime target, got {len(targets)}')
target = targets[0]
remote_port = int(target.get('remotePort') or 49118)
smoke_wait = int(os.environ.get('HOST_RUNTIME_SMOKE_WAIT_SECONDS') or '90')
target_app = choose_target_app(requested_target_app)
if not os.path.isfile(os.path.join(payload_app, 'Contents', 'MacOS', 'Aglit AI')):
    raise RuntimeError('Host runtime requires a complete app bundle; retry with --managed-full-bundle before stopping the installed runtime.')
label = 'ai.aglit.desktop.managed'
stop_label(label)
legacy_label = 'ai.aglit.desktop.prod'
stop_label(legacy_label)
run(['launchctl', 'disable', f'gui/{os.getuid()}/{legacy_label}'])
run(['pkill', '-f', f'{target_app}/Contents/MacOS/Aglit AI'])
run(['pkill', '-f', 'Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared'])
stop_source_vm_runtime(target)
migrate_state_from_source_vm(target, deploy_root, deploy_id)
copy_app(payload_app, target_app, deploy_root, deploy_id)
seed_identity(target)
label, plist_path = write_launch_agent(target_app, target)
uid = str(os.getuid())
run(['launchctl', 'enable', f'gui/{uid}/{label}'])
run(['launchctl', 'bootstrap', f'gui/{uid}', plist_path])
run(['launchctl', 'kickstart', '-k', f'gui/{uid}/{label}'])
ready_url = wait_health(remote_port, smoke_wait)
print(json.dumps({'ok': True, 'targetApp': target_app, 'readyUrl': ready_url, 'deviceId': target.get('deviceId')}))
PY
    } | ssh "$TAILSCALE_HOST" "$host_env_cmd"
  fi
}

ensure_host_managed_tcc() {
  if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
    return 0
  fi
  local runtime_python="$TARGET_APP/Contents/Resources/python-standalone/python/bin/python3.11"
  local command
  command="printf %s $(printf '%q' "$MANAGED_MACOS_TCC_SCRIPT_B64") | base64 -D | $(printf '%q' "$runtime_python") -"
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    /bin/bash -lc "$command"
  else
    ssh "${SSH_BASE_ARGS[@]}" "$TAILSCALE_HOST" /bin/bash -lc "$(printf '%q' "$command")"
  fi
}

ensure_host_google_chrome
deploy_host_runtime_targets
ensure_host_managed_tcc

if [[ "$HOST_TARGET_COUNT" != "0" && "$GUEST_TARGET_COUNT" == "0" ]]; then
  echo "Host runtime deployment complete; skipping managed guest VM fanout for host-target device."
  exit 0
fi
if [[ "$HOST_TARGET_COUNT" != "0" ]]; then
  echo "Host runtime deployment complete; continuing managed guest VM fanout for guest target(s)."
fi

echo "Deploying from host into managed guest VMs..."
if [[ "$HOST_LOCAL_MODE" != "1" ]]; then
  echo "Ensuring managed host has a user-space python3 (not the Xcode CLT stub)..."
  ssh "${SSH_BASE_ARGS[@]}" "$TAILSCALE_HOST" 'bash -s' \
    < "$ROOT_DIR/scripts/deploy/ensure-managed-mac-host-python.sh"
fi
host_fanout_python="$host_payload_app/Contents/Resources/python-standalone/python/bin/python3.11"
if [[ "$HOST_LOCAL_MODE" != "1" ]]; then
  host_fanout_python="$(
    run_host_shell '
python_usable() {
  bin="$1"
  [ -x "$bin" ] || return 1
  case "$bin" in
    /usr/bin/python3|/usr/bin/python)
      xcode-select -p >/dev/null 2>&1 || return 1
      ;;
  esac
  out="$("$bin" -c "import ssl,sys; print(sys.version_info[0])" 2>/dev/null)" || return 1
  [ "$out" = "3" ]
}
for candidate in \
  "$HOME/.local/bin/python3" \
  "$HOME/.local/opt/python-3.12/bin/python3" \
  /opt/homebrew/bin/python3 \
  /usr/local/bin/python3; do
  if python_usable "$candidate"; then
    printf "%s" "$candidate"
    exit 0
  fi
done
echo "No usable managed-host python3 found after bootstrap. Expected ~/.local/bin/python3." >&2
exit 1
'
  )"
elif [[ ! -x "$host_fanout_python" ]]; then
  host_fanout_python="$(command -v python3)"
fi
remote_env_cmd="$(
  printf 'env PATH=%q PYTHONDONTWRITEBYTECODE=%q HOST_FANOUT_DEPLOY_ROOT=%q HOST_FANOUT_DEPLOY_ID=%q HOST_FANOUT_HOST_IDENTIFIER=%q HOST_FANOUT_HTTP_GATEWAY=%q HOST_FANOUT_PAYLOAD_ROOT=%q HOST_FANOUT_PAYLOAD_NAME=%q HOST_FANOUT_TARGET_APP=%q HOST_FANOUT_SMOKE_WAIT_SECONDS=%q HOST_FANOUT_SIGN_STAGED_APP=%q HOST_FANOUT_SIGN_IDENTITY=%q HOST_FANOUT_DELTA_JS_ONLY=%q HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY=%q HOST_FANOUT_ALLOW_UNPACKED_RUNTIME_DELTA=%q HOST_FANOUT_ALLOW_ACTIVE_WEBRTC_PROMOTION=%q HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE=%q HOST_FANOUT_CAPTURE_DISPLAY=%q HOST_FANOUT_TART_RUN_EXTRA_ARGS=%q HOST_FANOUT_GUEST_LOCK_TTL_SECONDS=%q HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS=%q HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS=%q HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64=%q HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64=%q AGLIT_CLOUDFLARE_TURN_TTL_SECONDS=%q AGLIT_WEBRTC_MEDIA_FANOUT=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL=%q AGLIT_MANAGED_GENERATION_NICE=%q AGLIT_MANAGED_GENERATIONS_KEEP=%q %q -c %q' \
    '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' \
    '1' \
    "$DEPLOY_ROOT" \
    "$deploy_id" \
    "$HOST_IDENTIFIER" \
    "${AGLIT_MANAGED_MAC_HTTP_GATEWAY:-}" \
    "$host_payload_root" \
    "$host_payload_name" \
    "$TARGET_APP" \
    "$SMOKE_WAIT_SECONDS" \
    "$SIGN_STAGED_APP" \
    "$SIGN_IDENTITY" \
    "$DELTA_JS_ONLY" \
    "$DELTA_UNPACKED_RUNTIME_ONLY" \
    "${AGLIT_MANAGED_MAC_ALLOW_UNPACKED_RUNTIME_DELTA:-0}" \
    "$ALLOW_ACTIVE_WEBRTC_PROMOTION" \
    "$SKIP_DESKTOP_CAPTURE_READY_GATE" \
    "$CAPTURE_DISPLAY" \
    "${AGLIT_TART_RUN_EXTRA_ARGS:-}" \
    "$GUEST_LOCK_TTL_SECONDS" \
    "$PROMOTE_TIMEOUT_SECONDS" \
    "$GUEST_METADATA_TIMEOUT_SECONDS" \
    "$MANAGED_MACOS_TCC_SCRIPT_B64" \
    "$MANAGED_MACOS_RETENTION_SCRIPT_B64" \
    "${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}" \
    "${AGLIT_WEBRTC_MEDIA_FANOUT:-}" \
    "${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL:-}" \
    "${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL:-}" \
    "${AGLIT_MANAGED_GENERATION_NICE:-0}" \
    "${AGLIT_MANAGED_GENERATIONS_KEEP:-1}" \
    "$host_fanout_python" \
    "$PYTHON_STDIN_ENV_BOOTSTRAP"
)"
if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
  env \
    -u AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY \
    -u AGLIT_CLOUDFLARE_TURN_KEY_ID \
    -u AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN \
    PYTHONDONTWRITEBYTECODE=1 \
    HOST_FANOUT_DEPLOY_ROOT="$DEPLOY_ROOT" \
    HOST_FANOUT_DEPLOY_ID="$deploy_id" \
    HOST_FANOUT_HOST_IDENTIFIER="$HOST_IDENTIFIER" \
    HOST_FANOUT_HTTP_GATEWAY="${AGLIT_MANAGED_MAC_HTTP_GATEWAY:-}" \
    HOST_FANOUT_PAYLOAD_ROOT="$host_payload_root" \
    HOST_FANOUT_PAYLOAD_NAME="$host_payload_name" \
    HOST_FANOUT_TARGET_APP="$TARGET_APP" \
    HOST_FANOUT_SMOKE_WAIT_SECONDS="$SMOKE_WAIT_SECONDS" \
    HOST_FANOUT_SIGN_STAGED_APP="$SIGN_STAGED_APP" \
    HOST_FANOUT_SIGN_IDENTITY="$SIGN_IDENTITY" \
    HOST_FANOUT_DELTA_JS_ONLY="$DELTA_JS_ONLY" \
    HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY="$DELTA_UNPACKED_RUNTIME_ONLY" \
    HOST_FANOUT_ALLOW_UNPACKED_RUNTIME_DELTA="${AGLIT_MANAGED_MAC_ALLOW_UNPACKED_RUNTIME_DELTA:-0}" \
    HOST_FANOUT_ALLOW_ACTIVE_WEBRTC_PROMOTION="$ALLOW_ACTIVE_WEBRTC_PROMOTION" \
    HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE="$SKIP_DESKTOP_CAPTURE_READY_GATE" \
    HOST_FANOUT_CAPTURE_DISPLAY="$CAPTURE_DISPLAY" \
    HOST_FANOUT_TART_RUN_EXTRA_ARGS="${AGLIT_TART_RUN_EXTRA_ARGS:-}" \
    HOST_FANOUT_GUEST_LOCK_TTL_SECONDS="$GUEST_LOCK_TTL_SECONDS" \
    HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS="$PROMOTE_TIMEOUT_SECONDS" \
    HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS="$GUEST_METADATA_TIMEOUT_SECONDS" \
    HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64="$MANAGED_MACOS_TCC_SCRIPT_B64" \
    HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64="$MANAGED_MACOS_RETENTION_SCRIPT_B64" \
    AGLIT_CLOUDFLARE_TURN_TTL_SECONDS="${AGLIT_CLOUDFLARE_TURN_TTL_SECONDS:-}" \
    AGLIT_WEBRTC_MEDIA_FANOUT="${AGLIT_WEBRTC_MEDIA_FANOUT:-}" \
    AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL="${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL:-}" \
    AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL="${AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL:-}" \
    AGLIT_MANAGED_GENERATION_NICE="${AGLIT_MANAGED_GENERATION_NICE:-0}" \
    AGLIT_MANAGED_GENERATIONS_KEEP="${AGLIT_MANAGED_GENERATIONS_KEEP:-1}" \
    python3 -c "$PYTHON_FD_ENV_BOOTSTRAP" 3< <(HOST_FANOUT_GUEST_TARGETS_B64="$GUEST_TARGETS_B64" emit_managed_secret_env_preamble) <<'PY'
import base64
import contextlib
import fcntl
import json
import os
import plistlib
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

def managed_secret_preamble_bytes(extra_values=None):
    keys = (
        'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY',
        'AGLIT_CLOUDFLARE_TURN_KEY_ID',
        'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN',
    )
    payload = {key: os.environ.get(key, '') for key in keys}
    payload.update(extra_values or {})
    encoded = base64.b64encode(
        json.dumps(payload, separators=(',', ':')).encode('utf-8')
    )
    return encoded + b'\n'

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
allow_active_webrtc_promotion = os.environ.get('HOST_FANOUT_ALLOW_ACTIVE_WEBRTC_PROMOTION') == '1'
skip_desktop_capture_ready_gate = (
    os.environ.get('HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE') == '1'
)
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1440x900px').strip() or '1440x900px'
managed_macos_tcc_script_b64 = os.environ.get('HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64', '')
managed_macos_retention_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64']
managed_macos_tcc_script_bytes = base64.b64decode(managed_macos_tcc_script_b64) if managed_macos_tcc_script_b64 else b''
tart_run_extra_args_raw = os.environ.get('HOST_FANOUT_TART_RUN_EXTRA_ARGS', '').strip()
guest_full_bundle_min_free_kib = 12 * 1024 * 1024
# Runtime-only candidates clone the serving bundle with APFS copy-on-write and
# replace a small runtime payload. Keep a separate safety reserve so the full
# physical bundle size does not block an otherwise isolated delta promotion.
guest_runtime_delta_min_free_kib = 4 * 1024 * 1024
http_payload_dir = os.path.join(deploy_root, deploy_id, 'http-payload')
http_archive_name = 'Aglit-AI.app.tar'
http_archive_path = os.path.join(http_payload_dir, http_archive_name)
http_unpack_archive_name = 'dist-electron-unpacked.tar'
http_unpack_archive_path = os.path.join(http_payload_dir, http_unpack_archive_name)
http_signature_archive_name = 'code-signature.tar'
http_signature_archive_path = os.path.join(http_payload_dir, http_signature_archive_name)
http_frameworks_archive_name = 'frameworks-libvips.tar'
http_frameworks_archive_path = os.path.join(http_payload_dir, http_frameworks_archive_name)
configured_http_gateway = os.environ.get('HOST_FANOUT_HTTP_GATEWAY', '').strip()

def discover_host_vmnet_gateways():
    """Return IPv4 addresses on Tart/vmnet host bridges.

    Default Tart uses bridge100 at 192.168.64.1. Some managed hosts, including
    Miki, use a different vmnet subnet (observed: bridge100 192.168.2.1).
    """
    gateways = []
    try:
        result = subprocess.run(
            ['/sbin/ifconfig', '-a'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=10,
        )
        text = result.stdout.decode('utf-8', errors='replace')
    except Exception:
        return []
    current = ''
    interesting = False
    for line in text.splitlines():
        if line and not line.startswith('\t') and not line.startswith(' '):
            current = line.split(':', 1)[0]
            interesting = current.startswith('bridge') or current.startswith('vmenet')
            continue
        if not interesting or 'inet ' not in line:
            continue
        parts = line.split()
        try:
            ip = parts[parts.index('inet') + 1]
        except (ValueError, IndexError):
            continue
        if ip.count('.') == 3 and not ip.startswith('127.'):
            gateways.append(ip)
    return gateways

def discover_guest_default_gateway(vm_name):
    result = tart_shell(
        vm_name,
        "PATH=/usr/sbin:/sbin:/usr/bin:/bin route -n get default 2>/dev/null | "
        "awk '/gateway:/{print $2; exit}'",
        timeout=15,
        check=False,
    )
    ip = (result.stdout or b'').decode('utf-8', errors='replace').strip()
    if ip.count('.') == 3 and not ip.startswith('127.'):
        return ip
    return ''

def resolve_http_gateway_candidates(vm_name=None):
    candidates = []
    if vm_name:
        guest_gw = discover_guest_default_gateway(vm_name)
        if guest_gw:
            candidates.append(guest_gw)
    candidates.extend(discover_host_vmnet_gateways())
    if configured_http_gateway:
        candidates.append(configured_http_gateway)
    candidates.extend(['192.168.64.1', '192.168.64.2'])
    return list(dict.fromkeys(filter(None, candidates)))

http_gateway_candidates = resolve_http_gateway_candidates()
GUEST_SIGN_TIMEOUT_SECONDS = 600
GUEST_DEPLOY_LOCK_TTL_SECONDS = int(os.environ.get('HOST_FANOUT_GUEST_LOCK_TTL_SECONDS', '1800') or '1800')
PROMOTE_TIMEOUT_SECONDS = int(os.environ.get('HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS', '150') or '150')
GUEST_METADATA_TIMEOUT_SECONDS = int(os.environ.get('HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS', '60') or '60')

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
canonical_app_path = sys.argv[4] if len(sys.argv) > 4 else app_path
health_port = remote_port - 1
effective_remote_port = remote_port
start = time.time()
proc_patterns = []
for candidate_app_path in (app_path, canonical_app_path):
    candidate = f"{candidate_app_path}/Contents/MacOS/Aglit AI"
    if candidate not in proc_patterns:
        proc_patterns.append(candidate)

def has_process():
    for proc_pattern in proc_patterns:
        result = subprocess.run(
            ["pgrep", "-f", proc_pattern],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if result.returncode == 0:
            return True
    return False

def read_json(url, timeout=3):
    req = urllib.request.Request(url)
    from urllib.parse import urlsplit
    control_url = urlsplit(req.full_url)
    if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
        import os
        config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
        with open(config_path, "r", encoding="utf-8") as sdk_config:
            control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
        if not control_token:
            raise RuntimeError("SDK credential unavailable; refusing control request")
        req.add_header("x-aglit-sdk-authorization", control_token)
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
            from urllib.parse import urlsplit
            control_url = urlsplit(req.full_url)
            if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
                import os
                config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
                with open(config_path, "r", encoding="utf-8") as sdk_config:
                    control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
                if not control_token:
                    raise RuntimeError("SDK credential unavailable; refusing control request")
                req.add_header("x-aglit-sdk-authorization", control_token)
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
import ctypes
import sys

app_support_name = sys.argv[1]
device_id = sys.argv[2]
device_name = sys.argv[3]
require_two_factor = (sys.argv[4] if len(sys.argv) > 4 else '0').strip().lower() in {'1', 'true', 'yes'}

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
# This runtime is already inside the managed guest; the flag enables outbound
# host-to-VM proxying, not VM identity. Never proxy into a stale nested VM port.
settings['runInVirtualMachine'] = False
settings.pop('vmExecutionConfig', None)
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['requireAnywhereAccessTwoFactor'] = require_two_factor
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
import ctypes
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
private_key_b64 = os.environ.get('AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64', '')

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
accounts_b64 = os.environ.get('AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64', '')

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

def normalize_managed_app_path(value):
    normalized = os.path.normpath(value)
    staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
    canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
    if staged_marker in normalized and normalized.endswith('Aglit AI.app'):
        return canonical_app
    return value

app_path = normalize_managed_app_path(sys.argv[1])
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
    ],
    'WorkingDirectory': os.path.expanduser('~'),
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    # Normal priority is inherited by tools, shells, and dev servers; never boost the whole tree.
    'Nice': int(os.environ.get('AGLIT_MANAGED_APP_NICE', '0') or '0'),
    'EnvironmentVariables': {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': '1',
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
        'AGLIT_AUTO_INSTALL_UPDATES': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0'),
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_MANAGED_APP_RENICE': os.environ.get('AGLIT_MANAGED_APP_RENICE', '1'),
        'AGLIT_MANAGED_APP_NICE': os.environ.get('AGLIT_MANAGED_APP_NICE', '0'),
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

TART_LOCKED_SUBCOMMANDS = {'exec', 'get', 'run', 'set', 'stop'}

def tart_lock_path(vm_name):
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name)
    return os.path.join('/tmp', f'aglit-tart-{safe_name}.lock')

def tart_subcommand_target(cmd):
    if len(cmd) < 3 or cmd[0] != tart or cmd[1] not in TART_LOCKED_SUBCOMMANDS:
        return None
    index = 2
    while index < len(cmd) and str(cmd[index]).startswith('-'):
        index += 1
    if index >= len(cmd):
        return None
    return cmd[index]

@contextlib.contextmanager
def maybe_tart_cli_lock(cmd):
    vm_name = tart_subcommand_target(cmd)
    if vm_name:
        os.makedirs('/tmp', exist_ok=True)
        with open(tart_lock_path(vm_name), 'w', encoding='utf-8') as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        return
    yield

def run(cmd, *, input_bytes=None, timeout=None, check=True):
    with maybe_tart_cli_lock(cmd):
        result = subprocess.run(
            cmd,
            input=input_bytes,
            stdin=subprocess.DEVNULL if input_bytes is None else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    if check and result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in cmd)
        command_preview = (
            command
            if len(command) <= 1_000
            else f'{command[:500]}... <{len(command)} command characters>'
        )
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[-2_000:]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command_preview}\nstdout={stdout_text}\nstderr={stderr_text}"
        )
    return result

def q(value):
    return shlex.quote(value)

def tart_get(vm_name):
    try:
        result = run([tart, 'get', vm_name, '--format', 'json'])
    except RuntimeError as exc:
        if 'does not exist' in str(exc):
            raise RuntimeError(
                f'Tart VM {vm_name!r} does not exist on this managed host. '
                'Restore the Aglit-captured image first: '
                'pnpm run bootstrap:managed-mac -- --target-host <host>'
            ) from exc
        raise
    return json.loads(result.stdout.decode('utf-8'))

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
    # Full bundles use the coherent plain-file app tree. Runtime-only payloads intentionally put
    # their changed JS in app.asar.unpacked, which must win over any preserved plain-file cache.
    plain_runtime = os.path.join(resources_root, 'app')
    unpacked_runtime = os.path.join(resources_root, 'app.asar.unpacked')
    candidates = (
        (unpacked_runtime, plain_runtime)
        if delta_unpacked_runtime_only
        else (plain_runtime, unpacked_runtime)
    )
    for candidate in candidates:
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
    aglit_sdk_package = os.path.join(host_runtime_root, 'node_modules', '@aglit-ai', 'sdk')
    if os.path.isdir(aglit_sdk_package):
        runtime_entries.append(os.path.join('node_modules', '@aglit-ai', 'sdk'))
    node_pty_package = os.path.join(host_runtime_root, 'node_modules', 'node-pty')
    if os.path.isdir(node_pty_package):
        runtime_entries.append(os.path.join('node_modules', 'node-pty'))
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
            '--no-mac-metadata',
            '-cf',
            http_unpack_archive_path,
            '-C',
            host_runtime_root,
            *runtime_entries,
        ],
        timeout=60 * 60,
    )
    signature_dir = os.path.join(
        host_payload_root, host_payload_name, 'Contents', '_CodeSignature'
    )
    if os.path.exists(http_signature_archive_path):
        os.remove(http_signature_archive_path)
    if delta_unpacked_runtime_only and os.path.isdir(signature_dir):
        run(
            [
                'tar',
                '--no-mac-metadata',
                '-cf',
                http_signature_archive_path,
                '-C',
                signature_dir,
                '.',
            ],
            timeout=120,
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
    if delta_js_only or delta_unpacked_runtime_only:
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
            print(
                f'guest HTTP payload server listening on 0.0.0.0:{port}; '
                f'host vmnet gateways={discover_host_vmnet_gateways()}',
                flush=True,
            )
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
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            run(
                [tart, 'exec', vm_name, '/bin/sh', '-lc', 'true'],
                timeout=GUEST_METADATA_TIMEOUT_SECONDS,
            )
            return
        except Exception as exec_exc:
            try:
                tart_shell(vm_name, 'true', timeout=GUEST_METADATA_TIMEOUT_SECONDS)
                print(
                    f'Tart exec is unreachable for {vm_name}; guest SSH via tart ip succeeded, continuing deploy',
                    file=sys.stderr,
                )
                return
            except Exception as shell_exc:
                raise RuntimeError(
                    f'Tart VM "{vm_name}" is running but the guest agent is unreachable; '
                    f'refusing to restart or repair a running VM during deploy. '
                    f'Recover the guest agent out-of-band, then rerun deploy: {exec_exc}'
                ) from shell_exc
    raise RuntimeError(f'Tart VM "{vm_name}" is not running; refusing to start VM during deploy.')

def ensure_vm_display(vm_name):
    if not capture_display:
        return
    try:
        info = tart_get(vm_name)
    except Exception as exc:
        print(f'warning: unable to read Tart display for {vm_name}: {exc}', file=sys.stderr)
        info = {}
    current_display = str(info.get('Display') or '').strip()
    if current_display.lower() != capture_display.lower():
        print(
            f'normalizing Tart display for {vm_name}: '
            f'{current_display or "<unknown>"} -> {capture_display}'
        )
        run([tart, 'set', vm_name, '--display', capture_display], timeout=60)
    run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)

def ensure_vm_launcher_display(vm_name):
    launcher_dir = os.path.expanduser('~/Library/Application Support/Aglit AI')
    log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
    launch_agent_dir = os.path.expanduser('~/Library/LaunchAgents')
    launcher_path = os.path.join(launcher_dir, f'run-{vm_name}-vm.sh')
    plist_path = os.path.join(launch_agent_dir, f'ai.aglit.{vm_name}-vm.plist')
    os.makedirs(launcher_dir, exist_ok=True)
    os.makedirs(log_dir, exist_ok=True)
    os.makedirs(launch_agent_dir, exist_ok=True)
    script = f'''#!/usr/bin/env bash
set -euo pipefail

# launchd uses a minimal PATH; Tart locates the Softnet helper by name.
# ~/.local/bin holds the user-space CPython bootstrap installs so hosts without
# Xcode CLT do not invoke the /usr/bin/python3 stub.
export PATH="${{HOME}}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

vm_name="${{AGLIT_TART_VM_NAME:-{vm_name}}}"
vm_display="${{AGLIT_TART_VM_DISPLAY:-{capture_display}}}"
tart_run_extra_args_raw="${{AGLIT_TART_RUN_EXTRA_ARGS:-}}"
log_dir="${{HOME}}/Library/Logs/Aglit AI"
mkdir -p "$log_dir"

resolve_tart_bin() {{
  local candidate
  for candidate in "${{AGLIT_TART_BIN:-}}" "{tart}" /opt/homebrew/bin/tart /usr/local/bin/tart "${{HOME}}/.local/bin/tart" "${{HOME}}/.local/opt/tart.app/Contents/MacOS/tart"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}}

tart_bin="$(resolve_tart_bin)" || {{
  printf 'Tart is not installed or executable; managed VM %s cannot start.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  exit 1
}}

softnet_ready() {{
  local softnet_bin owner
  for softnet_bin in /usr/local/bin/softnet /opt/homebrew/bin/softnet "${{HOME}}/.local/bin/softnet" "$(command -v softnet 2>/dev/null || true)"; do
    [[ -n "$softnet_bin" && -x "$softnet_bin" ]] || continue
    owner="$(/usr/bin/stat -f '%Su' "$softnet_bin" 2>/dev/null || true)"
    if [[ "$owner" == "root" ]] || /usr/bin/sudo -n true >/dev/null 2>&1; then
      export PATH="$(dirname "$softnet_bin"):${{PATH}}"
      return 0
    fi
  done
  return 1
}}

target_cpu() {{
  local host_cores
  host_cores="$(/usr/sbin/sysctl -n hw.logicalcpu 2>/dev/null || printf '2')"
  if [[ ! "$host_cores" =~ ^[0-9]+$ ]]; then
    host_cores=2
  fi
  local target=$((host_cores - 2))
  if (( target < 1 )); then
    target=1
  fi
  printf '%s\\n' "$target"
}}

vm_state() {{
  "$tart_bin" get "$vm_name" --format json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("State") or "")' 2>/dev/null || true
}}

while true; do
  if [[ "$(vm_state)" == "running" ]]; then
    sleep 15
    continue
  fi

  "$tart_bin" set "$vm_name" --cpu "$(target_cpu)" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  if [[ -n "$vm_display" ]]; then
    "$tart_bin" set "$vm_name" --display "$vm_display" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  "$tart_bin" set "$vm_name" --no-display-refit >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  if [[ "$(uname -s)" == "Darwin" ]]; then
    open -ga Tart >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  # Keep managed guests isolated from private LANs while using the host's
  # reliable uplink. Fall back to Tart NAT instead of boot-looping when a
  # host does not have an executable Softnet helper yet.
  tart_run_args=()
  if softnet_ready; then
    tart_run_args+=(--net-softnet)
  else
    printf 'Softnet is unavailable; starting %s with Tart NAT. Install Softnet, then restart the VM to enable isolation.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  fi
  if [[ -n "$tart_run_extra_args_raw" ]]; then
    # Split operator-provided Tart run flags such as "--capture-system-keys".
    # Keep this configurable because Tart's supported device flags vary by version.
    read -r -a tart_run_extra_args <<< "$tart_run_extra_args_raw"
    tart_run_args+=("${{tart_run_extra_args[@]}}")
  fi
  if (( ${{#tart_run_args[@]}} > 0 )); then
  if (( ${{#tart_run_args[@]}} > 0 )); then
    "$tart_bin" run "${{tart_run_args[@]}}" "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  else
    "$tart_bin" run "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  else
    "$tart_bin" run "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  sleep 2
done
'''
    current_script = None
    if os.path.exists(launcher_path):
        try:
            with open(launcher_path, 'r', encoding='utf-8') as handle:
                current_script = handle.read()
        except OSError:
            current_script = None
    if current_script != script:
        with open(launcher_path, 'w', encoding='utf-8') as handle:
            handle.write(script)
        os.chmod(launcher_path, 0o755)
    payload = {
        'Label': f'ai.aglit.{vm_name}-vm',
        'ProgramArguments': [launcher_path],
        'RunAtLoad': True,
        'KeepAlive': True,
        'StandardOutPath': os.path.join(log_dir, f'{vm_name}-vm-launcher.out.log'),
        'StandardErrorPath': os.path.join(log_dir, f'{vm_name}-vm-launcher.err.log'),
    }
    existing_payload = None
    if os.path.exists(plist_path):
        try:
            with open(plist_path, 'rb') as handle:
                existing_payload = plistlib.load(handle)
        except Exception:
            existing_payload = None
    if existing_payload != payload:
        with open(plist_path, 'wb') as handle:
            plistlib.dump(payload, handle)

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
capture_bmp_path="/tmp/aglit-managed-display-preflight.bmp"
rm -f "$capture_path" "$capture_error_path" "$capture_bmp_path"
if /usr/sbin/screencapture -x "$capture_path" >"$capture_error_path" 2>&1 && [ -s "$capture_path" ]; then
  if /usr/bin/sips -s format bmp "$capture_path" --out "$capture_bmp_path" >/dev/null 2>&1; then
    set +e
    python3 - "$capture_bmp_path" <<'CAPTURE_PY'
import struct
import sys

path = sys.argv[1]
data = open(path, "rb").read()
if len(data) < 54 or data[:2] != b"BM":
    raise SystemExit(2)
pixel_offset = struct.unpack_from("<I", data, 10)[0]
dib_size = struct.unpack_from("<I", data, 14)[0]
if dib_size < 40:
    raise SystemExit(2)
width = struct.unpack_from("<i", data, 18)[0]
height = struct.unpack_from("<i", data, 22)[0]
bpp = struct.unpack_from("<H", data, 28)[0]
if width <= 0 or height == 0 or bpp not in (24, 32):
    raise SystemExit(2)
abs_height = abs(height)
bytes_per_pixel = bpp // 8
row_stride = ((width * bytes_per_pixel + 3) // 4) * 4
total_pixels = width * abs_height
sample_every = max(1, total_pixels // 4000)
samples = 0
non_black = 0
for y in range(abs_height):
    row = pixel_offset + y * row_stride
    for x in range(width):
        index = y * width + x
        if index % sample_every:
            continue
        pos = row + x * bytes_per_pixel
        if pos + 2 >= len(data):
            continue
        b, g, r = data[pos], data[pos + 1], data[pos + 2]
        samples += 1
        if r + g + b > 30:
            non_black += 1
if samples and non_black / samples >= 0.005:
    raise SystemExit(0)
print(f"capture appears black: non_black={non_black} samples={samples}", file=sys.stderr)
raise SystemExit(65)
CAPTURE_PY
    capture_status=$?
    set -e
    if [ "$capture_status" -eq 0 ]; then
      exit 0
    fi
    exit "$capture_status"
  fi
  printf 'Managed Mac guest display preflight failed: screenshot captured but BMP conversion failed.\n' >&2
  exit 65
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

def ensure_guest_display_capture_ready(vm_name):
    guest = next((item for item in guest_targets if item.get('vmName') == vm_name), {})
    status = supervisor_status(
        vm_name,
        int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118')),
    )
    supervisor = (status or {}).get('supervisor') or {}
    active_id = supervisor.get('activeGenerationId')
    active = (supervisor.get('generations') or {}).get(active_id) or {}
    health = active.get('lastHealth') or {}
    publisher = supervisor.get('persistentPublisher') or {}
    if (
        active.get('desktopCaptureReady') is True
        and publisher.get('alive') is True
        and publisher.get('ready') is True
        and health.get('mainOk') is True
        and health.get('remoteOk') is True
        and health.get('publicAliasOk') is True
        and int(health.get('publicAliasStatus') or 0) == 200
    ):
        print(
            f'active persistent publisher and all serving health gates are ready for {vm_name}; '
            'skipping command-line capture preflight to preserve the live display surface',
            file=sys.stderr,
        )
        return
    try:
        assert_guest_display_capture_ready(vm_name)
    except Exception as exc:
        guest = next((item for item in guest_targets if item.get('vmName') == vm_name), {})
        status = supervisor_status(
            vm_name,
            int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118')),
        )
        supervisor = (status or {}).get('supervisor') or {}
        active_id = supervisor.get('activeGenerationId')
        active = (supervisor.get('generations') or {}).get(active_id) or {}
        health = active.get('lastHealth') or {}
        publisher = supervisor.get('persistentPublisher') or {}
        if (
            active.get('desktopCaptureReady') is True
            and publisher.get('alive') is True
            and publisher.get('ready') is True
            and health.get('mainOk') is True
            and health.get('remoteOk') is True
            and health.get('publicAliasOk') is True
            and int(health.get('publicAliasStatus') or 0) == 200
        ):
            print(
                f'command-line capture preflight failed for {vm_name}, but the active '
                'persistent publisher and all serving health gates are ready; continuing '
                f'without restarting the Tart display surface: {exc}',
                file=sys.stderr,
            )
            return
        raise RuntimeError(
            f'capture preflight failed for {vm_name}; refusing to restart Tart display surface '
            f'during deploy. Fix the VM display out-of-band, then rerun deploy: {exc}'
        ) from exc

guest_shell_ssh_unavailable = set()

def tart_shell(vm_name, shell_command, *, timeout=None, input_bytes=None, check=True):
    ssh_target = guest_supervisor_ssh_targets.get(vm_name) if 'guest_supervisor_ssh_targets' in globals() and vm_name not in guest_shell_ssh_unavailable else None
    if ssh_target and '@' not in str(ssh_target):
        ssh_target = f'admin@{ssh_target}'
    if not ssh_target and vm_name not in guest_shell_ssh_unavailable:
        # tart exec uses a vsock gRPC socket that can die while the guest stays up.
        # tart ip still works in that state; SSH to the vmnet address is the durable shell.
        try:
            ip_result = run([tart, 'ip', vm_name], timeout=8, check=False)
            raw = ip_result.stdout.decode('utf-8', 'replace').strip() if ip_result.stdout else ''
            ip = raw.splitlines()[-1].strip() if raw else ''
            if ip.count('.') == 3 and all(part.isdigit() and 0 <= int(part) <= 255 for part in ip.split('.')):
                ssh_target = f'admin@{ip}'
        except Exception:
            ssh_target = None
    if ssh_target:
        try:
            encoded_command = base64.b64encode(shell_command.encode('utf-8')).decode('ascii')
            runner = (
                'import base64, subprocess, sys; '
                'command = base64.b64decode(sys.argv[1]).decode("utf-8"); '
                'result = subprocess.run(["/bin/sh", "-lc", command], input=sys.stdin.buffer.read(), '
                'stdout=sys.stdout.buffer, stderr=sys.stderr.buffer); '
                'raise SystemExit(result.returncode)'
            )
            remote_command = shlex.join(['python3', '-c', runner, encoded_command])
            ssh_result = run(
                [
                    'ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                    '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
                    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                    '-o', 'ServerAliveCountMax=4', ssh_target, remote_command,
                ],
                input_bytes=input_bytes,
                timeout=timeout,
                check=check,
            )
            # check=False allows a guest command to report failure, but SSH 255 means
            # the transport itself failed and must use the existing Tart recovery path.
            if ssh_result.returncode != 255:
                return ssh_result
            raise RuntimeError('guest SSH transport unavailable')
        except Exception as exc:
            guest_shell_ssh_unavailable.add(vm_name)
            print(
                f'direct guest shell failed for {vm_name} via {ssh_target}: {exc}; falling back to tart exec',
                file=sys.stderr,
            )
    tart_exec_args = [tart, 'exec']
    if input_bytes is not None:
        tart_exec_args.append('-i')
    tart_exec_args.extend([vm_name, '/bin/sh', '-lc', shell_command])
    return run(
        tart_exec_args,
        input_bytes=input_bytes,
        timeout=timeout,
        check=check,
    )

def guest_path_exists(vm_name, path):
    return tart_shell(vm_name, f'test -e {q(path)}', timeout=20, check=False).returncode == 0

def tart_python(vm_name, argv, script_bytes, *, timeout=None, managed_secrets=False, secret_env=None):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, json, os, sys; '
        'has_preamble = sys.argv[1] == "1"; '
        'encoded = sys.argv[2]; '
        'sys.argv = [sys.argv[0], *sys.argv[3:]]; '
        'os.environ.update(json.loads(base64.b64decode(sys.stdin.buffer.readline()))) if has_preamble else None; '
        'exec(compile(base64.b64decode(encoded), "<tart-python>", "exec"))'
    )
    command = shlex.join([
        'python3',
        '-c',
        runner,
        '1' if managed_secrets or secret_env else '0',
        encoded_script,
        *argv,
    ])
    return tart_shell(
        vm_name,
        command,
        input_bytes=managed_secret_preamble_bytes(secret_env) if managed_secrets or secret_env else None,
        timeout=timeout,
    )

guest_supervisor_ssh_targets = {
    str(target.get('vmName') or ''): str(target.get('dns') or '').strip()
    for target in guest_targets
    if target.get('vmName') and target.get('dns')
}
prefer_direct_supervisor_ssh = os.environ.get('HOST_FANOUT_DIRECT_SUPERVISOR_SSH', '1') != '0'
direct_supervisor_ssh_unavailable = set()

def supervisor_python(vm_name, argv, script_bytes, *, timeout=None, allow_tart_fallback=True, preflight_transport=False):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<supervisor-python>", "exec"))'
    )
    tart_command = [tart, 'exec', vm_name, 'python3', '-c', runner, encoded_script, *argv]
    def run_tart_once():
        if preflight_transport:
            ready = run([tart, 'exec', vm_name, 'python3', '-c', 'print("aglit-readonly-transport-ready")'], timeout=15)
            if ready.stdout.decode('utf-8').strip() != 'aglit-readonly-transport-ready':
                raise RuntimeError('Tart Python transport preflight did not verify')
        return run(tart_command, timeout=timeout)
    if prefer_direct_supervisor_ssh and vm_name not in direct_supervisor_ssh_unavailable:
        ssh_target = guest_supervisor_ssh_targets.get(vm_name)
        if ssh_target:
            if '@' not in ssh_target:
                ssh_target = f'admin@{ssh_target}'
            ssh_command = [
                'ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
                '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                '-o', 'ServerAliveCountMax=4', ssh_target,
            ]
            if preflight_transport:
                # Select transport using an independent read-only executable probe.
                # After a mutation begins, failure must never replay its script.
                probe = shlex.join(['python3', '-c', 'print("aglit-readonly-transport-ready")'])
                try:
                    ready = run([*ssh_command, probe], timeout=15)
                    if ready.stdout.decode('utf-8').strip() != 'aglit-readonly-transport-ready':
                        raise RuntimeError('direct Python transport preflight did not verify')
                except Exception:
                    direct_supervisor_ssh_unavailable.add(vm_name)
                    return run_tart_once()
            remote_command = shlex.join(['python3', '-c', runner, encoded_script, *argv])
            try:
                return run([*ssh_command, remote_command], timeout=timeout)
            except Exception as exc:
                if not allow_tart_fallback:
                    raise
                direct_supervisor_ssh_unavailable.add(vm_name)
                probe_detail = str(exc).strip().splitlines()[-1] if str(exc).strip() else type(exc).__name__
                print(
                    f'direct supervisor ssh probe failed for {vm_name} via {ssh_target}: '
                    f'{type(exc).__name__}: {probe_detail[:300]}; falling back to tart exec',
                    file=sys.stderr,
                )
    return run_tart_once()


def guest_deploy_lock_dir(slug):
    return os.path.join(deploy_root, f'.guest-deploy-lock-{slug}')

def acquire_guest_deploy_lock(vm_name, slug, device_name):
    lock_dir = guest_deploy_lock_dir(slug)
    result = tart_shell(
        vm_name,
        f'''
set -e
lock_dir={q(lock_dir)}
now="$(date +%s)"
if mkdir "$lock_dir" 2>/dev/null; then
  printf '%s\\n' "$now" > "$lock_dir/created_at"
  printf '%s\\n' {q(deploy_id)} > "$lock_dir/deploy_id"
  exit 0
fi
created="$(cat "$lock_dir/created_at" 2>/dev/null || stat -f %m "$lock_dir" 2>/dev/null || echo 0)"
case "$created" in
  ''|*[!0-9]*) created=0 ;;
esac
age=$((now - created))
owner="$(cat "$lock_dir/deploy_id" 2>/dev/null || true)"
if [ "$age" -gt {int(GUEST_DEPLOY_LOCK_TTL_SECONDS)} ]; then
  rm -rf "$lock_dir"
  mkdir "$lock_dir"
  printf '%s\\n' "$now" > "$lock_dir/created_at"
  printf '%s\\n' {q(deploy_id)} > "$lock_dir/deploy_id"
  echo "reclaimed stale guest deploy lock for {device_name} (previous deploy $owner, age ${{age}}s)" >&2
  exit 0
fi
echo "another managed deploy is already mutating this guest ({device_name}; owner ${{owner:-unknown}}; age ${{age}}s; ttl {int(GUEST_DEPLOY_LOCK_TTL_SECONDS)}s)" >&2
exit 75
''',
        timeout=20,
        check=False,
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode(errors='replace').strip()
        stdout_text = result.stdout.decode(errors='replace').strip()
        raise RuntimeError(stderr_text or stdout_text or f'guest deploy lock failed with exit {result.returncode}')
    print(f'acquired guest deploy lock for {device_name} [{vm_name}]')
    tart_shell(
        vm_name,
        r'''
set +e
sudo -n sysctl -w kern.ipc.somaxconn=1024 >/dev/null 2>&1 || true
''',
        timeout=15,
        check=False,
    )

def release_guest_deploy_lock(vm_name, slug):
    lock_dir = guest_deploy_lock_dir(slug)
    tart_shell(
        vm_name,
        f'''
lock_dir={q(lock_dir)}
if [ ! -f "$lock_dir/deploy_id" ] || [ "$(cat "$lock_dir/deploy_id" 2>/dev/null || true)" = {q(deploy_id)} ]; then
  rm -rf "$lock_dir"
fi
''',
        timeout=30,
        check=False,
    )

def verify_staged_app_bundle(vm_name, stage_app):
    tart_shell(
        vm_name,
        f'''
set -e
stage_app={q(stage_app)}
test -d "$stage_app"
test -x "$stage_app/Contents/MacOS/Aglit AI"
test -d "$stage_app/Contents/Resources"
if [ -f "$stage_app/Contents/Resources/app.asar" ]; then
  runtime_root="$stage_app/Contents/Resources/app.asar.unpacked"
elif [ -f "$stage_app/Contents/Resources/app/dist/index.html" ]; then
  runtime_root="$stage_app/Contents/Resources/app"
else
  echo "Staged app contains neither packaged app.asar nor unpacked app runtime" >&2
  exit 1
fi
test -x "$runtime_root/dist-electron/desktop-app/bin/screen-capture-helper"
test -x "$runtime_root/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
test -e "$stage_app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper.app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper (Renderer).app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
''',
        timeout=30,
    )

def prune_guest_deploy_cache(vm_name, current_stage_dir):
    # Deploy-time cleanup is intentionally limited to transient staging and backup paths.
    # Immutable runtime generations may still back resumable providers or Chrome-owned native
    # messaging children. The deferred session-aware cleaner owns generation retention.
    tart_shell(
        vm_name,
        f'''
set -e
deploy_root={q(deploy_root)}
current_stage_dir={q(current_stage_dir)}
mkdir -p "$deploy_root/backups"
find "$deploy_root" -maxdepth 1 -type d \\( -name 'deploy-*.stage' -o -name 'manual-canonical-repair-*' \\) ! -path "$current_stage_dir" -exec rm -rf {{}} +
find "$deploy_root/backups" -mindepth 1 -maxdepth 1 -exec rm -rf {{}} +
''',
        timeout=900,
    )

def reclaim_guest_generations_for_space(vm_name):
    # Pre-stage reclaim: the post-success prune never runs if the free-space gate
    # fails first. Keep current/live generations; skip the guest-deploy-lock refusal.
    retention_command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    tart_shell(
        vm_name,
        f'''set -e
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --during-deploy --keep {q(str(max(1, int(os.environ.get("AGLIT_MANAGED_GENERATIONS_KEEP", "1")))))} --min-age-seconds 60
''',
        timeout=900,
    )

def schedule_guest_deploy_cache_prune(vm_name):
    retention_command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    cleanup_script = f'''set -u
deploy_root={q(deploy_root)}
lock_dir="$deploy_root/.deploy-cache-prune.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  owner_pid="$(cat "$lock_dir/owner-pid" 2>/dev/null || true)"
  case "$owner_pid" in
    ''|*[!0-9]*) owner_pid='' ;;
  esac
  if [ -n "$owner_pid" ] && kill -0 "$owner_pid" 2>/dev/null; then
    touch "$lock_dir/rerun"
    exit 0
  fi
  rm -rf "$lock_dir"
  mkdir "$lock_dir" 2>/dev/null || exit 0
fi
printf '%s\\n' "$$" > "$lock_dir/owner-pid"
trap 'rm -rf "$lock_dir"' EXIT HUP INT TERM
/usr/bin/renice 15 -p "$$" >/dev/null 2>&1 || true

path_is_running() {{
  # Chrome owns its native-messaging bridge, so a generation remains live while any process
  # references that generation rather than only while the Electron main binary is running.
  escaped_path="$(printf '%s' "$1/" | sed 's/[][(){{}}.^$*+?|\\/]/\\\\&/g')"
  pgrep -f "$escaped_path" >/dev/null 2>&1
}}

while :; do
  rm -f "$lock_dir/rerun"
  cutoff_epoch="$(($(date +%s) - 60))"
  keep_file="$lock_dir/keep"
  : > "$keep_file"

  for marker in "$deploy_root"/current/*.app-path; do
    [ -f "$marker" ] || continue
    app_path="$(sed -n '1p' "$marker" 2>/dev/null || true)"
    retained_path="${{app_path%/Aglit AI.app}}"
    case "$retained_path" in
      "$deploy_root"/generations/*|"$deploy_root"/*.stage)
        [ -d "$retained_path" ] && printf '%s\\n' "$retained_path" >> "$keep_file"
        ;;
    esac
  done

  for candidate in "$deploy_root"/deploy-*.stage "$deploy_root"/deploy-*.canonical-incoming.app "$deploy_root"/.deploy-*.canonical-incoming.app.*.tmp "$deploy_root"/manual-canonical-repair-* "$deploy_root"/broken-canonical-*.app; do
    [ -d "$candidate" ] || continue
    grep -Fxq "$candidate" "$keep_file" && continue
    candidate_mtime="$(stat -f '%m' "$candidate" 2>/dev/null || echo 0)"
    [ "$candidate_mtime" -le "$cutoff_epoch" ] || continue
    path_is_running "$candidate" && continue
    /usr/bin/nice -n 15 /bin/rm -rf "$candidate"
  done

  if [ -d "$deploy_root/backups" ]; then
    find "$deploy_root/backups" -mindepth 1 -maxdepth 1 -exec stat -f '%m %N' {{}} \\; 2>/dev/null |
      while IFS=' ' read -r candidate_mtime candidate; do
        [ "$candidate_mtime" -le "$cutoff_epoch" ] || continue
        /usr/bin/nice -n 15 /bin/rm -rf "$candidate"
      done
  fi

  # Session-aware retention is off the promotion path. A failed inventory leaves bundles intact.
  python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --keep {q(str(max(1, int(os.environ.get('AGLIT_MANAGED_GENERATIONS_KEEP', '1')))))} || echo "Generation retention deferred; see error above."

  rm -f "$keep_file" "$lock_dir/owner-pid"
  if [ -f "$lock_dir/rerun" ]; then
    continue
  fi
  if rmdir "$lock_dir" 2>/dev/null; then
    trap - EXIT HUP INT TERM
    break
  fi
done
'''
    encoded_script = base64.b64encode(cleanup_script.encode('utf-8')).decode('ascii')
    decoded_command = (
        f"printf '%s' {q(encoded_script)} | /usr/bin/base64 -D | /bin/sh"
    )
    tart_shell(
        vm_name,
        f'''set -e
mkdir -p {q(deploy_root)}
nohup /bin/sh -c {q(decoded_command)} </dev/null > {q(os.path.join(deploy_root, 'deploy-cache-prune.log'))} 2>&1 &
''',
        timeout=20,
    )

def sync_host_app_to_guest(vm_name, guest_stage_dir, http_port, delta_base_app_path=None):
    if delta_unpacked_runtime_only:
        stage_app_path = os.path.join(guest_stage_dir, 'Aglit AI.app')
        base_app_path = delta_base_app_path or target_app
        tart_shell(
            vm_name,
            f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
rm -rf {q(stage_app_path)}
mkdir -p {q(guest_stage_dir)}
if ! /bin/cp -cR {q(base_app_path)} {q(stage_app_path)}; then
  rm -rf {q(stage_app_path)}
  /usr/bin/ditto {q(base_app_path)} {q(stage_app_path)}
fi''',
            timeout=60 * 30,
        )
        backup_asar, backup_unpack_dir, backup_frameworks_dir = patch_guest_staged_app(
            vm_name, stage_app_path, http_port, deploy_id
        )
        # The candidate is an isolated APFS clone. Once its patch succeeds, rollback
        # belongs to the outer staged-app promotion, so retaining per-patch backups
        # inside the signed bundle only makes every later clone and codesign larger.
        finalize_guest_asar_patch(
            vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir
        )
        return
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    host_candidates_list = resolve_http_gateway_candidates(vm_name)
    host_candidates = ' '.join(host_candidates_list)
    print(
        f'guest payload HTTP candidates for {vm_name}: {host_candidates_list} port {http_port}',
        flush=True,
    )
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
  echo "trying payload HTTP $host_ip:$http_port/$archive_name" >&2
  probe="$(curl --connect-timeout 2 --max-time 5 -sI -o /dev/null -w '%{{http_code}}' "http://$host_ip:$http_port/$archive_name" || true)"
  if [ "$probe" = "000" ] || [ -z "$probe" ]; then
    echo "payload HTTP $host_ip:$http_port unreachable (code=${{probe:-empty}})" >&2
    continue
  fi
  for attempt in 1 2 3; do
    rm -f "$archive_tmp"
    if curl --connect-timeout 5 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
      tar -xf "$archive_tmp" -C "$guest_stage_dir"
      fetched=1
      echo "payload HTTP fetch succeeded from $host_ip:$http_port" >&2
      break
    fi
    echo "payload fetch attempt $attempt from $host_ip failed; retrying" >&2
    sleep 2
  done
  [ "$fetched" = "1" ] && break
done
rm -f "$archive_tmp"
if [ "$fetched" != "1" ]; then
  echo "failed to fetch payload archive from managed host (tried: {host_candidates} port $http_port)" >&2
  exit 1
fi
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
        timeout=60 * 60,
    )

def stream_host_app_to_guest(vm_name, guest_stage_dir):
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    tart_cmd = [
        tart,
        'exec',
        '-i',
        vm_name,
        '/bin/sh',
        '-lc',
        f'''
set -e
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
guest_stage_dir={q(guest_stage_dir)}
guest_stage_app={q(guest_stage_app)}
mkdir -p "$guest_stage_dir"
rm -rf "$guest_stage_app"
tar -xf - -C "$guest_stage_dir"
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
    ]
    tar_cmd = ['tar', '-cf', '-', '-C', host_payload_root, host_payload_name]
    with maybe_tart_cli_lock(tart_cmd):
        source = subprocess.Popen(
            tar_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            result = subprocess.run(
                tart_cmd,
                stdin=source.stdout,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=60 * 60,
            )
        except Exception:
            source.kill()
            raise
        finally:
            if source.stdout:
                source.stdout.close()
        _, tar_stderr = source.communicate(timeout=60)
    if source.returncode != 0:
        stderr_text = tar_stderr.decode(errors="replace")[:400]
        raise RuntimeError(f"host tar stream failed ({source.returncode}): {stderr_text}")
    if result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in tart_cmd)
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[:400]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command}\nstdout={stdout_text}\nstderr={stderr_text}"
        )

def guest_free_kib(vm_name):
    result = tart_shell(
        vm_name,
        "df -Pk /Applications | tail -1 | awk '{print $4}'",
        timeout=15,
    )
    value = result.stdout.decode('utf-8').strip()
    return int(value or '0')

def patch_guest_staged_app(vm_name, app_path, http_port, deploy_id):
    host_candidates = ' '.join(resolve_http_gateway_candidates(vm_name))
    bundle_url_path = host_payload_name.replace(' ', '%20')
    target_asar = os.path.join(app_path, 'Contents', 'Resources', 'app.asar')
    temp_asar = f'{target_asar}.incoming-{deploy_id}'
    backup_asar = f'{target_asar}.bak-{deploy_id}'
    target_unpacked_parent = os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked')
    target_resources_dir = os.path.join(app_path, 'Contents', 'Resources')
    plain_runtime_parent = os.path.join(app_path, 'Contents', 'Resources', 'app')
    target_unpacked_subtree = os.path.join(target_unpacked_parent, 'dist-electron')
    temp_unpack_root = f'{target_unpacked_parent}.incoming-{deploy_id}'
    backup_unpack_dir = f'{target_unpacked_subtree}.bak-{deploy_id}'
    temp_unpack_tar = f'{target_unpacked_subtree}.incoming-{deploy_id}.tar'
    target_frameworks_dir = os.path.join(app_path, 'Contents', 'Frameworks')
    backup_frameworks_dir = f'{target_frameworks_dir}.libvips-bak-{deploy_id}'
    temp_frameworks_dir = f'{target_frameworks_dir}.incoming-{deploy_id}'
    temp_frameworks_tar = f'{target_frameworks_dir}.incoming-{deploy_id}.tar'
    tart_shell(
        vm_name,
        f'''
set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
target_asar={q(target_asar)}
target_app_path={q(app_path)}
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
COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_tar" -C "$temp_unpack_root"
test -d "$temp_unpack_root/dist-electron"
if [ {q('1' if delta_unpacked_runtime_only else '0')} = "1" ]; then
  signature_dir="$target_app_path/Contents/_CodeSignature"
  mkdir -p "$signature_dir"
  fetched_signature=0
  for host_ip in {host_candidates}; do
    if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_signature_archive_name}" >/dev/null 2>&1; then
      curl --connect-timeout 3 --max-time 120 -fsL "http://$host_ip:$http_port/{http_signature_archive_name}" -o "$temp_unpack_root/.code-signature.tar"
      COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_root/.code-signature.tar" -C "$signature_dir"
      rm -f "$temp_unpack_root/.code-signature.tar"
      fetched_signature=1
      break
    fi
  done
  if [ "$fetched_signature" != "1" ]; then
    echo "warning: deployer-sealed CodeSignature was not in the runtime delta; guest signature may need a later full bundle" >&2
  fi
  # Preserve native/runtime subtrees that runtime deltas do not own.
  for preserved_path in runtime desktop-app/scripts/vendor; do
    source_path="$target_unpacked_subtree/$preserved_path"
    destination_path="$temp_unpack_root/dist-electron/$preserved_path"
    if [ -e "$source_path" ]; then
      rm -rf "$destination_path"
      mkdir -p "$(dirname "$destination_path")"
      if ! /bin/cp -cR "$source_path" "$destination_path"; then
        /usr/bin/ditto "$source_path" "$destination_path"
      fi
    fi
  done
  # Merge canonical bin entries only when the delta does not provide them. Ordinary JS deltas
  # omit native helpers, while a helper-source change carries freshly signed replacement bytes.
  source_bin="$target_unpacked_subtree/desktop-app/bin"
  destination_bin="$temp_unpack_root/dist-electron/desktop-app/bin"
  if [ -d "$source_bin" ]; then
    mkdir -p "$destination_bin"
    for source_entry in "$source_bin"/*; do
      [ -e "$source_entry" ] || continue
      destination_entry="$destination_bin/$(basename "$source_entry")"
      [ -e "$destination_entry" ] && continue
      if ! /bin/cp -cR "$source_entry" "$destination_entry"; then
        /usr/bin/ditto "$source_entry" "$destination_entry"
      fi
    done
  fi
  # build-info.json is generated before the runtime-only payload intentionally drops unchanged
  # native helpers. Rebind its native artifact entries to the exact helper bytes merged into this
  # isolated candidate so the supervisor can verify the final bundle rather than stale build-host
  # state.
  build_info="$temp_unpack_root/dist-electron/desktop-app/build-info.json"
  native_root="$temp_unpack_root/dist-electron/desktop-app"
  python3 - "$build_info" "$native_root" <<'AGLIT_NATIVE_MANIFEST_PY'
import hashlib
import json
import os
import sys

build_info_path, native_root = sys.argv[1:3]
required_paths = [
    "bin/screen-capture-helper",
    "bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper",
]
with open(build_info_path, "r", encoding="utf-8") as handle:
    build_info = json.load(handle)
files = [
    entry
    for entry in (build_info.get("files") or [])
    if entry.get("path") not in required_paths
]
for relative_path in required_paths:
    artifact_path = os.path.join(native_root, *relative_path.split("/"))
    with open(artifact_path, "rb") as handle:
        artifact_bytes = handle.read()
    files.append({{
        "path": relative_path,
        "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "bytes": len(artifact_bytes),
    }})
build_info["files"] = sorted(files, key=lambda entry: entry.get("path", ""))
temporary_path = f"{{build_info_path}}.native-artifacts.tmp"
with open(temporary_path, "w", encoding="utf-8") as handle:
    json.dump(build_info, handle, indent=2)
    handle.write("\\n")
os.replace(temporary_path, build_info_path)
AGLIT_NATIVE_MANIFEST_PY
fi
if [ -d "$target_unpacked_subtree" ]; then
  mv "$target_unpacked_subtree" "$backup_unpack_dir"
fi
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  mv "$target_asar" "$backup_asar"
  mv "$temp_asar" "$target_asar"
fi
mv "$temp_unpack_root/dist-electron" "$target_unpacked_subtree"
if [ {q('1' if delta_unpacked_runtime_only else '0')} = "1" ]; then
  # The currently installed supervisor predates the manifest-root verifier and validates native
  # helpers through app.asar.unpacked/bin. Keep that compatibility root byte-identical to the
  # canonical dist-electron helper tree so this candidate can safely promote the supervisor that
  # removes the legacy lookup. This is a copy of the same attested artifact, not a second source.
  canonical_bin="$target_unpacked_subtree/desktop-app/bin"
  compatibility_bin="$target_unpacked_parent/bin"
  rm -rf "$compatibility_bin"
  mkdir -p "$compatibility_bin"
  for source_entry in "$canonical_bin"/*; do
    [ -e "$source_entry" ] || continue
    if ! /bin/cp -cR "$source_entry" "$compatibility_bin/$(basename "$source_entry")"; then
      /usr/bin/ditto "$source_entry" "$compatibility_bin/$(basename "$source_entry")"
    fi
  done
fi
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
if [ -d "$temp_unpack_root/node_modules/@aglit-ai" ]; then
  mkdir -p "$target_unpacked_parent/node_modules/@aglit-ai"
  for package_dir in "$temp_unpack_root"/node_modules/@aglit-ai/*; do
    [ -d "$package_dir" ] || continue
    package_name="$(basename "$package_dir")"
    rm -rf "$target_unpacked_parent/node_modules/@aglit-ai/$package_name"
    mv "$package_dir" "$target_unpacked_parent/node_modules/@aglit-ai/$package_name"
  done
  rmdir "$temp_unpack_root/node_modules/@aglit-ai" 2>/dev/null || true
  rmdir "$temp_unpack_root/node_modules" 2>/dev/null || true
fi
if [ -d "$temp_unpack_root/node_modules/node-pty" ]; then
  mkdir -p "$target_unpacked_parent/node_modules"
  rm -rf "$target_unpacked_parent/node_modules/node-pty"
  mv "$temp_unpack_root/node_modules/node-pty" "$target_unpacked_parent/node_modules/node-pty"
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
  cp -cR "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron" 2>/dev/null || cp -R "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron"
  if [ -d "$target_unpacked_parent/dist" ]; then
    rm -rf "$plain_runtime_parent/dist"
    cp -cR "$target_unpacked_parent/dist" "$plain_runtime_parent/dist" 2>/dev/null || cp -R "$target_unpacked_parent/dist" "$plain_runtime_parent/dist"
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
    unpacked_parent = os.path.dirname(backup_unpack_dir)
    resources_parent = os.path.dirname(backup_asar)
    tart_shell(
        vm_name,
        f'''set -e
rm -f {q(backup_asar)}
rm -rf {q(backup_unpack_dir)} {q(backup_frameworks_dir)}
find {q(unpacked_parent)} -mindepth 1 -maxdepth 1 -type d -name 'dist-electron.bak-*' -exec rm -rf {{}} +
find {q(resources_parent)} -mindepth 1 -maxdepth 1 -type f -name 'app.asar.bak-*' -delete
''',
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
        [app_path, str(smoke_wait_seconds), str(remote_port), target_app],
        smoke_script,
        timeout=smoke_wait_seconds + 15,
    )

def supervisor_status(vm_name, remote_port):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=30) as response:
    body = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={body[:200]!r}")
    print(body)
'''.encode('utf-8')
    try:
        result = supervisor_python(
            vm_name,
            [str(remote_port)],
            script,
            timeout=40,
            # A saturated guest can stop accepting loopback-over-SSH probes even
            # while the supervisor is healthy. The managed host still has a
            # direct Tart control path, so use it before declaring the safety
            # boundary unavailable.
            allow_tart_fallback=True,
        )
        return json.loads(result.stdout.decode('utf-8'))
    except Exception as exc:
        probe_detail = str(exc).strip().splitlines()[-1] if str(exc).strip() else type(exc).__name__
        print(
            f'supervisor status probe failed for {vm_name} on port {remote_port}: '
            f'{type(exc).__name__}: {probe_detail[:300]}',
            file=sys.stderr,
        )
        return None

def supervisor_available(vm_name, remote_port, wait_seconds=None):
    wait_budget = wait_seconds if wait_seconds is not None else max(30, smoke_wait_seconds)
    deadline = time.time() + wait_budget
    max_attempts = 2 if wait_seconds is not None and wait_seconds <= 8 else None
    attempts = 0
    while True:
        attempts += 1
        status = supervisor_status(vm_name, remote_port)
        if status and status.get('success') and status.get('supervisor'):
            return True
        if time.time() >= deadline or (max_attempts is not None and attempts >= max_attempts):
            return False
        time.sleep(min(3, max(0, deadline - time.time())))

def assert_no_aglit_tcc_policy_rows(vm_name):
    result = tart_shell(
        vm_name,
        r'''
set -e
query="with stale as (select id from policies where client like 'ai.aglit.%' or display like '%Aglit%' or display like '%Chrome Remote Desktop TCC Permissions%') select (select count(*) from stale) || '|' || (select count(*) from active_policy where policy_id in (select id from stale));"
check_db() {
  db="$1"
  label="$2"
  [ -f "$db" ] || return 0
  if [ -r "$db" ]; then
    output="$(sqlite3 "$db" "$query" 2>/tmp/aglit-tcc-check.err || true)"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
    output="$(sudo -n sqlite3 "$db" "$query" 2>/tmp/aglit-tcc-check.err || true)"
  else
    echo "Skipping unreadable $label TCC policy preflight; sudo is unavailable for $db" >&2
    return 0
  fi
  if [ -z "$output" ]; then
    err="$(cat /tmp/aglit-tcc-check.err 2>/dev/null || true)"
    echo "Skipping $label TCC policy preflight for $db: ${err:-sqlite query returned no output}" >&2
    return 0
  fi
  stale_policies="${output%%|*}"
  stale_active="${output##*|}"
  stale_policies="${stale_policies:-0}"
  stale_active="${stale_active:-0}"
  if [ "$stale_policies" -gt 0 ] || [ "$stale_active" -gt 0 ]; then
    echo "Refusing deploy: $label TCC.db contains Aglit-managed policy metadata (policies=$stale_policies active_policy=$stale_active)." >&2
    echo "Deploy must not mutate TCC.db. Remove only the stale ai.aglit policy metadata from the image out-of-band, then rerun." >&2
    exit 78
  fi
}
check_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "user"
check_db "/Library/Application Support/com.apple.TCC/TCC.db" "system"
''',
        timeout=20,
        check=False,
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode(errors='replace').strip()
        stdout_text = result.stdout.decode(errors='replace').strip()
        detail = stderr_text or stdout_text or f'exit code {result.returncode}'
        raise RuntimeError(detail)

def cleanup_unmanaged_aglit_stable_port(vm_name, app_path, remote_port):
    tart_shell(
        vm_name,
        f'''
set +e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
managed_app_path={q(app_path)}
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI --version" | while IFS= read -r pid; do
  [ -n "$pid" ] || continue
  echo "Stopping unmanaged Aglit --version probe pid $pid" >&2
  kill "$pid" >/dev/null 2>&1 || true
done
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  lsof -nP -tiTCP:{int(remote_port)} -sTCP:LISTEN 2>/dev/null | while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    case "$command" in
      *"$managed_app_path/Contents/MacOS/Aglit AI"*)
        echo "Stopping unmanaged Aglit listener on port {int(remote_port)} pid $pid: $command" >&2
        kill "$pid" >/dev/null 2>&1 || true
        ;;
    esac
  done
fi
''',
        timeout=20,
        check=False,
    )

def ensure_guest_managed_supervisor_preflight(vm_name, app_path, remote_port, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids):
    assert_no_aglit_tcc_policy_rows(vm_name)
    cleanup_unmanaged_aglit_stable_port(vm_name, app_path, remote_port)
    if supervisor_available(vm_name, remote_port, wait_seconds=8):
        repair_guest_managed_launch_agent_plist_if_needed(
            vm_name,
            app_path,
            device_id,
            device_name,
            require_two_factor,
            email_task_triggers_enabled,
            managed_workspace_ids,
        )
        ensure_managed_supervisor_workspace_scope(vm_name, remote_port, managed_workspace_ids)
        verify_guest_managed_capture_identity(vm_name)
        return True
    launch_agent = tart_shell(
        vm_name,
        'launchctl print "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1',
        timeout=10,
        check=False,
    )
    if launch_agent.returncode == 0 and (delta_unpacked_runtime_only or not sign_staged_app):
        recovery_source = (
            'signed runtime delta' if delta_unpacked_runtime_only else 'pre-signed full bundle'
        )
        print(
            f'managed supervisor is unhealthy on {vm_name}; staging a '
            f'{recovery_source} canonical recovery'
        )
        return False
    raise RuntimeError(
        f'managed supervisor is unavailable on {vm_name}; refusing deploy because managed mac '
        'rollouts require supervised generation promotion.'
    )

def ensure_managed_supervisor_workspace_scope(vm_name, remote_port, managed_workspace_ids):
    # A healthy listener can still be running with the previous workspace assignment.
    # Read only the expected non-secret setting; never emit the process environment.
    script = r'''
import json
import re
import subprocess
import sys
import urllib.request
port = int(sys.argv[1])
expected = set(json.loads(sys.argv[2]))
req = urllib.request.Request(f'http://127.0.0.1:{port}/__aglit/deploy/status')
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=10) as response:
    supervisor = json.load(response)['supervisor']
pid = (supervisor.get('process') or {}).get('pid')
if not isinstance(pid, int) or pid <= 0:
    raise RuntimeError('Supervisor status does not identify its process')
environment = subprocess.check_output(['ps', 'eww', '-p', str(pid)], text=True)
match = re.search(r'(?:^|\s)AGLIT_MANAGED_WORKSPACE_IDS=([^\s]*)', environment)
actual = set(filter(None, (match.group(1) if match else '').split(',')))
print(json.dumps({'matches': actual == expected}))
'''
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    matches = json.loads(result.stdout.decode('utf-8').strip()).get('matches') is True
    if matches:
        return
    if not allow_active_webrtc_promotion:
        raise RuntimeError('Managed workspace assignment changed; rerun with --allow-active-work-promotion for a controlled supervisor handoff')
    print('Checking active work before activating the corrected managed workspace assignment')
    require_supervisor_safe_for_managed_cutover(
        vm_name, remote_port, 'managed workspace supervisor restart'
    )
    restart_supervisor(vm_name, remote_port)
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    if json.loads(result.stdout.decode('utf-8').strip()).get('matches') is not True:
        raise RuntimeError('Supervisor workspace assignment is still stale after handoff')

def repair_guest_managed_launch_agent_plist_if_needed(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids):
    managed_workspace_ids_csv = ','.join(
        str(workspace_id).strip()
        for workspace_id in (managed_workspace_ids or [])
        if str(workspace_id).strip()
    )
    script = r'''
import os
import plistlib
import sys
from datetime import datetime, timezone

app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids = sys.argv[1:7]
label = 'ai.aglit.desktop.managed'
home = os.path.expanduser('~')
plist_path = os.path.join(home, 'Library', 'LaunchAgents', f'{label}.plist')
log_dir = os.path.join(home, 'Library', 'Logs', 'Aglit AI')
log_path = os.path.join(log_dir, 'managed-supervisor-watchdog.log')
os.makedirs(os.path.dirname(plist_path), exist_ok=True)
os.makedirs(log_dir, exist_ok=True)

canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
normalized_app_path = os.path.normpath(app_path)
staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
expected_app_path = (
    canonical_app
    if staged_marker in normalized_app_path and normalized_app_path.endswith('Aglit AI.app')
    else app_path
)
expected_executable = os.path.join(expected_app_path, 'Contents', 'MacOS', 'Aglit AI')
expected_workdir = os.path.expanduser('~')
expected_resources = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')

payload = {}
if os.path.exists(plist_path):
    try:
        with open(plist_path, 'rb') as handle:
            payload = plistlib.load(handle)
    except Exception:
        payload = {}
env = dict(payload.get('EnvironmentVariables') or {})
program_args = payload.get('ProgramArguments') or []
current_executable = str(program_args[0]) if program_args else ''
current_workdir = str(payload.get('WorkingDirectory') or '')
current_resources = str(env.get('AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT') or '')
expected_worker_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
needs_rewrite = (
    current_executable != expected_executable
    or current_workdir != expected_workdir
    or current_resources != expected_resources
    or env.get('AGLIT_MANAGED_WORKSPACE_IDS') != managed_workspace_ids
    or env.get('AGLIT_MANAGED_DEVICE_ID') != device_id
    or env.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR') != require_two_factor
    or env.get('AGLIT_PUBLIC_API_BASE_URL') != 'https://console.aglit.ai'
    or not expected_worker_public_key
    or env.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY') != expected_worker_public_key
)
if not needs_rewrite:
    print('managed LaunchAgent plist already points at canonical app path')
    raise SystemExit(0)

env.update({
    'NODE_ENV': 'production',
    'AGLIT_RUNTIME_MODE': 'production',
    'AGLIT_IS_PACKAGED': '1',
    'AGLIT_DISABLE_AUTO_UPDATER': '1',
    'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
    'AGLIT_AUTO_INSTALL_UPDATES': '0',
    'AGLIT_MANAGED_DEVICE': '1',
    'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': require_two_factor,
    'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
    'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
    'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
    'AGLIT_MANAGED_APP_RENICE': env.get('AGLIT_MANAGED_APP_RENICE', '1'),
    'AGLIT_MANAGED_APP_NICE': os.environ.get('AGLIT_MANAGED_APP_NICE', '0'),
    'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
    'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
    'AGLIT_SDK_XPC_ONLY': '0',
    'PYTHONDONTWRITEBYTECODE': '1',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
    'AGLIT_MANAGED_DEVICE_ID': device_id,
    'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
    'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
    'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
    'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': expected_resources,
    'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
        os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
    ),
    'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': expected_worker_public_key,
    'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
})
payload.update({
    'Label': label,
    'ProgramArguments': [
        expected_executable,
        '--aglit-runtime-supervisor',
    ],
    'WorkingDirectory': expected_workdir,
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    'Nice': int(env.get('AGLIT_MANAGED_APP_NICE', '0') or '0'),
    'EnvironmentVariables': env,
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
})
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
stamp = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
message = f'{stamp} repaired managed LaunchAgent plist executable from {current_executable or "<missing>"} to {expected_executable}'
with open(log_path, 'a', encoding='utf-8') as handle:
    handle.write(message + '\n')
print(message)
'''.encode('utf-8')
    tart_python(
        vm_name,
        [
            app_path,
            device_id,
            device_name,
            '1' if require_two_factor else '0',
            '1' if email_task_triggers_enabled else '0',
            managed_workspace_ids_csv,
        ],
        script,
        timeout=30,
        managed_secrets=True,
    )

def verify_guest_managed_capture_identity(vm_name, signing_app_path=None):
    if not managed_macos_tcc_script_bytes:
        raise RuntimeError('managed macOS signing identity verifier was not provided to fanout')
    args = ['--app', target_app, '--verify-only']
    if signing_app_path:
        args.extend(['--signing-app', signing_app_path])
    result = tart_python(
        vm_name,
        args,
        managed_macos_tcc_script_bytes,
        timeout=90,
    )
    output = result.stdout.decode('utf-8', errors='replace').strip()
    print(f'managed macOS capture identity verified for {vm_name}: {output}')

def promotion_failure_classifier_source():
    return r'''def classify_promotion_failure(body, status):
    if not isinstance(body, dict):
        body = {}
    generation = body.get("generation")
    generation = generation if isinstance(generation, dict) else {}
    detail = " ".join(value for value in (body.get("message"), generation.get("lastError")) if isinstance(value, str))
    gate = "unknown"
    for needles, label in (
        (("MCP verification failed", "Candidate MCP", "Candidate packaged SDK", "Cannot find module"), "mcp"),
        (("desktop capture", "Desktop capture", "capture readiness", "capture became ready"), "capture"),
        (("extension", "browser bundle identity"), "extension"),
        (("routed verification", "candidate verification", "generation routing"), "routing"),
        (("invalid_generation_lifecycle_request",), "lifecycle"),
    ):
        if any(needle in detail for needle in needles):
            gate = label
            break
    phase = "unknown"
    if "post-promotion" in detail:
        phase = "post-promotion"
    elif "(candidate," in detail or "before promotion" in detail:
        phase = "candidate"
    code = status if type(status) is int and 100 <= status <= 599 else "unknown"
    reason = ""
    for needle, label in (
        ("content changed without a version bump", "extension-version-reused"),
        ("Managed unpacked source does not match", "extension-source-mismatch"),
        ("Live extension identity does not match", "extension-identity-mismatch"),
        ("Live extension version does not match", "extension-version-not-live"),
        ("Extension native messaging is not connected", "extension-disconnected"),
        ("did not pass automatic installation", "extension-install-not-verified"),
    ):
        if needle in detail:
            reason = f" reason={label}"
            break
    return f"promotion_gate={gate} promotion_phase={phase} status={code}{reason}"
'''


def sanitized_deploy_failure(exc):
    # Never echo run()'s command/encoded script, environment, or arbitrary response body.
    detail = str(exc)
    labels = []
    for needle, label in (
        ('Cannot find module', 'packaged SDK module resolution failed'),
        ('Candidate packaged SDK could not load', 'candidate packaged SDK could not load'),
        ('Permission denied', 'transport authentication denied'),
        ('Connection refused', 'transport connection refused'),
        ('invalid_generation_lifecycle_request', 'invalid generation lifecycle request'),
        ('timed out', 'operation timed out'),
    ):
        if needle in detail:
            labels.append(label)
    for code in (400, 401, 403, 404, 409, 500, 502, 503, 504):
        if f'status={code}' in detail or f'HTTP Error {code}:' in detail:
            labels.append(f'HTTP {code}')
    for gate in ('mcp', 'capture', 'extension', 'routing', 'lifecycle', 'unknown'):
        if f'promotion_gate={gate}' in detail:
            labels.append(f'gate={gate}')
    for phase in ('post-promotion', 'candidate', 'unknown'):
        if f'promotion_phase={phase}' in detail:
            labels.append(f'phase={phase}')
    for reason in ('extension-version-reused', 'extension-source-mismatch', 'extension-identity-mismatch', 'extension-version-not-live', 'extension-disconnected', 'extension-install-not-verified'):
        if f'reason={reason}' in detail:
            labels.append(f'reason={reason}')
    return type(exc).__name__ + ': ' + ('; '.join(labels) or 'details withheld to protect credentials')


def promotion_requires_recovery(vm_name, remote_port, generation_id):
    # A transport attempt alone does not prove that the candidate was ever created.
    # Unknown control state must preserve owners/bundles and never trigger recovery mutations.
    if not generation_id:
        return False
    try:
        status = supervisor_status(vm_name, remote_port)
        supervisor = (status or {}).get('supervisor') or {}
        generations = supervisor.get('generations')
        active_id = supervisor.get('activeGenerationId')
        # Exact active ownership takes precedence over contradictory terminal metadata.
        if active_id == generation_id:
            return True
        requested = generations.get(generation_id) if isinstance(generations, dict) else None
        if not isinstance(requested, dict):
            return False
        active = generations.get(active_id) if isinstance(generations, dict) else None
        health = active.get('lastHealth') if isinstance(active, dict) else None
        if requested.get('status') in ('failed', 'stopped') and active_id and (
            isinstance(health, dict) and health.get('mainOk') is True and health.get('remoteOk') is True
        ):
            # Explicit candidate rejection with a healthy preserved owner cannot turn into
            # successful promotion by waiting. Preserve all owners/bundles and report promptly.
            return False
        return True
    except Exception:
        return False


def generation_promotion_payload(app_path, generation_id):
    # Maintenance permits the explicit controller reload above. Generation promotion
    # still uses the normal health-gated contract; do not reject the maintenance flag.
    return json.dumps({'appPath': app_path, 'generationId': generation_id})

def promote_supervised_generation(vm_name, app_path, remote_port, generation_id):
    payload = generation_promotion_payload(app_path, generation_id)
    script = (promotion_failure_classifier_source() + r'''
import ctypes
import json
import os
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
payload = json.loads(sys.argv[2])
promote_timeout = int(sys.argv[3])
last_err = None
success = False
def read_status_snapshot():
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
        from urllib.parse import urlsplit
        control_url = urlsplit(req.full_url)
        if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
            import os
            config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
            with open(config_path, "r", encoding="utf-8") as sdk_config:
                control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
            if not control_token:
                raise RuntimeError("SDK credential unavailable; refusing control request")
            req.add_header("x-aglit-sdk-authorization", control_token)
        with urllib.request.urlopen(req, timeout=10) as response:
            status = json.loads(response.read().decode())
        supervisor = status.get("supervisor") or {}
        generations = supervisor.get("generations") or {}
        compact_generations = {
            gen_id: {
                "appPath": generation.get("appPath"),
                "status": generation.get("status"),
                "pid": generation.get("pid"),
                "mainPort": generation.get("mainPort"),
                "remotePort": generation.get("remotePort"),
                "desktopCaptureReady": generation.get("desktopCaptureReady"),
                "lastError": generation.get("lastError"),
                "lastHealth": generation.get("lastHealth"),
            }
            for gen_id, generation in generations.items()
        }
        return {
            "activeGenerationId": supervisor.get("activeGenerationId"),
            "generations": compact_generations,
        }
    except Exception as status_error:
        return {"statusSnapshotError": f"{type(status_error).__name__}: {status_error}"}

def matching_active_generation():
    requested_app = payload.get("appPath")
    requested_fingerprint = None
    for build_path in (
        os.path.join(requested_app, "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
        os.path.join(requested_app, "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
    ):
        try:
            with open(build_path, "r", encoding="utf-8") as handle:
                requested_fingerprint = json.load(handle).get("fingerprint")
            if requested_fingerprint:
                break
        except (FileNotFoundError, json.JSONDecodeError):
            continue
    if not requested_fingerprint:
        return None

    snapshot = read_status_snapshot()
    active_id = snapshot.get("activeGenerationId")
    active = (snapshot.get("generations") or {}).get(active_id) or {}
    if (
        active.get("status") != "ready"
        or active.get("desktopCaptureReady") is not True
    ):
        return None
    main_port = active.get("mainPort")
    remote_port_for_generation = active.get("remotePort")
    if not isinstance(main_port, int) or not isinstance(remote_port_for_generation, int):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{main_port}/health", timeout=10) as response:
            main_health = json.loads(response.read().decode())
        with urllib.request.urlopen(f"http://127.0.0.1:{remote_port_for_generation}/health", timeout=10) as response:
            remote_health = json.loads(response.read().decode())
    except Exception:
        return None
    active_fingerprint = (main_health.get("buildInfo") or {}).get("fingerprint")
    if (
        main_health.get("status") != "ok"
        or remote_health.get("status") != "ok"
        or main_health.get("generationId") != active_id
        or remote_health.get("generationId") != active_id
        or active_fingerprint != requested_fingerprint
    ):
        return None
    active_app = active.get("appPath")
    if not active_app or os.path.normpath(active_app) != os.path.normpath(requested_app):
        # Matching bytes do not make a different or unknown bundle path safe. Let the supervisor
        # create and promote the requested immutable generation instead of treating an omitted
        # appPath as proof that the active process owns the staged candidate.
        return None
    return {
        "success": True,
        "requestedGenerationId": payload.get("generationId"),
        "activeGenerationId": active_id,
        "generation": active,
        "promotionSkippedMatchingBuild": True,
    }

matching_active = matching_active_generation()
if matching_active:
    print(json.dumps(matching_active))
    success = True

# Promotion is non-idempotent: the supervisor may have consumed the staged app even when the
# client sees a timeout or error response. Inspect persisted supervisor state once, but never
# submit the same staged path a second time and mask the original failure.
attempts = range(1, 2) if not success else ()
for attempt in attempts:
    try:
        body = json.dumps(payload).encode("utf-8")
        sdk_config_path = (
            os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH")
            or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH")
            or os.path.join(
                os.environ.get("AGLIT_SDK_IPC_DIR")
                or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"),
                "sdk-ipc.json",
            )
        )
        with open(sdk_config_path, "r", encoding="utf-8") as sdk_handle:
            promotion_sdk_token = str((json.load(sdk_handle) or {}).get("token") or "").strip()
        if not promotion_sdk_token:
            raise RuntimeError("SDK credential unavailable; refusing promotion")
        req = urllib.request.Request(
            f"http://127.0.0.1:{remote_port}/__aglit/deploy/promote",
            data=body,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-aglit-sdk-authorization": promotion_sdk_token,
            },
            method="POST",
        )
        from urllib.parse import urlsplit
        control_url = urlsplit(req.full_url)
        if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
            import os
            config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
            with open(config_path, "r", encoding="utf-8") as sdk_config:
                control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
            if not control_token:
                raise RuntimeError("SDK credential unavailable; refusing control request")
            req.add_header("x-aglit-sdk-authorization", control_token)
        with urllib.request.urlopen(req, timeout=promote_timeout) as response:
            text = response.read().decode()
            if response.status != 200:
                raise RuntimeError(classify_promotion_failure({}, response.status))
            parsed = json.loads(text)
            active_generation_id = parsed.get("activeGenerationId")
            if parsed.get("success") is not True or active_generation_id != payload.get("generationId"):
                raise RuntimeError("promotion_gate=routing promotion_phase=unknown status=200")
            print(text)
            success = True
            break
    except Exception as error:
        last_err = error
        snapshot = read_status_snapshot()
        requested_id = payload.get("generationId")
        active_generation = (snapshot.get("generations") or {}).get(requested_id) or {}
        if (
            snapshot.get("activeGenerationId") == requested_id
            and active_generation.get("status") in ("ready", "draining")
        ):
            print(json.dumps({
                "success": True,
                "requestedGenerationId": requested_id,
                "activeGenerationId": requested_id,
                "generation": active_generation,
                "promotionResponseRecovered": True,
            }))
            success = True
            break
        if isinstance(error, urllib.error.HTTPError):
            text = error.read().decode()
            try:
                response_body = json.loads(text)
            except Exception:
                response_body = {}
            summary = classify_promotion_failure(response_body, error.code)
            print(json.dumps({"promotionClientError": {"classification": summary}}), flush=True)
            raise RuntimeError(summary) from None
        summary = classify_promotion_failure({"message": str(error)}, None)
        print(json.dumps({"promotionClientError": {"classification": summary}}), flush=True)
        raise RuntimeError(summary) from None
if not success and last_err:
    raise last_err
# success if we broke without raising
''').encode('utf-8')
    promote_timeout = max(30, int(PROMOTE_TIMEOUT_SECONDS))
    result = supervisor_python(
        vm_name,
        [str(remote_port), payload, str(promote_timeout)],
        script,
        timeout=promote_timeout + 90,
        # Promotion consumes the staged path. Recover by reading exact generation state,
        # never by resubmitting the mutation through a second transport.
        allow_tart_fallback=False,
        preflight_transport=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def recovered_canonical_generation_is_ready(vm_name, remote_port, target_app, staged_app, wait_seconds=180):
    deadline = time.time() + max(1, wait_seconds)
    target_norm = os.path.normpath(target_app)
    while time.time() < deadline:
        try:
            status = supervisor_status(vm_name, remote_port)
            supervisor = (status or {}).get('supervisor') or {}
            generations = supervisor.get('generations') or {}
            active_id = supervisor.get('activeGenerationId')
            active = generations.get(active_id) or {}
            active_path = os.path.normpath(active.get('appPath') or '')
            health = active.get('lastHealth') or {}
            active_main_port = int(active.get('mainPort') or 0)
            active_remote_port = int(active.get('remotePort') or 0)
            if (
                active_id
                and active_path == target_norm
                and health.get('ok') is True
                and health.get('mainOk') is True
                and health.get('remoteOk') is True
                and active_main_port > 0
                and active_remote_port > 0
            ):
                script = r'''
import hashlib
import json
import os
import sys
import urllib.request

target_app = sys.argv[1]
staged_app = sys.argv[2]
active_remote_port = int(sys.argv[3])
active_main_port = int(sys.argv[4])

def read_build(path):
    candidates = [
        os.path.join(path, "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
        os.path.join(path, "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
    ]
    build_info = next((candidate for candidate in candidates if os.path.isfile(candidate)), candidates[0])
    with open(build_info, "rb") as handle:
        raw = handle.read()
    parsed = json.loads(raw.decode("utf-8"))
    return {
        "buildId": parsed.get("buildId"),
        "fingerprint": parsed.get("fingerprint"),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }

req = urllib.request.Request(
    f"http://127.0.0.1:{active_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=30000"
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=35) as response:
    readiness = json.loads(response.read().decode())
if not (readiness.get("success") is True and readiness.get("status") == "ready"):
    raise RuntimeError(f"desktop capture not ready: {json.dumps(readiness)[:400]}")

with urllib.request.urlopen(f"http://127.0.0.1:{active_main_port}/health", timeout=10) as response:
    live_health = json.loads(response.read().decode())
live_build_info = live_health.get("buildInfo") if isinstance(live_health, dict) else None
if not isinstance(live_build_info, dict):
    raise RuntimeError(f"live main health missing buildInfo: {json.dumps(live_health)[:400]}")
live_build = {
    "buildId": live_build_info.get("buildId"),
    "fingerprint": live_build_info.get("fingerprint"),
}

print(json.dumps({
    "target": read_build(target_app),
    "staged": read_build(staged_app),
    "live": live_build,
    "readiness": readiness,
}))
'''.encode('utf-8')
                result = supervisor_python(
                    vm_name,
                    [target_app, staged_app, str(active_remote_port), str(active_main_port)],
                    script,
                    timeout=45,
                )
                build = json.loads(result.stdout.decode('utf-8'))
                target_build = build.get('target') or {}
                staged_build = build.get('staged') or {}
                live_build = build.get('live') or {}
                if (
                    target_build.get('fingerprint')
                    and target_build.get('fingerprint') == staged_build.get('fingerprint')
                    and target_build.get('fingerprint') == live_build.get('fingerprint')
                ):
                    print(
                        'supervised promotion recovered to a capture-ready canonical generation '
                        f'{active_id} with matching live build '
                        f'{target_build.get("buildId") or target_build.get("fingerprint")}'
                    )
                    return True
        except Exception as recovery_check_exc:
            print(f'waiting for canonical recovery after uncertain promotion: {recovery_check_exc}')
        time.sleep(2)
    return False

def report_desktop_ready(vm_name, remote_port, generation_id):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
generation_id = sys.argv[2]
body = json.dumps({"generationId": generation_id}).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/report-desktop-ready",
    data=body,
    headers={"Content-Type": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=30) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
'''.encode('utf-8')
    supervisor_python(vm_name, [str(remote_port), generation_id], script, timeout=10)

def restart_supervisor(vm_name, remote_port):
    before = supervisor_status(vm_name, remote_port).get('supervisor') or {}
    capabilities = before.get('capabilities') or {}
    if int(capabilities.get('controllerServiceAdoptionVersion') or 0) < 1:
        raise RuntimeError(
            'running controller cannot preserve its stable listener during service adoption; '
            'refusing the legacy close/exit/reload transition'
        )
    before_pid = (before.get('process') or {}).get('pid')
    script = r'''
import json
import sys
import time
import urllib.request

remote_port = int(sys.argv[1])
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/restart-supervisor",
    data=b"{}",
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=10) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
# The endpoint persists generation state before acknowledging the restart.
time.sleep(0.5)
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port)], script, timeout=20)
    parsed = json.loads(result.stdout.decode('utf-8'))
    after = supervisor_status(vm_name, remote_port).get('supervisor') or {}
    after_pid = (after.get('process') or {}).get('pid')
    if not before_pid or after_pid != before_pid:
        raise RuntimeError('controller service adoption did not preserve the stable listener owner')
    return parsed

def set_managed_supervisor_app_path(vm_name, app_path):
    script = r'''
import os
import plistlib
import sys

app_path = os.path.normpath(sys.argv[1])
label = 'ai.aglit.desktop.managed'
plist_path = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
if not os.path.exists(plist_path):
    raise RuntimeError(f'managed LaunchAgent plist is missing: {plist_path}')
with open(plist_path, 'rb') as handle:
    payload = plistlib.load(handle)
program_args = list(payload.get('ProgramArguments') or [])
if not program_args:
    raise RuntimeError('managed LaunchAgent has no ProgramArguments')
executable = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
if not os.path.isfile(executable):
    raise RuntimeError(f'managed supervisor executable is missing: {executable}')
program_args[0] = executable
payload['ProgramArguments'] = program_args
payload['WorkingDirectory'] = os.path.expanduser('~')
environment = dict(payload.get('EnvironmentVariables') or {})
environment['AGLIT_PUBLIC_API_BASE_URL'] = 'https://console.aglit.ai'
environment['AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT'] = os.path.join(
    app_path, 'Contents', 'Resources', 'workspaces'
)
payload['EnvironmentVariables'] = environment
temporary_path = f'{plist_path}.{os.getpid()}.tmp'
with open(temporary_path, 'wb') as handle:
    plistlib.dump(payload, handle)
os.replace(temporary_path, plist_path)
print(executable)
'''.encode('utf-8')
    supervisor_python(vm_name, [app_path], script, timeout=15)

def preflight_managed_supervisor_handoff(vm_name, candidate_app_path, remote_port, expected_active_id):
    script = r'''
import hashlib
import json
import os
import subprocess
import sys
import urllib.request

candidate_app, remote_port, expected_active_id = sys.argv[1], int(sys.argv[2]), sys.argv[3]
skip_desktop_capture_ready_gate = sys.argv[4] == '1'
uid = str(os.getuid())
domain = f'gui/{uid}'
main_label = 'ai.aglit.desktop.managed'

def read_status(port, control_path='/__aglit/deploy/status', body=None):
    req = urllib.request.Request(
        f'http://127.0.0.1:{port}{control_path}',
        data=json.dumps(body).encode('utf-8') if body is not None else None,
        headers={'content-type': 'application/json'},
    )
    from urllib.parse import urlsplit
    control_url = urlsplit(req.full_url)
    if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
        import os
        config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
        with open(config_path, "r", encoding="utf-8") as sdk_config:
            control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
        if not control_token:
            raise RuntimeError("SDK credential unavailable; refusing control request")
        req.add_header("x-aglit-sdk-authorization", control_token)
    with urllib.request.urlopen(req, timeout=5) as response:
        return json.loads(response.read().decode('utf-8'))

def app_from_executable(executable):
    marker = f'{os.sep}Contents{os.sep}MacOS{os.sep}'
    return executable.split(marker, 1)[0] if marker in executable else ''

def build_identity(app_path):
    candidates = [
        os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'build-info.json'),
        os.path.join(app_path, 'Contents', 'Resources', 'app', 'dist-electron', 'desktop-app', 'build-info.json'),
    ]
    for build_path in candidates:
        try:
            with open(build_path, 'rb') as handle:
                raw = handle.read()
            parsed = json.loads(raw.decode('utf-8'))
            main_bundle = next(
                (entry for entry in (parsed.get('files') or []) if entry.get('path') == 'electron/main.js'),
                {},
            )
            return {
                'buildId': parsed.get('buildId'),
                'fingerprint': parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
                'supervisorFingerprint': parsed.get('supervisorFingerprint') or main_bundle.get('sha256') or parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
                'publisherFingerprint': parsed.get('publisherFingerprint'),
                'path': build_path,
            }
        except (FileNotFoundError, json.JSONDecodeError):
            continue
    raise RuntimeError(f'build-info.json is missing or invalid under {app_path}')

current_status = read_status(remote_port)
current_supervisor = current_status.get('supervisor') or {}
current_process = current_supervisor.get('process') or {}
actual_active_id = current_supervisor.get('activeGenerationId')
active = (current_supervisor.get('generations') or {}).get(actual_active_id) or {}
if not actual_active_id and expected_active_id:
    raise RuntimeError('managed supervisor has no active generation before handoff')
if actual_active_id and actual_active_id != expected_active_id:
    raise RuntimeError(
        f'managed supervisor active generation changed before handoff: '
        f'expected={expected_active_id} actual={actual_active_id}'
    )
if actual_active_id and active.get('desktopCaptureReady') is not True and not skip_desktop_capture_ready_gate:
    # Older generations deployed with capture gating disabled have no saved readiness.
    # Revalidate the real helper instead of making that stale flag block its own repair.
    active_remote_port = int(active.get('remotePort') or 0)
    if active_remote_port <= 0:
        raise RuntimeError(f'active generation {actual_active_id} has no capture probe port')
    probe_request = urllib.request.Request(
        f'http://127.0.0.1:{active_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=45000'
    )
    with urllib.request.urlopen(probe_request, timeout=50) as response:
        capture_probe = json.loads(response.read().decode('utf-8'))
    if capture_probe.get('success') is not True or capture_probe.get('generationId') != actual_active_id:
        raise RuntimeError(f'active generation {actual_active_id} failed live desktop capture readiness')
    # Record only the successful generation-matched probe via the supervisor API,
    # so a preserving controller handoff can retain this verified readiness.
    report = read_status(remote_port, '/__aglit/deploy/report-desktop-ready', {'generationId': actual_active_id})
    if report.get('success') is not True:
        raise RuntimeError(f'could not persist verified capture readiness for {actual_active_id}')
    # Candidate capture remains independently gated during promotion.

loaded = subprocess.run(
    ['launchctl', 'print', f'{domain}/{main_label}'], capture_output=True, text=True, check=True
).stdout
loaded_program = ''
for line in loaded.splitlines():
    stripped = line.strip()
    if stripped.startswith('program = '):
        loaded_program = stripped[len('program = '):]
        break
current_app = str(current_process.get('appPath') or '').strip() or app_from_executable(loaded_program)
if not current_app:
    raise RuntimeError('unable to resolve the currently loaded supervisor app path')
current_build = dict(current_process.get('buildInfo') or {})
if not current_build.get('supervisorFingerprint'):
    current_build = build_identity(current_app)
else:
    current_build['path'] = current_app
candidate_build = build_identity(candidate_app)
current_build['publisherFingerprint'] = (
    (current_supervisor.get('persistentPublisher') or {}).get('fingerprint')
    or current_build.get('publisherFingerprint')
)
installed_build = build_identity(current_app)
installed_bundle_matches = installed_build['supervisorFingerprint'] == current_build['supervisorFingerprint']
if current_build['supervisorFingerprint'] == candidate_build['supervisorFingerprint']:
    print(json.dumps({
        'updateRequired': False,
        'installedBundleMatches': installed_bundle_matches,
        'currentAppPath': current_app,
        'currentBuild': current_build,
        'candidateBuild': candidate_build,
        'activeGenerationId': actual_active_id,
    }))
    raise SystemExit(0)

# The canonical handoff below already restarts the launchd-owned supervisor and
# verifies its exact fingerprint, durable active generation, and capture-ready
# state with rollback. Starting a second Electron app from the hidden stage here
# duplicates that check and is unreliable on macOS (LaunchServices can accept the
# job without ever starting the staged executable). Keep this preflight purely
# deterministic and perform the one real launch from the canonical path.
print(json.dumps({
    'updateRequired': True,
    'installedBundleMatches': installed_bundle_matches,
    'currentAppPath': current_app,
    'currentBuild': current_build,
    'candidateBuild': candidate_build,
    'activeGenerationId': actual_active_id,
}))
raise SystemExit(0)
'''.encode('utf-8')
    result = supervisor_python(
        vm_name,
        [
            candidate_app_path,
            str(remote_port),
            expected_active_id,
            '1' if skip_desktop_capture_ready_gate else '0',
        ],
        script,
        timeout=50,
        allow_tart_fallback=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def managed_controller_idle_probe_source():
    return r'''
import hashlib
import json
import os
import plistlib
import urllib.request
import urllib.error

def idle_snapshot(remote_port):
    config_path = os.environ.get('AGLIT_API_SDK_IPC_CONFIG_PATH') or os.environ.get('AGLIT_SDK_IPC_CONFIG_PATH') or os.path.join(os.environ.get('AGLIT_SDK_IPC_DIR') or os.path.expanduser('~/Library/Application Support/Aglit AI/ipc'), 'sdk-ipc.json')
    with open(config_path) as handle:
        token = json.load(handle)['token']
    def get(port, path):
        headers = {'Connection': 'close'}
        if not path.startswith('/__aglit/deploy/'):
            headers['x-aglit-sdk-authorization'] = token
        request = urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            error.close()
            # Old controllers can misroute authenticated control reads. New
            # controllers explicitly challenge this loopback read with 401.
            if not path.startswith('/__aglit/deploy/') or error.code != 401:
                raise
            request.add_header('x-aglit-sdk-authorization', token)
            with urllib.request.urlopen(request, timeout=10) as response:
                return json.load(response)
    supervisor = get(remote_port, '/__aglit/deploy/status')['supervisor']
    publisher = supervisor.get('persistentPublisher')
    # An unready publisher is required: generation drain cannot prove that a
    # separately owned, ready publisher has no attached viewers.
    if not isinstance(publisher, dict) or publisher.get('ready') is not False:
        return {'safe': False, 'reason': 'publisher-viewer-state-not-idle'}
    active = supervisor.get('activeGenerationId')
    if not active:
        return {'safe': False, 'reason': 'active-generation-missing'}
    owners = []
    for generation in supervisor['generations'].values():
        pid = generation.get('pid')
        if not pid:
            continue
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            continue
        port = generation.get('mainPort')
        if not port:
            return {'safe': False, 'reason': 'live-generation-drain-missing'}
        drain = get(port, '/system/deploy/drain-status')
        if (drain.get('success') is not True or drain.get('activeTaskRuns') != [] or
            any(type(drain.get(key)) is not int or drain[key] != 0 for key in
                ('activeProviderInvocations', 'activeWebRtcSessions', 'unknownProviderLinkages'))):
            return {'safe': False, 'reason': 'live-generation-work-or-unknown'}
        owners.append([generation['id'], pid, port])
    if not owners or not any(owner[0] == active for owner in owners):
        return {'safe': False, 'reason': 'active-owner-unverified'}
    plist_path = os.path.expanduser('~/Library/LaunchAgents/ai.aglit.desktop.managed.plist')
    with open(plist_path, 'rb') as handle:
        raw = handle.read()
    return {'safe': True, 'activeGenerationId': active,
            'controllerPid': supervisor['process']['pid'], 'owners': sorted(owners),
            'launchConfigSha256': hashlib.sha256(raw).hexdigest()}
'''

def managed_controller_idle_snapshot(vm_name, remote_port):
    source = managed_controller_idle_probe_source() + '\nimport sys\nprint(json.dumps(idle_snapshot(int(sys.argv[1]))))\n'
    try:
        result = supervisor_python(vm_name, [str(remote_port)], source.encode('utf-8'), timeout=60)
        return json.loads(result.stdout.decode('utf-8'))
    except Exception:
        # Unknown state preserves the existing controller and live listeners.
        return {'safe': False, 'reason': 'idle-drain-unavailable'}

def reload_managed_supervisor_launch_agent(vm_name, idle_evidence=None, remote_port=None):
    script = managed_controller_idle_probe_source() + r'''
import os
import subprocess
import sys
if len(sys.argv) > 1:
    expected = json.loads(sys.argv[2])
    observed = idle_snapshot(int(sys.argv[1]))
    if not observed.get('safe') or observed != expected:
        raise RuntimeError('controller owner, active generation, configuration, or work changed before idle reload')

uid = str(os.getuid())
label = 'ai.aglit.desktop.managed'
domain = f'gui/{uid}'
service = f'{domain}/{label}'
plist_path = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
import time
with open(plist_path, 'rb') as handle:
    expected_program = plistlib.load(handle)['ProgramArguments'][0]
subprocess.run(['launchctl', 'bootout', service], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# bootout acknowledges before an exiting job has actually been removed. Do not
# mistake that old job for a watchdog-loaded replacement after bootstrap fails.
deadline = time.monotonic() + 30
while True:
    loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True)
    if loaded.returncode != 0:
        break
    if time.monotonic() >= deadline:
        raise RuntimeError('previous managed LaunchAgent did not disappear; refusing ambiguous reload')
    time.sleep(0.25)
subprocess.run(['launchctl', 'enable', service], check=True)
result = subprocess.run(['launchctl', 'bootstrap', domain, plist_path], capture_output=True, text=True)
# A watchdog may bootstrap after disappearance. Accept only the configured
# program with a live replacement PID, never an exiting original owner.
deadline = time.monotonic() + 30
while True:
    loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True)
    fields = {}
    if loaded.returncode == 0:
        for line in loaded.stdout.splitlines():
            key, separator, value = line.strip().partition(' = ')
            if separator and key in ('program', 'pid'):
                fields[key] = value
        pid = int(fields.get('pid') or 0)
        if fields.get('program') != expected_program:
            raise RuntimeError('replacement LaunchAgent program does not match reviewed configuration')
        if pid and len(sys.argv) > 1 and pid == expected['controllerPid']:
            raise RuntimeError('bootstrap retained the previous exiting owner')
        if pid:
            try:
                os.kill(pid, 0)
            except PermissionError:
                # EPERM proves the exact launchd-reported PID exists but belongs
                # to another GUI identity. It is not a failed bootstrap.
                pass
            break
    if time.monotonic() >= deadline:
        raise RuntimeError('bootstrap did not establish a verified replacement managed owner')
    time.sleep(0.25)
subprocess.run(['launchctl', 'kickstart', service], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
'''
    script = script.encode('utf-8')
    arguments = [str(remote_port), json.dumps(idle_evidence)] if idle_evidence is not None else []
    supervisor_python(vm_name, arguments, script, timeout=120, allow_tart_fallback=False, preflight_transport=True)

def read_loaded_managed_supervisor_identity(vm_name):
    script = r'''
import hashlib
import json
import os
import subprocess

service = f'gui/{os.getuid()}/ai.aglit.desktop.managed'
loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True, check=True).stdout
program = ''
for line in loaded.splitlines():
    stripped = line.strip()
    if stripped.startswith('program = '):
        program = stripped[len('program = '):]
        break
marker = f'{os.sep}Contents{os.sep}MacOS{os.sep}'
app_path = program.split(marker, 1)[0] if marker in program else ''
if not app_path:
    raise RuntimeError('unable to resolve loaded managed supervisor app path')
for build_path in [
    os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'build-info.json'),
    os.path.join(app_path, 'Contents', 'Resources', 'app', 'dist-electron', 'desktop-app', 'build-info.json'),
]:
    try:
        with open(build_path, 'rb') as handle:
            raw = handle.read()
        parsed = json.loads(raw.decode('utf-8'))
        main_bundle = next(
            (entry for entry in (parsed.get('files') or []) if entry.get('path') == 'electron/main.js'),
            {},
        )
        print(json.dumps({
            'appPath': app_path,
            'supervisorFingerprint': parsed.get('supervisorFingerprint') or main_bundle.get('sha256') or parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
        }))
        raise SystemExit(0)
    except (FileNotFoundError, json.JSONDecodeError):
        continue
raise RuntimeError(f'build-info.json is missing or invalid under {app_path}')
'''.encode('utf-8')
    result = supervisor_python(vm_name, [], script, timeout=10)
    return json.loads(result.stdout.decode('utf-8'))

def verify_managed_supervisor_handoff(vm_name, remote_port, expected_active_id, expected_fingerprint, allow_kickstart=False, allow_generation_recovery=False):
    # A cold Electron supervisor must hydrate the preserved generation, tunnel, and publisher.
    # Keep the identity/continuity gates strict while allowing realistic managed-VM startup time.
    deadline = time.time() + 180
    last_error = None
    last_kickstart_at = 0
    while time.time() < deadline:
        try:
            status = supervisor_status(vm_name, remote_port)
            supervisor = (status or {}).get('supervisor') or {}
            process_status = supervisor.get('process') or {}
            build_info = process_status.get('buildInfo') or {}
            reported_fingerprint = build_info.get('supervisorFingerprint')
            if not reported_fingerprint:
                reported_fingerprint = read_loaded_managed_supervisor_identity(vm_name).get(
                    'supervisorFingerprint'
                )
            active_generation_id = supervisor.get('activeGenerationId')
            active = (supervisor.get('generations') or {}).get(active_generation_id) or {}
            health = active.get('lastHealth') or {}
            if (
                (active_generation_id == expected_active_id or (allow_generation_recovery and bool(active_generation_id)))
                and reported_fingerprint == expected_fingerprint
                and process_status.get('standby') is not True
                and health.get('mainOk') is True
                and health.get('remoteOk') is True
                and (
                    active.get('desktopCaptureReady') is True
                    or skip_desktop_capture_ready_gate
                )
            ):
                return status
            last_error = RuntimeError(
                f'identity/continuity mismatch: pid={process_status.get("pid")}, '
                f'build={reported_fingerprint}, expectedActive={expected_active_id}, '
                f'active={supervisor.get("activeGenerationId")}, '
                f'mainOk={health.get("mainOk")}, remoteOk={health.get("remoteOk")}, '
                f'desktopCaptureReady={active.get("desktopCaptureReady")}'
            )
        except Exception as error:
            last_error = error
            if allow_kickstart and time.time() - last_kickstart_at >= 8:
                tart_shell(
                    vm_name,
                    'launchctl kickstart -k "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1 || true',
                    timeout=10,
                    check=False,
                )
                last_kickstart_at = time.time()
        time.sleep(1)
    raise RuntimeError(f'supervisor handoff verification failed: {last_error}')

def supervisor_supports_safe_promotion(vm_name, remote_port, status=None, canonical_preserved=False):
    if status is None:
        status = supervisor_status(vm_name, remote_port)
    supervisor = (status or {}).get('supervisor') or {}
    capabilities = supervisor.get('capabilities') or {}
    active_id = supervisor.get('activeGenerationId')
    active = (supervisor.get('generations') or {}).get(active_id) or {}
    health = active.get('lastHealth') or {}
    # Continuity v1 promotes a separately staged immutable bundle without committing
    # canonical replacement while a live active generation exists. Recovery v2 remains
    # mandatory for missing-active recovery or any canonical bundle replacement.
    live_immutable_promotion = (
        canonical_preserved
        and bool(active_id)
        and active.get('status') == 'ready'
        and int(active.get('pid') or 0) > 0
        and bool(active.get('appPath'))
        and health.get('ok') is True
        and health.get('mainOk') is True
        and health.get('remoteOk') is True
    )
    return (
        capabilities.get('preservesUnpromotedCandidates') is True
        and capabilities.get('protectsInFlightPromotionFromReaping') is True
        and capabilities.get('durablePromotionState') is True
        and int(capabilities.get('mcpCanaryVerifyTimeoutMs') or 0) >= 120000
        and int(capabilities.get('pinnedMcpSdkConfigVersion') or 0) >= 1
        and int(capabilities.get('stableSdkHttpPublicationVersion') or 0) >= 2
        and int(capabilities.get('managedChromeExtensionReadinessVersion') or 0) >= 2
        and int(capabilities.get('retiredGenerationProfileRetentionVersion') or 0) >= 1
        and int(capabilities.get('activeWorkCutoverContinuityVersion') or 0) >= 1
        and (int(capabilities.get('immutableBundleRecoveryVersion') or 0) >= 2 or live_immutable_promotion)
    )

def reap_supervisor(vm_name, remote_port, force=False):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
force = sys.argv[2] == "1"
body = json.dumps({"force": force}).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/reap",
    data=body,
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=60) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port), '1' if force else '0'], script, timeout=75)
    return json.loads(result.stdout.decode('utf-8'))

def supervisor_safe_for_managed_cutover(vm_name, remote_port):
    script = r'''
import json
import os
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])

def read_json_with_retry(url, timeout=5, wait_seconds=45, headers=None):
    deadline = time.time() + wait_seconds
    last_error = None
    while True:
        try:
            req = urllib.request.Request(url, headers=headers or {})
            from urllib.parse import urlsplit
            control_url = urlsplit(req.full_url)
            if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
                import os
                config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
                with open(config_path, "r", encoding="utf-8") as sdk_config:
                    control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
                if not control_token:
                    raise RuntimeError("SDK credential unavailable; refusing control request")
                req.add_header("x-aglit-sdk-authorization", control_token)
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.loads(response.read().decode())
        except (OSError, urllib.error.URLError, TimeoutError) as error:
            last_error = error
            if time.time() >= deadline:
                raise RuntimeError(f"timed out waiting for {url}: {last_error}") from error
            time.sleep(2)

status = read_json_with_retry(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
supervisor = status.get("supervisor") or {}
active_id = supervisor.get("activeGenerationId")
if not active_id:
    print(json.dumps({"safe": True, "reason": "no-active-generation"}))
    raise SystemExit(0)
generation = (supervisor.get("generations") or {}).get(active_id) or {}
active_main_port = int(generation.get("mainPort") or 0)
if not active_main_port:
    print(json.dumps({
        "safe": False,
        "activeGenerationId": active_id,
        "reason": "active-generation-main-port-unknown",
    }))
    raise SystemExit(0)
config_path = (
    os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH")
    or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH")
    or os.path.join(
        os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser(
            "~/Library/Application Support/Aglit AI/ipc"
        ),
        "sdk-ipc.json",
    )
)
try:
    with open(config_path, "r", encoding="utf-8") as handle:
        sdk_token = str((json.load(handle) or {}).get("token") or "").strip()
except (OSError, ValueError, TypeError) as error:
    raise RuntimeError("active generation SDK credential unavailable; refusing cutover") from error
if not sdk_token:
    raise RuntimeError("active generation SDK credential unavailable; refusing cutover")
drain = read_json_with_retry(
    f"http://127.0.0.1:{active_main_port}/system/deploy/drain-status",
    wait_seconds=15,
    headers={"x-aglit-sdk-authorization": sdk_token},
)
active_provider_invocations = int(drain.get("activeProviderInvocations") or 0)
active_webrtc_sessions = int(drain.get("activeWebRtcSessions") or 0)
active_task_runs = drain.get("activeTaskRuns") or []
unknown_provider_linkages = int(drain.get("unknownProviderLinkages") or 0)
safe = (
    drain.get("success") is True
    and active_provider_invocations == 0
    and active_webrtc_sessions == 0
    and len(active_task_runs) == 0
    and unknown_provider_linkages == 0
)
print(json.dumps({
    "safe": safe,
    "activeGenerationId": active_id,
    "activeMainPort": active_main_port,
    "drain": drain,
    "blockingReasons": [
        reason
        for reason, blocked in (
            ("active-provider-invocations", active_provider_invocations > 0),
            ("active-webrtc-sessions", active_webrtc_sessions > 0),
            ("active-task-runs", len(active_task_runs) > 0),
            ("unknown-provider-linkages", unknown_provider_linkages > 0),
        )
        if blocked
    ],
}))
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port)], script, timeout=15)
    data = json.loads(result.stdout.decode('utf-8'))
    return bool(data.get('safe')), data

def require_supervisor_safe_for_managed_cutover(vm_name, remote_port, action):
    safe, evidence = supervisor_safe_for_managed_cutover(vm_name, remote_port)
    if not safe:
        raise RuntimeError(
            f'refusing {action} while active work is attached: '
            + json.dumps(evidence, sort_keys=True)
        )
    return evidence

def stop_guest_managed_runtime_for_cutover(vm_name, app_path):
    tart_shell(
        vm_name,
        f'''
set +e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
pkill -TERM -f {q(app_path + '/Contents/MacOS/Aglit AI')} >/dev/null 2>&1 || true
pkill -TERM -f '/Applications/.aglit-deploys/backups/Aglit AI-.*\\.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -TERM -f '/Applications/.aglit-deploys/generations/.*/Aglit AI\\.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -TERM -f 'chrome-native-host' >/dev/null 2>&1 || true
sleep 3
''',
        timeout=20,
    )


def wait_for_public_alias_health(device_id, device_name, vm_name, generation_id):
    if skip_desktop_capture_ready_gate:
        print(f'skipping public alias health gate for {device_name} [{vm_name}]')
        return
    external_health_url = f"https://{device_id}-api.aglit.ai/remote-access/api/health"
    deadline = time.time() + max(60, smoke_wait_seconds)
    last_error = ""
    attempt = 0
    while time.time() < deadline:
        attempt += 1
        try:
            result = subprocess.run(
                [
                    "/usr/bin/curl",
                    "-fsS",
                    "--max-time",
                    "15",
                    "-H",
                    "Accept: application/json",
                    external_health_url,
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
            if result.returncode != 0:
                raise RuntimeError(
                    f"curl exit={result.returncode} stderr={result.stderr.strip()[:300]!r}"
                    )
            body = result.stdout
            parsed = json.loads(body)
            upstream = parsed.get("upstreamHealth") if isinstance(parsed.get("upstreamHealth"), dict) else parsed
            runtime = upstream.get("runtime") if isinstance(upstream.get("runtime"), dict) else parsed.get("runtime")
            generation_health = parsed.get("generationHealth") if isinstance(parsed.get("generationHealth"), dict) else None
            status_ok = parsed.get("status") == "ok" and (
                not isinstance(upstream, dict) or upstream.get("status", "ok") == "ok"
            )
            supervisor_ok = (
                parsed.get("server") == "deploy-supervisor"
                and isinstance(generation_health, dict)
                and generation_health.get("remoteOk") is True
            )
            reported_active_generation = parsed.get("activeGenerationId") or (
                upstream.get("activeGenerationId") if isinstance(upstream, dict) else None
            )
            supervisor_generation_ok = (
                reported_active_generation == generation_id
                and isinstance(generation_health, dict)
                and generation_health.get("mainGenerationId") == generation_id
                and generation_health.get("remoteGenerationId") == generation_id
            )
            direct_generation_ok = (
                parsed.get("generationId") == generation_id
                or (
                    isinstance(upstream, dict)
                    and upstream.get("generationId") == generation_id
                )
            )
            reported_device_id = runtime.get("deviceId") if isinstance(runtime, dict) else ""
            device_ok = not reported_device_id or reported_device_id == device_id
            direct_ok = parsed.get("server") != "deploy-supervisor" and status_ok
            if device_ok and (
                (supervisor_ok and supervisor_generation_ok)
                or (direct_ok and direct_generation_ok)
            ):
                print(
                    f'public alias health is ready for {device_name} [{vm_name}] '
                    f'({device_id}) after supervised generation {generation_id}'
                    )
                return
            last_error = f"unexpected health body={body[:300]!r}"
        except Exception as exc:
            last_error = str(exc)
        print(
            f'waiting for public alias health after supervised generation {generation_id} '
            f'for {device_id} (attempt {attempt}): {last_error}',
            file=sys.stderr,
        )
        time.sleep(5)
    raise RuntimeError(
        f'public alias did not become healthy after supervised generation {generation_id} '
        f'for {device_id}: {last_error}'
    )

def recover_unhealthy_supervisor_with_staged_app(vm_name, stage_app, target_app, backup_app, remote_port):
    # The candidate is already signed, prewarmed, and staged atomically. Recovery
    # must not depend on transient runtime activity or controller bookkeeping.
    install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app)
    set_managed_supervisor_app_path(vm_name, target_app)
    reload_managed_supervisor_launch_agent(vm_name)


def install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(backup_app)}
/usr/bin/python3 - {q(stage_app)} {q(target_app)} {q(backup_app)} <<'AGLIT_ATOMIC_SWAP_PY'
import ctypes
import os
import sys

stage_app, target_app, backup_app = sys.argv[1:4]
if not os.path.isdir(stage_app):
    raise RuntimeError(f'managed deploy stage is missing: {stage_app}')
if not os.path.isdir(target_app):
    os.replace(stage_app, target_app)
    raise SystemExit(0)

AT_FDCWD = -2
RENAME_SWAP = 0x00000002
libc = ctypes.CDLL(None, use_errno=True)
renameatx_np = libc.renameatx_np
renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameatx_np.restype = ctypes.c_int
if renameatx_np(
    AT_FDCWD,
    os.fsencode(stage_app),
    AT_FDCWD,
    os.fsencode(target_app),
    RENAME_SWAP,
) != 0:
    error_number = ctypes.get_errno()
    raise OSError(error_number, os.strerror(error_number), stage_app, target_app)
os.replace(stage_app, backup_app)
AGLIT_ATOMIC_SWAP_PY
''',
        timeout=600,
    )

def restore_supervised_canonical_app(vm_name, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
if [ -d {q(backup_app)} ]; then
  /usr/bin/python3 - {q(target_app)} {q(backup_app)} <<'AGLIT_ATOMIC_SWAP_PY'
import ctypes
import os
import shutil
import sys

target_app, backup_app = sys.argv[1:3]
AT_FDCWD = -2
RENAME_SWAP = 0x00000002
libc = ctypes.CDLL(None, use_errno=True)
renameatx_np = libc.renameatx_np
renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameatx_np.restype = ctypes.c_int
if renameatx_np(
    AT_FDCWD,
    os.fsencode(target_app),
    AT_FDCWD,
    os.fsencode(backup_app),
    RENAME_SWAP,
) != 0:
    error_number = ctypes.get_errno()
    raise OSError(error_number, os.strerror(error_number), target_app, backup_app)
shutil.rmtree(backup_app)
AGLIT_ATOMIC_SWAP_PY
fi
''',
        timeout=600,
    )

def finalize_supervised_canonical_app(vm_name, stage_dir, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
echo "Preserving supervised deploy stage until a later cache prune: {q(stage_dir)}"
if [ -d {q(backup_app)} ]; then
  echo "Removing previous managed app backup after supervised promotion: {q(backup_app)}"
  rm -rf {q(backup_app)}
fi
find /Applications -maxdepth 1 -type d \\( \\
  -name 'Aglit AI.app.backup*' -o \\
  -name 'Aglit AI.app.prev*' -o \\
  -name 'Aglit AI.app.broken*' -o \\
  -name 'Aglit AI.app.failed*' \\
\\) -exec rm -rf {{}} + 2>/dev/null || true
''',
        timeout=30,
    )

def refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(vm_name, generation_app_path, target_app, backup_app):
    if not generation_app_path or os.path.normpath(generation_app_path) == os.path.normpath(target_app):
        return
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
target_app={q(target_app)}
generation_app_path={q(generation_app_path)}
backup_app={q(backup_app)}
expected_program="$target_app/Contents/MacOS/Aglit AI"
current_program="$(launchctl print "gui/$uid/$label" 2>/dev/null | /usr/bin/sed -n 's/^\\s*program = //p' | /usr/bin/head -1 || true)"
target_build_info="$target_app/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
generation_build_info="$generation_app_path/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
case "$current_program" in
  "$expected_program")
    echo "Deferring canonical app refresh because the managed LaunchAgent is currently running from the canonical app path."
    exit 0
    ;;
esac
if [ ! -d "$generation_app_path" ]; then
  echo "Cannot refresh canonical app; promoted generation app is missing: $generation_app_path" >&2
  exit 0
fi
tmp_app="$target_app.refreshing-$$"
rm -rf "$tmp_app" "$backup_app"
/usr/bin/ditto "$generation_app_path" "$tmp_app"
if [ -d "$target_app" ]; then
  mv "$target_app" "$backup_app"
fi
mv "$tmp_app" "$target_app"
echo "Refreshed canonical managed app from promoted generation because supervisor program/build was stale: ${{current_program:-<unknown>}}"
''',
        timeout=120,
    )

def seed_remote_access_device(vm_name, device_id, device_name, require_two_factor):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name, '1' if require_two_factor else '0'],
        system_settings_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
    )

def seed_managed_trusted_apps(vm_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        trusted_apps_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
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
import socket
import subprocess

known_ids = ["bbobmchijgohbkajmidhccpdgmdfinno", "eachkimkigjndnpfnaonddkfhpmahpkf", "iofbnhmcehcinljmjnjgmneadmpjchag"]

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

extension_ids = sorted(set(known_ids))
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
/usr/bin/python3 "$tmp_script" || echo "Skipping Chrome file URL policy install; policy maintenance is non-fatal" >&2
rm -f "$tmp_script"
''',
        timeout=20,
    )

def verify_guest_model_gateway(vm_name):
    # Run before touching serving runtime/configuration. Liveness is not readiness:
    # candidate reverse tunnels must never become production model dependencies.
    script = b'''
import ipaddress
import json
import os
import urllib.parse
import urllib.request

config = os.path.expanduser('~/.aglit-ai/codex-proxy.env')
if not os.path.isfile(config):
    # Demo runtimes use the authenticated Aglit provider directly, without this signer.
    # Their runtime readiness gates still apply; do not invent a second proxy dependency.
    print(json.dumps({'signerGateApplicable': False, 'reason': 'no_standalone_signer'}))
    raise SystemExit(0)
with urllib.request.urlopen('http://127.0.0.1:49281/health', timeout=10) as response:
    health = json.load(response)
target = urllib.parse.urlsplit(health.get('targetBaseUrl') or '')
host = (target.hostname or '').lower().rstrip('.')
try:
    ipaddress.ip_address(host)
    numeric_host = True
except ValueError:
    numeric_host = False
if (target.scheme != 'https' or not host or numeric_host or target.username or target.password
        or target.port not in (None, 443) or target.path not in ('', '/') or target.query or target.fragment
        or '.' not in host or host.endswith(('.localhost', '.local', '.internal', '.test', '.invalid', '.dev', '.trycloudflare.com'))):
    raise RuntimeError('Production model gateway must be durable HTTPS DNS, not a candidate/local tunnel; refusing rollout')
# Check the effective loaded POST route without spending model quota. The local
# signer rewrites this to the authenticated public /api/models/v1/preflight route.
request = urllib.request.Request('http://127.0.0.1:49281/backend-api/codex/preflight',
    data=b'{}', headers={'Content-Type': 'application/json',
        'User-Agent': 'aglit-managed-readiness/1.0'})
with urllib.request.urlopen(request, timeout=15) as response:
    if (response.status != 204 or
            response.headers.get('x-aglit-model-gateway-preflight') != 'ready'):
        raise RuntimeError('Model gateway POST preflight failed; refusing rollout')
print(json.dumps({'modelGatewayReady': True, 'gatewayHost': host, 'preflight': True}))
'''
    tart_python(vm_name, [], script, timeout=75)

def configure_guest_demo_model_provider(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    script_b64 = guest.get('demoModelProviderScriptBase64')
    if not script_b64:
        raise RuntimeError('Demo model-provider setup is missing; refusing rollout')
    tart_python(vm_name, [], base64.b64decode(script_b64), timeout=60)

def verify_guest_demo_isolation(vm_name, guest, app_path=None, replacement_preflight=False):
    if guest.get('sourceAccess') != 'demo-only':
        return
    script_b64 = guest.get('demoIsolationScriptBase64')
    if not script_b64:
        raise RuntimeError('Demo isolation audit is missing; refusing rollout')
    args = [app_path] if app_path else []
    if replacement_preflight:
        if guest.get('demoCleanReplacementVerified') is not True:
            raise RuntimeError('Demo migration requires a locally audited full signed replacement')
        args.append('--clean-replacement-preflight')
    result = tart_python(vm_name, args, base64.b64decode(script_b64), timeout=90)
    if replacement_preflight:
        guest['demoSourceRemediationRequired'] = json.loads(result.stdout.decode('utf-8')).get('cleanReplacementRequired') is True

def complete_guest_demo_replacement(vm_name, guest, generation_app_path, generation_id, backup_app, canonical_replaced=False):
    if guest.get('sourceAccess') != 'demo-only':
        return
    verify_guest_demo_isolation(vm_name, guest, generation_app_path)
    if guest.get('demoSourceRemediationRequired') and not canonical_replaced:
        if not allow_active_webrtc_promotion:
            raise RuntimeError('Demo source remediation needs the existing explicit supervisor maintenance handoff')
        port = int(guest.get('supervisorPort') or 49118)
        handoff = preflight_managed_supervisor_handoff(vm_name, generation_app_path, port, generation_id)
        fingerprint = (handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
        # The replacement generation is already healthy. Move the controller through
        # the existing verified handoff before refreshing its old canonical bundle.
        set_managed_supervisor_app_path(vm_name, generation_app_path)
        require_supervisor_safe_for_managed_cutover(
            vm_name, port, 'demo replacement supervisor restart'
        )
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
        refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(
            vm_name, generation_app_path, target_app, backup_app
        )
        verify_guest_demo_isolation(vm_name, guest, target_app)
        set_managed_supervisor_app_path(vm_name, target_app)
        require_supervisor_safe_for_managed_cutover(
            vm_name, port, 'canonical supervisor restart'
        )
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
    verify_guest_demo_isolation(vm_name, guest, target_app)


def prune_guest_demo_source_bundles(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    try:
        tart_python(vm_name, [
            '--deploy-root', deploy_root, '--apply', '--keep', '1', '--min-age-seconds', '60',
            '--demo-source-audit-base64', guest['demoIsolationScriptBase64'],
        ], base64.b64decode(managed_macos_retention_script_b64), timeout=180)
        verify_guest_demo_isolation(vm_name, guest, target_app)
    except Exception as exc:
        # Keep the newly verified runtime serving. Source cleanup may not delete
        # bundles still held by a provider, native bridge, or persisted session.
        raise SystemExit('Demo isolation pending: protected old source bundles remain; clean runtime preserved') from exc

def seed_guest_device_identity(vm_name, guest):
    identity = guest.get('deviceIdentity') or {}
    private_key_b64 = identity.get('privateKeyBase64') or ''
    if not private_key_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        device_identity_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64': private_key_b64},
    )

def seed_guest_signing_keychain(vm_name, guest):
    keychain_b64 = guest.get('signingKeychainBase64') or ''
    if not keychain_b64:
        return
    script_b64 = guest.get('signingKeychainSeedScriptBase64') or ''
    if not script_b64:
        raise RuntimeError('Managed signing bootstrap helper is missing')
    tart_python(
        vm_name,
        [sign_identity],
        base64.b64decode(script_b64),
        timeout=60,
        secret_env={
            'AGLIT_MANAGED_SIGNING_KEYCHAIN_B64': keychain_b64,
            'AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD': guest.get('signingKeychainPassword') or 'admin',
        },
    )

def seed_guest_managed_accounts(vm_name, guest):
    accounts_b64 = guest.get('accountCredentialsBase64') or ''
    if not accounts_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    device_id = guest.get('deviceId') or ''
    tart_python(
        vm_name,
        [app_support_name, device_id],
        managed_account_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64': accounts_b64},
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
    last_error = None
    for attempt in range(1, 4):
        try:
            tart_shell(vm_name, f'test -d {q(target_app)}', timeout=15)
            return True
        except Exception as exc:
            last_error = exc
            if attempt < 3:
                time.sleep(2)
    try:
        run(
            [tart, 'exec', vm_name, '/bin/sh', '-lc', f'test -d {q(target_app)}'],
            timeout=15,
        )
        print(
            f'direct guest baseline probe failed for {vm_name}; verified the canonical app '
            'through a read-only Tart fallback',
            file=sys.stderr,
        )
        return True
    except Exception as fallback_error:
        print(
            f'canonical app baseline probe failed for {vm_name} after 3 direct attempts '
            f'and a read-only Tart fallback: direct={last_error}; tart={fallback_error}',
            file=sys.stderr,
        )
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
    launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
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

def guest_model_proxy_env(vm_name):
    target = next((guest for guest in guest_targets if guest.get('vmName') == vm_name), None)
    demo_only = target is None or target.get('sourceAccess') == 'demo-only'
    return {
        key: '' if demo_only else os.environ.get(key, '').strip()
        for key in ('AGLIT_PROXY_DUMMY_TOKEN', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL')
    }

def install_guest_managed_launch_agent(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, preserve_running_supervisor=False):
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
IFS= read -r managed_secret_env_b64
managed_secret_exports="$(MANAGED_SECRET_ENV_B64="$managed_secret_env_b64" python3 -c 'import base64,json,os,shlex; values=json.loads(base64.b64decode(os.environ["MANAGED_SECRET_ENV_B64"])); [print("export %s=%s" % (key, shlex.quote(str(value)))) for key,value in values.items()]')"
eval "$managed_secret_exports"
unset managed_secret_env_b64 managed_secret_exports MANAGED_SECRET_ENV_B64
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
audio_label="ai.aglit.desktop.audio-output-guard"
audio_plist="$HOME/Library/LaunchAgents/$audio_label.plist"
launchctl bootout "gui/$uid/$audio_label" >/dev/null 2>&1 || true
rm -f "$audio_plist" "$HOME/Library/Application Support/Aglit AI/managed-audio-output-guard.sh"
watchdog_label="ai.aglit.desktop.managed-supervisor-watchdog"
watchdog_script="$HOME/Library/Application Support/Aglit AI/managed-supervisor-watchdog.sh"
watchdog_plist="$HOME/Library/LaunchAgents/$watchdog_label.plist"
cat > "$watchdog_script" <<'WATCHDOG'
#!/bin/zsh
set +e
label="ai.aglit.desktop.managed"
uid="$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
log_file="$HOME/Library/Logs/Aglit AI/managed-supervisor-watchdog.log"
mkdir -p "$(dirname "$log_file")"
audit() {{
  printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >> "$log_file"
}}
if [ ! -f "$plist" ]; then
  audit "managed plist missing; cannot recover supervisor"
  exit 0
fi
if launchctl print-disabled "gui/$uid" 2>/dev/null | /usr/bin/grep -E "\"$label\" => (true|disabled)" >/dev/null 2>&1; then
  audit "managed LaunchAgent intentionally disabled; preserving pause"
  exit 0
fi
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  audit "managed LaunchAgent not loaded; bootstrapping"
  launchctl bootstrap "gui/$uid" "$plist" >> "$log_file" 2>&1 ||
    launchctl load -w "$plist" >> "$log_file" 2>&1 ||
    true
fi
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  audit "managed LaunchAgent still unavailable after bootstrap attempt"
  exit 0
fi
# Launchd owns process lifecycle through KeepAlive. Once the managed service is
# loaded, the watchdog must not infer application health or restart a running
# desktop from HTTP latency; doing so tears down healthy tunnels and streams.
WATCHDOG
chmod 755 "$watchdog_script"
cat > "$watchdog_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$watchdog_label</string>
  <key>ProgramArguments</key>
  <array><string>$watchdog_script</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$log_dir/managed-supervisor-watchdog.out.log</string>
  <key>StandardErrorPath</key><string>$log_dir/managed-supervisor-watchdog.err.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$uid/$watchdog_label" >/dev/null 2>&1 || true
launchctl enable "gui/$uid/$watchdog_label" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$uid" "$watchdog_plist" || launchctl load -w "$watchdog_plist" || true
# RunAtLoad starts the watchdog during bootstrap. Do not synchronously kickstart it
# here: the watchdog may kickstart the managed supervisor, which can deadlock the
# deploy handoff while this bootstrap shell is still waiting for it to return.
AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_MANAGED_REQUIRE_TWO_FACTOR={q('1' if require_two_factor else '0')} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY="$AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY" AGLIT_CLOUDFLARE_TURN_KEY_ID="$AGLIT_CLOUDFLARE_TURN_KEY_ID" AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN="$AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN" AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_WEBRTC_MEDIA_FANOUT={q(os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

def normalize_managed_app_path(value):
    normalized = os.path.normpath(value)
    staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
    canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
    if staged_marker in normalized and normalized.endswith('Aglit AI.app'):
        return canonical_app
    return value

requested_app_path = os.environ['AGLIT_MANAGED_APP_PATH']
app_path = normalize_managed_app_path(requested_app_path)
device_id = os.environ['AGLIT_MANAGED_DEVICE_ID']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
managed_require_two_factor = os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0').strip() or '0'
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
managed_workspace_ids = os.environ['AGLIT_MANAGED_WORKSPACE_IDS']
cloudflare_turn_key_id = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', '').strip()
cloudflare_turn_key_api_token = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', '').strip()
cloudflare_turn_ttl_seconds = os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', '').strip()
webrtc_media_fanout = os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', '').strip()
cloudflare_stream_webrtc_publish_url = os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', '').strip()
cloudflare_stream_webrtc_playback_url = os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', '').strip()
proxy_dummy_token = os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', '').strip()
local_model_proxy_base_url = os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', '').strip()
remote_worker_identity_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(requested_app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--aglit-runtime-supervisor',
    ],
    'WorkingDirectory': os.path.expanduser('~'),
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    # Normal priority is inherited by tools, shells, and dev servers; never boost the whole tree.
    'Nice': int(os.environ.get('AGLIT_MANAGED_APP_NICE', '0') or '0'),
    'EnvironmentVariables': {{
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': managed_require_two_factor,
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_MANAGED_APP_RENICE': os.environ.get('AGLIT_MANAGED_APP_RENICE', '1'),
        'AGLIT_MANAGED_APP_NICE': os.environ.get('AGLIT_MANAGED_APP_NICE', '0'),
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
        'AGLIT_SDK_XPC_ONLY': '0',
        'PYTHONDONTWRITEBYTECODE': '1',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
        'AGLIT_MANAGED_DEVICE_ID': device_id,
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
            'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
            os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
        ),
        'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': remote_worker_identity_public_key,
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
if webrtc_media_fanout:
    payload['EnvironmentVariables']['AGLIT_WEBRTC_MEDIA_FANOUT'] = webrtc_media_fanout
if cloudflare_stream_webrtc_publish_url:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL'] = cloudflare_stream_webrtc_publish_url
if cloudflare_stream_webrtc_playback_url:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL'] = cloudflare_stream_webrtc_playback_url
if proxy_dummy_token:
    payload['EnvironmentVariables']['AGLIT_PROXY_DUMMY_TOKEN'] = proxy_dummy_token
if local_model_proxy_base_url:
    payload['EnvironmentVariables']['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'] = local_model_proxy_base_url
# Replacing the launch configuration must preserve an explicit scheduler pause.
if os.path.isfile(plist_path):
    with open(plist_path, 'rb') as handle:
        previous_environment = plistlib.load(handle).get('EnvironmentVariables') or {{}}
    for pause_setting in ('AGLIT_DISABLE_TASK_SCHEDULER', 'AGLIT_DISABLE_TASK_RESUMPTION', 'AGLIT_DISABLE_EVALUATION_PUBLISHER', 'AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT'):
        if previous_environment.get(pause_setting) in ('0', '1'):
            payload['EnvironmentVariables'][pause_setting] = previous_environment[pause_setting]
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
if [ {q('1' if preserve_running_supervisor else '0')} = "1" ]; then
  exit 0
fi
	managed_app_path={q(app_path)}
	# Do not mutate macOS TCC.db during deploy. Privacy grants must come from the managed VM image or an approved MDM/PPPC profile.
for key in \
  SERVER_PORT \
  REMOTE_ACCESS_SERVER_PORT \
  REMOTE_CHAT_PORT \
  REMOTE_WEBHOOK_PORT \
  ELECTRON_BRIDGE_PORT \
  AGLIT_ALLOW_MULTIPLE_INSTANCES \
  AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT \
  AGLIT_USER_DATA_PATH \
  AGLIT_ELECTRON_USER_DATA_PATH
do
  launchctl unsetenv "$key" >/dev/null 2>&1 || true
done
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
prioritize_managed_app() {{
  if [ "${{AGLIT_MANAGED_APP_RENICE:-1}}" != "1" ]; then
    return 0
  fi
  target_nice="${{AGLIT_MANAGED_APP_NICE:-0}}"
  {{
    pgrep -f "$managed_app_path/Contents/" 2>/dev/null || true
    pgrep -f "screen-capture-helper" 2>/dev/null || true
  }} | sort -u | while IFS= read -r app_pid; do
    [ -n "$app_pid" ] || continue
    taskpolicy -B -p "$app_pid" >/dev/null 2>&1 || true
    if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo -n renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
        echo "Unable to set Aglit AI priority for pid $app_pid" >&2
    else
      renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
        echo "Unable to set Aglit AI priority for pid $app_pid; sudo is unavailable" >&2
    fi
  done
}}
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if launch_agent_ready; then
    prioritize_managed_app
    exit 0
  fi
  bootstrap_status=0
  launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
  bootstrap_output="$(launchctl bootstrap "gui/$uid" "$plist_path" 2>&1)" || bootstrap_status="$?"
  if [ "${{bootstrap_status:-0}}" != "0" ]; then
    printf '%s\n' "$bootstrap_output" >&2
    launchctl load -w "$plist_path" >/dev/null 2>&1 || true
  fi
  launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do
    if launch_agent_ready; then
      prioritize_managed_app
      exit 0
    fi
    sleep 0.5
  done
done
launchctl print "gui/$uid/$label" >/dev/null
prioritize_managed_app
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        input_bytes=managed_secret_preamble_bytes(),
        timeout=40,
    )
    if not preserve_running_supervisor:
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
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED',
        'AGLIT_MANAGED_WORKSPACE_IDS',
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT',
        'AGLIT_USER_DATA_PATH',
        'AGLIT_PUBLIC_API_BASE_URL',
        'AGLIT_PROXY_DUMMY_TOKEN',
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT',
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0'),
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        # A packaged managed app must never inherit a local-dev URL from the
        # user's launchd environment.
        'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', ''),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get(
            'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
            '',
        ),
        **{str(key): str(value) for key, value in env_overrides.items()},
        **guest_model_proxy_env(vm_name),
    }
    env_lines = '\n'.join(f'launchctl setenv {q(key)} {q(value)}' for key, value in env.items())
    export_lines = '\n'.join(f'export {key}={q(value)}' for key, value in env.items())
    executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
    tart_shell(
        vm_name,
        f'''
set -e
{env_lines}
{export_lines}
if [ ! -x {q(executable_path)} ]; then
  echo "Aglit executable is missing or not executable: {executable_path}" >&2
  exit 1
fi
guest_home="$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory 2>/dev/null | awk '{{print $2}}')"
if [ -n "$guest_home" ] && [ -d "$guest_home" ]; then
  export HOME="$guest_home"
  export AGLIT_USER_DATA_PATH="$HOME/Library/Application Support/Aglit AI"
  launchctl setenv AGLIT_USER_DATA_PATH "$AGLIT_USER_DATA_PATH"
  cd "$guest_home"
fi
nohup {q(executable_path)} > /tmp/aglit-managed-open.log 2>&1 &
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app, require_two_factor=False):
    fallback_stage_app = os.path.join(stage_dir, 'Aglit AI.app')
    rollback_command = f'''
set -e
pkill -f 'Aglit AI' || true
pkill -f 'chrome-native-host' || true
pkill -f 'screen-capture-helper' || true
if [ -d {q(backup_app)} ]; then
  rm -rf {q(target_app)}
  mv {q(backup_app)} {q(target_app)}
elif [ ! -d {q(target_app)} ] && \
  [ -x {q(os.path.join(fallback_stage_app, 'Contents', 'MacOS', 'Aglit AI'))} ] && \
  [ -f {q(os.path.join(fallback_stage_app, 'Contents', 'Resources', 'app', 'dist', 'index.html'))} ] && \
  [ -x {q(os.path.join(fallback_stage_app, 'Contents', 'Frameworks', 'Aglit AI Helper (Renderer).app', 'Contents', 'MacOS', 'Aglit AI Helper (Renderer)'))} ]; then
  mv {q(fallback_stage_app)} {q(target_app)}
fi
rm -rf {q(stage_dir)}
if [ -d {q(target_app)} ]; then
  uid="$(id -u)"
  label="ai.aglit.desktop.managed"
  plist="$HOME/Library/LaunchAgents/$label.plist"
  launchctl setenv AGLIT_SDK_XPC_ONLY 0
  launchctl setenv AGLIT_MANAGED_DEVICE 1
  launchctl setenv AGLIT_MANAGED_REQUIRE_TWO_FACTOR {q('1' if require_two_factor else '0')}
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 0
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  launchctl setenv AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT 0
  launchctl setenv AGLIT_MANAGED_GENERATION_NICE {q(os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0')}
  launchctl setenv AGLIT_MANAGED_APP_RENICE {q(os.environ.get('AGLIT_MANAGED_APP_RENICE', '1'))}
  launchctl setenv AGLIT_MANAGED_APP_NICE {q(os.environ.get('AGLIT_MANAGED_APP_NICE', '0'))}
  launchctl setenv AGLIT_SKIP_STARTUP_RUNTIME_ENSURE 1
  launchctl setenv AGLIT_PUBLIC_API_BASE_URL https://console.aglit.ai
  launchctl setenv AGLIT_PROXY_DUMMY_TOKEN {q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])}
  launchctl setenv AGLIT_LOCAL_MODEL_PROXY_BASE_URL {q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])}
  if [ -f "$plist" ]; then
    launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  else
    echo "Managed LaunchAgent plist is missing after rollback; refusing to launch unmanaged app with open -na." >&2
  fi
  if [ "${{AGLIT_MANAGED_APP_RENICE:-1}}" = "1" ]; then
    target_nice="${{AGLIT_MANAGED_APP_NICE:-0}}"
    {{
      pgrep -f {q(target_app + '/Contents/')} 2>/dev/null || true
      pgrep -f "screen-capture-helper" 2>/dev/null || true
    }} | sort -u | while IFS= read -r app_pid; do
      [ -n "$app_pid" ] || continue
      taskpolicy -B -p "$app_pid" >/dev/null 2>&1 || true
      if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
        sudo -n renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
          echo "Unable to set Aglit AI priority for pid $app_pid" >&2
      else
        renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
          echo "Unable to set Aglit AI priority for pid $app_pid; sudo is unavailable" >&2
      fi
    done
  fi
fi
'''
    try:
        tart_shell(vm_name, rollback_command, timeout=30)
    except Exception:
        return

def recover_guest_managed_launch_agent(vm_name, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, supervisor_port):
    try:
        if supervisor_available(vm_name, supervisor_port, wait_seconds=2):
            print(
                f'preserving healthy managed supervisor after failed deploy for {device_name} [{vm_name}]'
            )
            return
        if not guest_target_app_exists(vm_name, target_app):
            print(
                f'cannot recover managed LaunchAgent for {device_name} [{vm_name}]: canonical app is missing',
                file=sys.stderr,
            )
            return
        install_guest_managed_launch_agent(
            vm_name,
            target_app,
            device_id,
            device_name,
            require_two_factor,
            email_task_triggers_enabled,
            managed_workspace_ids,
        )
        if not supervisor_available(vm_name, supervisor_port, wait_seconds=60):
            print(
                f'managed LaunchAgent recovery did not expose supervisor for {device_name} [{vm_name}]',
                file=sys.stderr,
            )
    except Exception as recovery_exc:
        print(
            f'managed LaunchAgent recovery failed for {device_name} [{vm_name}]: {recovery_exc}',
            file=sys.stderr,
        )

if delta_js_only:
    for guest in guest_targets:
        ensure_vm_running(guest['vmName'])
        ensure_vm_launcher_display(guest['vmName'])
        ensure_vm_display(guest['vmName'])
        if not skip_desktop_capture_ready_gate:
            ensure_guest_display_capture_ready(guest['vmName'])
        if not guest_target_app_exists(guest['vmName'], target_app):
            if delta_unpacked_runtime_only:
                raise RuntimeError(
                    'managed macOS runtime-only deploy requires an existing canonical app '
                    'baseline; refusing to build an unsafe full-bundle fallback from a runtime delta'
                )
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break

build_http_payload()
http_server, http_port = start_http_payload_server()

active_guest_locks = set()

def stop_if_ssh_parent_disappears():
    while True:
        time.sleep(1)
        if os.getppid() == 1:
            os.kill(os.getpid(), signal.SIGTERM)
            return

def terminate_for_disconnect(_signum, _frame):
    raise SystemExit('managed deploy transport disconnected')

signal.signal(signal.SIGTERM, terminate_for_disconnect)
threading.Thread(target=stop_if_ssh_parent_disappears, daemon=True).start()

results = []
try:
    for guest in guest_targets:
        vm_name = guest['vmName']
        device_id = guest['deviceId']
        device_name = guest['deviceName']
        require_two_factor = bool(guest.get('requireAnywhereAccessTwoFactor'))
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
        supervisor_bootstrap_verified = False
        supervisor_recovery_required = False
        missing_active_recovery_base = False
        guest_lock_acquired = False
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        ensure_vm_launcher_display(vm_name)
        ensure_vm_display(vm_name)
        if not skip_desktop_capture_ready_gate:
            ensure_guest_display_capture_ready(vm_name)
        try:
            acquire_guest_deploy_lock(vm_name, slug, device_name)
            guest_lock_acquired = True
            active_guest_locks.add((vm_name, slug))
            verify_guest_model_gateway(vm_name)
            seed_remote_access_device(vm_name, device_id, device_name, require_two_factor)
            verify_guest_demo_isolation(vm_name, guest, replacement_preflight=True)
            configure_guest_demo_model_provider(vm_name, guest)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_guest_signing_keychain(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            if guest.get('sourceAccess') != 'demo-only':
                remove_guest_duplicate_apps(vm_name, target_app)
            target_exists = guest_target_app_exists(vm_name, target_app)
            if target_exists:
                supervisor_recovery_required = skip_desktop_capture_ready_gate or not ensure_guest_managed_supervisor_preflight(
                    vm_name,
                    target_app,
                    supervisor_port,
                    device_id,
                    device_name,
                    require_two_factor,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
                )
            if delta_unpacked_runtime_only and not target_exists:
                raise RuntimeError(
                    'canonical app disappeared after runtime-only preflight; refusing to stage '
                    'an incomplete full-bundle fallback from the runtime delta'
                )
            if delta_js_only and not target_exists:
                print('canonical app is missing; falling back to full bundle install path')
                if not os.path.exists(http_archive_path):
                    run(
                        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
                        timeout=60 * 60,
                    )
                use_asar_patch = False
            else:
                missing_active_recovery_base = False
                try:
                    if guest.get('sourceAccess') != 'demo-only':
                        prune_guest_deploy_cache(vm_name, stage_dir)
                except Exception as exc:
                    print(f'warning: guest deploy cache prune failed; continuing rollout: {exc}')
                free_kib = guest_free_kib(vm_name)
                use_asar_patch = delta_js_only or delta_unpacked_runtime_only
                required_free_kib = (
                    guest_runtime_delta_min_free_kib
                    if delta_unpacked_runtime_only
                    else guest_full_bundle_min_free_kib
                )
                if free_kib < required_free_kib:
                    print(
                        f'guest free space remains low after transient cache pruning '
                        f'({free_kib} KiB available); reclaiming unused generations before staging'
                    )
                    try:
                        reclaim_guest_generations_for_space(vm_name)
                    except Exception as reclaim_exc:
                        print(
                            f'warning: generation reclaim failed; continuing with current free space: {reclaim_exc}'
                        )
                    free_kib = guest_free_kib(vm_name)
                if free_kib < required_free_kib:
                    raise RuntimeError(
                        f'guest free space is too low for an isolated managed rollout '
                        f'({free_kib} KiB available; {required_free_kib} KiB required); '
                        'preserving the serving generation and refusing to create a candidate stage'
                    )
            if use_asar_patch:
                print('cloning the canonical guest app and applying the runtime delta to an isolated stage')
            # sync_host_app_to_guest owns the APFS clone-and-patch implementation for runtime
            # deltas. Keep the shared isolated-stage/promotion block enabled; bypassing it turns
            # a runtime-only rollout into a no-op that never creates a candidate generation.
            use_asar_patch = False
            if not use_asar_patch:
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
                try:
                    delta_base_app_path = target_app
                    if delta_unpacked_runtime_only:
                        if supervisor_recovery_required:
                            missing_active_recovery_base = True
                            print(
                                'basing runtime delta recovery on the canonical signed app because '
                                'the supervisor has no healthy active generation'
                            )
                        else:
                            base_status = supervisor_status(vm_name, supervisor_port) or {}
                            base_supervisor = base_status.get('supervisor') or base_status
                            base_active_id = base_supervisor.get('activeGenerationId')
                            base_active = (
                                (base_supervisor.get('generations') or {}).get(base_active_id) or {}
                            )
                            candidate_base_path = base_active.get('appPath')
                            candidate_base_label = base_active_id
                            if not candidate_base_path and not base_active_id:
                                supervisor_process = base_supervisor.get('process') or {}
                                supervisor_app_path = supervisor_process.get('appPath')
                                if (
                                    isinstance(supervisor_app_path, str)
                                    and '/.aglit-deploys/generations/' in supervisor_app_path
                                ):
                                    candidate_base_path = supervisor_app_path
                                    candidate_base_label = 'live immutable supervisor bundle'
                                    missing_active_recovery_base = True
                            if (
                                not candidate_base_path
                                or (
                                    base_active_id
                                    and base_active.get('status') not in ('ready', 'draining')
                                )
                            ):
                                raise RuntimeError(
                                    'runtime delta requires the supervisor active generation as its '
                                    f'base; status did not provide a ready immutable app path '
                                    f'(activeGenerationId={base_active_id!r})'
                                )
                            if not guest_path_exists(vm_name, candidate_base_path):
                                raise RuntimeError(
                                    'runtime delta active-generation base is missing from the guest: '
                                    f'{candidate_base_path}'
                                )
                            delta_base_app_path = candidate_base_path
                            print(
                                'basing runtime delta on active immutable generation '
                                f'{candidate_base_label} instead of stale canonical app'
                            )
                    sync_host_app_to_guest(
                        vm_name,
                        stage_dir,
                        http_port,
                        delta_base_app_path=delta_base_app_path,
                    )
                except Exception as sync_exc:
                    if delta_unpacked_runtime_only:
                        raise
                    print(
                        f'guest HTTP payload fetch failed for {device_name} [{vm_name}]; '
                        f'retrying with tart stdin tar stream: {sync_exc}',
                        file=sys.stderr,
                    )
                    stream_host_app_to_guest(vm_name, stage_dir)
                if sign_staged_app:
                    tart_shell(
                        vm_name,
                        # The runtime delta only changes sealed Resources in an APFS clone of
                        # the already Developer-ID-signed canonical app. Re-sign the outer
                        # bundle seal while preserving the valid nested framework/helper
                        # signatures; --deep here recursively re-signed the whole Electron
                        # bundle and could saturate a managed guest for many minutes.
                        f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
# Signing is I/O-bound and must finish inside the bounded SSH operation. Darwin background I/O
# can reduce hashing of the multi-gigabyte app bundle to a few megabytes per minute, exhausting the
# timeout while the live runtime remains healthy. Keep CPU priority low, but use normal I/O policy.
find {q(os.path.join(stage_app, 'Contents', 'MacOS'))} -mindepth 1 -maxdepth 1 ! -name 'Aglit AI' -exec rm -rf {{}} +
# libvips delta replacement keeps rollback material beside Contents/Frameworks.
# That sibling is not a valid app-bundle subcomponent and must never reach
# codesign or canonical promotion.
find {q(os.path.join(stage_app, 'Contents'))} -mindepth 1 -maxdepth 1 -type d -name 'Frameworks.libvips-bak-*' -exec rm -rf {{}} +
signing_keychain="$HOME/Library/Keychains/aglit-signing.keychain-db"
entitlements_file="$(mktemp /tmp/aglit-managed-entitlements.XXXXXX)"
trap 'rm -f "$entitlements_file"' EXIT
if [ -f "$signing_keychain" ]; then
  security unlock-keychain -p "${{AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD:-admin}}" "$signing_keychain"
  if codesign -d --entitlements :- {q(stage_app)} > "$entitlements_file" 2>/dev/null && plutil -lint "$entitlements_file" >/dev/null 2>&1; then
    codesign --force --keychain "$signing_keychain" --entitlements "$entitlements_file" --sign {q(sign_identity)} {q(stage_app)}
  else
    codesign --force --keychain "$signing_keychain" --sign {q(sign_identity)} {q(stage_app)}
  fi
else
  if codesign -d --entitlements :- {q(stage_app)} > "$entitlements_file" 2>/dev/null && plutil -lint "$entitlements_file" >/dev/null 2>&1; then
    codesign --force --entitlements "$entitlements_file" --sign {q(sign_identity)} {q(stage_app)}
  else
    codesign --force --sign {q(sign_identity)} {q(stage_app)}
  fi
fi
codesign --verify --deep --strict {q(stage_app)}''',
                        timeout=GUEST_SIGN_TIMEOUT_SECONDS,
                    )
                verify_staged_app_bundle(vm_name, stage_app)
                verify_guest_demo_isolation(vm_name, guest, stage_app)
                if delta_unpacked_runtime_only:
                    # The managed guest may be under severe disk pressure. Promotion gives the
                    # supervisor-owned MCP canary a bounded startup window, so fault the candidate
                    # Node runtime and both MCP entry files into the guest page cache before that
                    # timer starts. The active generation continues serving throughout this read.
                    tart_shell(
                        vm_name,
                        f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
for runtime_file in \
  {q(os.path.join(stage_app, 'Contents', 'MacOS', 'Aglit AI'))} \
  {q(os.path.join(stage_app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'electron', 'main.js'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'runtime', 'node'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.bundle.js'))}; do
  test -r "$runtime_file"
  /bin/cat "$runtime_file" >/dev/null
done''',
                        timeout=300,
                    )
                    print('prewarmed candidate Electron, Node, and MCP runtime before promotion gate')
                verify_guest_managed_capture_identity(vm_name, signing_app_path=stage_app)

                if supervisor_recovery_required or not supervisor_available(
                    vm_name, supervisor_port, wait_seconds=8
                ):
                    recover_unhealthy_supervisor_with_staged_app(
                        vm_name, stage_app, target_app, backup_app, supervisor_port
                    )
                    supervised_canonical_replaced = True

                if not supervisor_available(vm_name, supervisor_port):
                    raise RuntimeError(
                        'runtime supervisor is unavailable; refusing managed mac deploy because '
                        'rollouts require supervised generation promotion'
                    )
                generation_id = re.sub(r'[^A-Za-z0-9._-]+', '-', f'{deploy_id}-{slug}')
                print(
                    f'promoting canonical app through managed runtime supervisor for {generation_id}; '
                    'the replacement must pass health and desktop-capture gates'
                )
                # The stable supervisor owns the localhost controller listener. It remains alive when it
                # satisfies the current readiness contract. If it does not, use the supervisor's durable
                # generation-preserving restart contract to activate the new controller bytes.
                active_before_handoff = (supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('activeGenerationId')
                if not active_before_handoff and not missing_active_recovery_base:
                    raise RuntimeError('managed supervisor has no active generation before promotion')
                if not active_before_handoff:
                    print('promoting the staged recovery candidate as the first active generation')
                candidate_app_path = target_app if supervised_canonical_replaced else stage_app
                pre_promotion_handoff = preflight_managed_supervisor_handoff(
                    vm_name, candidate_app_path, supervisor_port, active_before_handoff or ''
                )
                supervisor_fingerprint_changed = bool(pre_promotion_handoff.get('updateRequired'))
                canonical_preserved = (
                    bool(active_before_handoff)
                    and not supervised_canonical_replaced
                    and os.path.normpath(candidate_app_path) != os.path.normpath(target_app)
                    and pre_promotion_handoff.get('installedBundleMatches') is True
                )
                supervisor_lacks_safe_promotion = not supervisor_supports_safe_promotion(
                    vm_name, supervisor_port, canonical_preserved=canonical_preserved
                )
                promotion_app_path = candidate_app_path
                supervisor_bundle_mismatch = pre_promotion_handoff.get('installedBundleMatches') is False
                # Old controllers may advertise a readiness contract while still dropping
                # failed live owners. Upgrade a genuinely idle controller before its next
                # candidate; keep the normal preserving path whenever idle is unproven.
                if supervisor_fingerprint_changed and active_before_handoff:
                    idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                    if idle.get('safe'):
                        previous_supervisor_app = pre_promotion_handoff['currentAppPath']
                        previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                        candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                        if idle.get('activeGenerationId') != active_before_handoff or idle.get('controllerPid') != ((supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('process') or {}).get('pid'):
                            raise RuntimeError('controller changed before idle maintenance')
                        if managed_controller_idle_snapshot(vm_name, supervisor_port) != idle:
                            raise RuntimeError('work or controller configuration changed before staging idle maintenance')
                        if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                            install_staged_app_for_supervised_promotion(vm_name, candidate_app_path, target_app, backup_app)
                            supervised_canonical_replaced = True
                        set_managed_supervisor_app_path(vm_name, target_app)
                        staged_idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                        unchanged = {key: value for key, value in idle.items() if key != 'launchConfigSha256'}
                        if not staged_idle.get('safe') or {key: value for key, value in staged_idle.items() if key != 'launchConfigSha256'} != unchanged:
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                            set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                            raise RuntimeError('work or owner changed before idle controller reload')
                        try:
                            reload_managed_supervisor_launch_agent(vm_name, staged_idle, supervisor_port)
                            handoff_status = verify_managed_supervisor_handoff(vm_name, supervisor_port, active_before_handoff, candidate_fingerprint, allow_kickstart=False)
                        except Exception as maintenance_error:
                            rollback_idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                            if not rollback_idle.get('safe') or rollback_idle.get('activeGenerationId') != active_before_handoff:
                                raise RuntimeError('idle controller upgrade failed; rollback blocked by unknown or newly active work; preserving bundles and owners') from maintenance_error
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                            set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                            rollback_staged = managed_controller_idle_snapshot(vm_name, supervisor_port)
                            if not rollback_staged.get('safe') or any(rollback_staged.get(key) != rollback_idle.get(key) for key in ('controllerPid', 'activeGenerationId', 'owners')):
                                raise RuntimeError('controller changed before rollback reload') from maintenance_error
                            reload_managed_supervisor_launch_agent(vm_name, rollback_staged, supervisor_port)
                            verify_managed_supervisor_handoff(vm_name, supervisor_port, active_before_handoff, previous_fingerprint, allow_kickstart=False)
                            raise RuntimeError('idle controller upgrade failed and prior controller was restored') from maintenance_error
                        supervisor_bootstrap_verified = True
                        promotion_app_path = target_app
                        supervisor_lacks_safe_promotion = not supervisor_supports_safe_promotion(vm_name, supervisor_port, status=handoff_status)
                        supervisor_bundle_mismatch = False
                        print('idle controller upgraded before promotion; preserved previous active generation and capture')
                # A compatible live controller can promote application generations while its
                # own update remains deferred. Only a missing safety contract or drift in
                # its loaded canonical bundle requires adoption before promotion.
                publisher_fingerprint_changed = (
                    (pre_promotion_handoff.get('currentBuild') or {}).get('publisherFingerprint')
                    != (pre_promotion_handoff.get('candidateBuild') or {}).get('publisherFingerprint')
                )
                # Publisher protocol updates must adopt the matching controller before promotion;
                # otherwise a compatible-but-old controller can still reject the new publisher.
                if supervisor_lacks_safe_promotion or supervisor_bundle_mismatch or (
                    not supervisor_bootstrap_verified
                    and supervisor_fingerprint_changed and publisher_fingerprint_changed
                ):
                    running_capabilities = (supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('capabilities') or {}
                    if int(running_capabilities.get('controllerServiceAdoptionVersion') or 0) < 1:
                        raise RuntimeError(
                            'running controller lacks preserving service adoption; '
                            'refusing canonical replacement and legacy listener shutdown'
                        )
                    if not supervisor_fingerprint_changed and not supervisor_bundle_mismatch:
                        raise RuntimeError(
                            'running supervisor lacks the current safe-promotion readiness contract '
                            'and the staged build does not provide a newer controller'
                        )
                    previous_supervisor_app = pre_promotion_handoff['currentAppPath']
                    previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        'bootstrapping the current safe-promotion readiness contract from the staged '
                        f'supervisor ({previous_fingerprint} -> {candidate_fingerprint})'
                    )
                    if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                        install_staged_app_for_supervised_promotion(
                            vm_name, candidate_app_path, target_app, backup_app
                        )
                        supervised_canonical_replaced = True
                    promotion_app_path = target_app
                    set_managed_supervisor_app_path(vm_name, target_app)
                    try:
                        # The preflight requires retaining the existing listener owner.
                        # The endpoint verifies replacement bytes and adopts compatible
                        # service methods before acknowledging; launchd is not reloaded.
                        if allow_active_webrtc_promotion:
                            # Explicit maintenance may reconnect viewers and recover a stopped
                            # generation. Normal rollouts continue to preserve the listener.
                            reload_managed_supervisor_launch_agent(vm_name)
                        else:
                            restart_supervisor(vm_name, supervisor_port)
                        handoff_status = verify_managed_supervisor_handoff(
                            vm_name,
                            supervisor_port,
                            active_before_handoff,
                            candidate_fingerprint,
                            allow_generation_recovery=allow_active_webrtc_promotion,
                        )
                        if allow_active_webrtc_promotion:
                            active_before_handoff = (handoff_status.get('supervisor') or {}).get('activeGenerationId')

                    except Exception as handoff_error:
                        try:
                            observed = supervisor_status(vm_name, supervisor_port).get('supervisor') or {}
                        except Exception:
                            if not allow_active_webrtc_promotion:
                                raise
                            observed = {}
                        observed_fingerprint = ((observed.get('process') or {}).get('buildInfo') or {}).get('supervisorFingerprint')
                        if not allow_active_webrtc_promotion and observed_fingerprint != previous_fingerprint:
                            raise RuntimeError(
                                f'controller adoption outcome is not the original service; '
                                f'retaining canonical bytes and listener for inspection: {handoff_error}'
                            ) from handoff_error
                        print(f'controller adoption failed before switching service: {handoff_error}', file=sys.stderr)
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                        if allow_active_webrtc_promotion:
                            reload_managed_supervisor_launch_agent(vm_name)
                        # Failed normal preflight leaves the original listener alive.
                        verify_managed_supervisor_handoff(
                            vm_name,
                            supervisor_port,
                            active_before_handoff,
                            previous_fingerprint,
                            allow_generation_recovery=allow_active_webrtc_promotion,
                        )
                        raise RuntimeError(
                            f'safe-promotion supervisor bootstrap failed and was rolled back: {handoff_error}'
                        ) from handoff_error
                    if not supervisor_supports_safe_promotion(
                        vm_name, supervisor_port, status=handoff_status
                    ):
                        raise RuntimeError(
                            'upgraded supervisor did not report the current safe-promotion readiness contract'
                        )
                    supervisor_bootstrap_verified = True
                if supervisor_fingerprint_changed:
                    current_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        ('supervisor code changed; explicitly reloaded controller for maintenance '
                         if allow_active_webrtc_promotion else
                         'supervisor code changed; preserving the stable supervisor process during ')
                        + f'promotion ({current_fingerprint} -> {candidate_fingerprint})'
                    )
                else:
                    # Keep the stable supervisor and active generation untouched. The supervisor
                    # validates the isolated stage, atomically swaps it into the canonical path,
                    # and only then moves routing to the healthy replacement generation.
                    print('supervisor build is unchanged; promoting the isolated stage without restart')
                supervised_promote_attempted = True
                requested_generation_id = generation_id
                expected_promoted_supervisor_fingerprint = (
                    (pre_promotion_handoff.get(
                        'candidateBuild' if supervisor_bootstrap_verified else 'currentBuild'
                    ) or {}).get('supervisorFingerprint')
                )
                result = promote_supervised_generation(
                    vm_name,
                    promotion_app_path,
                    supervisor_port,
                    requested_generation_id,
                )
                reported_active_generation_id = (result or {}).get('activeGenerationId')
                if reported_active_generation_id != requested_generation_id:
                    raise RuntimeError(
                        f'supervised promotion did not activate the requested generation '
                        f'{requested_generation_id}; supervisor remained on '
                        f'{reported_active_generation_id or "unknown"}'
                    )
                generation_id = requested_generation_id
                wait_for_public_alias_health(device_id, device_name, vm_name, generation_id)
                generation_app_path = (
                    ((result or {}).get('activeGeneration') or {}).get('appPath')
                    or ((result or {}).get('generation') or {}).get('appPath')
                )
                if not generation_app_path:
                    post_promotion_status = supervisor_status(vm_name, supervisor_port)
                    post_promotion_supervisor = (post_promotion_status or {}).get('supervisor') or {}
                    generation_app_path = (
                        ((post_promotion_supervisor.get('generations') or {}).get(generation_id) or {}).get('appPath')
                    )
                if not generation_app_path:
                    raise RuntimeError(
                        f'supervised promotion {generation_id} did not return an active app path'
                    )
                handoff = preflight_managed_supervisor_handoff(
                    vm_name, generation_app_path, supervisor_port, generation_id
                )
                observed_controller_fingerprint = (
                    (handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                )
                if observed_controller_fingerprint != expected_promoted_supervisor_fingerprint:
                    raise RuntimeError('controller identity changed during generation promotion')
                if handoff.get('updateRequired') and allow_active_webrtc_promotion:
                    candidate_fingerprint = (handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    # Controller replacement closes live sockets. Only the explicitly
                    # disruptive maintenance mode may recycle this stable listener.
                    set_managed_supervisor_app_path(vm_name, generation_app_path)
                    print(
                        'supervisor code changed; checking active work before replacing the '
                        f'controller ({candidate_fingerprint})'
                    )
                    cutover_safe, cutover_evidence = supervisor_safe_for_managed_cutover(
                        vm_name, supervisor_port
                    )
                    if not cutover_safe:
                        raise RuntimeError(
                            'runtime generation is promoted, but controller restart is blocked by '
                            'active work: ' + json.dumps(cutover_evidence, sort_keys=True)
                        )
                    expected_promoted_supervisor_fingerprint = candidate_fingerprint
                    restart_supervisor(vm_name, supervisor_port)
                    verify_managed_supervisor_handoff(
                        vm_name,
                        supervisor_port,
                        generation_id,
                        candidate_fingerprint,
                    )
                elif handoff.get('updateRequired'):
                    set_managed_supervisor_app_path(vm_name, generation_app_path)
                    print(
                        'runtime generation promoted; supervisor update staged for maintenance. '
                        'Preserving the current controller and its live client connections.'
                    )
                else:
                    current_fingerprint = (handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    # The supervisor owns the stable localhost listener used by native provider
                    # invocations. Restarting it after an otherwise successful UI/API generation
                    # promotion severs those live sessions. TCC belongs to the capture generation;
                    # it is not a reason to rotate an unchanged session-owning supervisor.
                    print(
                        'supervisor build is unchanged; preserving the current supervisor process '
                        f'{current_fingerprint}'
                    )
                supervised_promote_attempted = False
                if os.path.normpath(generation_app_path) == os.path.normpath(target_app):
                    print('supervised promotion is live from the canonical macOS app path')
                else:
                    print(
                        'supervised promotion is live from an immutable generation; '
                        'skipping synchronous canonical app refresh to avoid deploy-time stream stalls'
                    )
                tart_shell(
                    vm_name,
                    f'''
set -e
mkdir -p {q(deploy_root)}/current
test -s {q(os.path.join(generation_app_path, 'Contents', 'Resources', 'app.asar'))}
printf '%s\\n' {q(generation_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))}
mv -f {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))} {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
                    ''',
                    timeout=20,
                )
                install_guest_managed_launch_agent(
                    vm_name,
                    generation_app_path,
                    device_id,
                    device_name,
                    require_two_factor,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
                    preserve_running_supervisor=True,
                )
            if guest.get('sourceAccess') == 'demo-only':
                complete_guest_demo_replacement(vm_name, guest, generation_app_path, generation_id, backup_app,
                                                canonical_replaced=supervised_canonical_replaced)
            elapsed_ms = int((time.time() - started_at) * 1000)
            print(f'guest deploy succeeded in {elapsed_ms / 1000:.1f}s')
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            prune_guest_demo_source_bundles(vm_name, guest)
            try:
                if guest.get('sourceAccess') != 'demo-only':
                    schedule_guest_deploy_cache_prune(vm_name)
            except Exception as exc:
                print(f'warning: unable to schedule guest deploy cache prune: {exc}')
            results.append({
                'deviceId': device_id,
                'deviceName': device_name,
                'vmName': vm_name,
                'elapsedMs': elapsed_ms,
            })
        except Exception as exc:
            failure_summary = sanitized_deploy_failure(exc)
            print(f'guest deploy original failure for {vm_name}: {failure_summary}', file=sys.stderr, flush=True)
            if supervised_promote_attempted and not promotion_requires_recovery(
                vm_name, supervisor_port, requested_generation_id
            ):
                print('requested generation is absent, unknown, or terminal with a healthy preserved active; preserving controller, '
                      'runtime owners, and staged bundles without recovery', file=sys.stderr, flush=True)
                if guest_lock_acquired:
                    release_guest_deploy_lock(vm_name, slug)
                    guest_lock_acquired = False
                raise SystemExit(f'guest deploy failed without recoverable promotion: {failure_summary}') from None
            if asar_backup:
                try:
                    rollback_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
                except Exception:
                    pass
            if supervised_promote_attempted:
                # A supervisor handoff can close the client transport after promotion has already
                # committed. Never infer success from stale stdout or from any healthy generation:
                # verify the exact requested generation, controller fingerprint, runtime health,
                # desktop capture, and stable alias before recovering the rollout as successful.
                try:
                    recovered_status = verify_managed_supervisor_handoff(
                        vm_name,
                        supervisor_port,
                        requested_generation_id,
                        expected_promoted_supervisor_fingerprint,
                    )
                    if not supervisor_supports_safe_promotion(
                        vm_name, supervisor_port, status=recovered_status,
                        canonical_preserved=canonical_preserved
                    ):
                        raise RuntimeError(
                            'recovered supervisor does not report the safe-promotion contract'
                        )
                    recovered_supervisor = (recovered_status or {}).get('supervisor') or {}
                    recovered_generation = (
                        (recovered_supervisor.get('generations') or {}).get(requested_generation_id)
                        or {}
                    )
                    generation_app_path = recovered_generation.get('appPath')
                    if not generation_app_path:
                        raise RuntimeError(
                            f'recovered generation {requested_generation_id} has no app path'
                        )
                    wait_for_public_alias_health(
                        device_id,
                        device_name,
                        vm_name,
                        requested_generation_id,
                    )
                    tart_shell(
                        vm_name,
                        f'''set -e
mkdir -p {q(deploy_root)}/current
test -s {q(os.path.join(generation_app_path, 'Contents', 'Resources', 'app.asar'))}
printf '%s\\n' {q(generation_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))}
mv -f {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))} {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
                        ''',
                        timeout=20,
                    )
                    complete_guest_demo_replacement(vm_name, guest, generation_app_path, requested_generation_id, backup_app,
                                                    canonical_replaced=supervised_canonical_replaced)
                    elapsed_ms = int((time.time() - started_at) * 1000)
                    print(
                        'supervised promotion transport failed after commit; recovered exact '
                        f'generation {requested_generation_id} in {elapsed_ms / 1000:.1f}s'
                    )
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    prune_guest_demo_source_bundles(vm_name, guest)
                    try:
                        if guest.get('sourceAccess') != 'demo-only':
                            schedule_guest_deploy_cache_prune(vm_name)
                    except Exception as cleanup_exc:
                        print(f'warning: unable to schedule guest deploy cache prune: {cleanup_exc}')
                    results.append({
                        'deviceId': device_id,
                        'deviceName': device_name,
                        'vmName': vm_name,
                        'elapsedMs': elapsed_ms,
                    })
                    continue
                except Exception as exact_recovery_error:
                    print(
                        'exact promoted-generation recovery failed; preserving the prior active '
                        f'generation and staged app: {exact_recovery_error}',
                        file=sys.stderr,
                    )
                if recovered_canonical_generation_is_ready(
                    vm_name,
                    supervisor_port,
                    target_app,
                    stage_app,
                ):
                    complete_guest_demo_replacement(vm_name, guest, target_app, '', backup_app, canonical_replaced=True)
                    elapsed_ms = int((time.time() - started_at) * 1000)
                    print(f'guest deploy recovered and succeeded in {elapsed_ms / 1000:.1f}s')
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    prune_guest_demo_source_bundles(vm_name, guest)
                    try:
                        if guest.get('sourceAccess') != 'demo-only':
                            schedule_guest_deploy_cache_prune(vm_name)
                    except Exception as cleanup_exc:
                        print(f'warning: unable to schedule guest deploy cache prune: {cleanup_exc}')
                    results.append({
                        'deviceId': device_id,
                        'deviceName': device_name,
                        'vmName': vm_name,
                        'elapsedMs': elapsed_ms,
                    })
                    continue
                else:
                    # A canonical swap can restart the launchd-owned supervisor and close the
                    # promotion response. Verify that recovery against the new bundle before
                    # restoring the old canonical app; restoring first makes recovery impossible
                    # and turns every valid supervisor handoff into a false deployment failure.
                    # A verified supervisor upgrade owns the canonical bundle independently
                    # of the candidate runtime. Do not replace its files underneath the live
                    # process merely because a later runtime/publisher gate failed.
                    if supervised_canonical_replaced and not supervisor_bootstrap_verified:
                        try:
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        except Exception:
                            pass
                    try:
                        status_after_failure = supervisor_status(vm_name, supervisor_port)
                        supervisor = (status_after_failure or {}).get('supervisor') or {}
                        active_generation_id = supervisor.get('activeGenerationId')
                        if not active_generation_id:
                            print(
                                'managed supervisor has no active generation after failed promotion; '
                                'restarting managed LaunchAgent to restore previous runtime'
                            )
                            install_guest_managed_launch_agent(
                                vm_name,
                                target_app,
                                device_id,
                                device_name,
                                require_two_factor,
                                email_task_triggers_enabled,
                                guest.get('managedWorkspaceIds') or [],
                            )
                            wait_for_public_alias_health(
                                device_id,
                                device_name,
                                vm_name,
                                'recover-active-after-failed-promote',
                            )
                    except Exception as recovery_exc:
                        print(
                            f'managed LaunchAgent recovery after failed promotion also failed: {recovery_exc}',
                            file=sys.stderr,
                        )
                        print(
                            'managed supervisor status is unavailable after failed promotion; '
                            'restarting managed LaunchAgent to restore previous runtime'
                        )
                        install_guest_managed_launch_agent(
                            vm_name,
                            target_app,
                            device_id,
                            device_name,
                            require_two_factor,
                            email_task_triggers_enabled,
                            guest.get('managedWorkspaceIds') or [],
                        )
                        if not supervisor_available(vm_name, supervisor_port, wait_seconds=60):
                            raise RuntimeError(
                                'managed supervisor did not become available after failed-promote LaunchAgent restart'
                            )
                        wait_for_public_alias_health(
                            device_id,
                            device_name,
                            vm_name,
                            'recover-supervisor-unavailable-after-failed-promote',
                        )
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    raise SystemExit(
                        f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
                    ) from exc
            try:
                tart_shell(vm_name, f'rm -rf {q(stage_dir)}', timeout=20)
            except Exception:
                pass
            recover_guest_managed_launch_agent(
                vm_name,
                device_id,
                device_name,
                require_two_factor,
                email_task_triggers_enabled,
                guest.get('managedWorkspaceIds') or [],
                supervisor_port,
            )
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            raise SystemExit(
                f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
            ) from exc
finally:
    for locked_vm_name, locked_slug in list(active_guest_locks):
        try:
            release_guest_deploy_lock(locked_vm_name, locked_slug)
        except Exception:
            pass
    try:
        http_server.terminate()
        http_server.wait(timeout=5)
    except Exception:
        pass

print(json.dumps({'results': results}, indent=2))
PY
else
  {
    HOST_FANOUT_GUEST_TARGETS_B64="$GUEST_TARGETS_B64" emit_managed_secret_env_preamble
    cat <<'PY'
import base64
import contextlib
import fcntl
import json
import os
import plistlib
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

def managed_secret_preamble_bytes(extra_values=None):
    keys = (
        'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY',
        'AGLIT_CLOUDFLARE_TURN_KEY_ID',
        'AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN',
    )
    payload = {key: os.environ.get(key, '') for key in keys}
    payload.update(extra_values or {})
    encoded = base64.b64encode(
        json.dumps(payload, separators=(',', ':')).encode('utf-8')
    )
    return encoded + b'\n'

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
allow_active_webrtc_promotion = os.environ.get('HOST_FANOUT_ALLOW_ACTIVE_WEBRTC_PROMOTION') == '1'
skip_desktop_capture_ready_gate = (
    os.environ.get('HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE') == '1'
)
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1440x900px').strip() or '1440x900px'
managed_macos_tcc_script_b64 = os.environ.get('HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64', '')
managed_macos_retention_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64']
managed_macos_tcc_script_bytes = base64.b64decode(managed_macos_tcc_script_b64) if managed_macos_tcc_script_b64 else b''
tart_run_extra_args_raw = os.environ.get('HOST_FANOUT_TART_RUN_EXTRA_ARGS', '').strip()
guest_full_bundle_min_free_kib = 12 * 1024 * 1024
# Runtime-only candidates clone the serving bundle with APFS copy-on-write and
# replace a small runtime payload. Keep a separate safety reserve so the full
# physical bundle size does not block an otherwise isolated delta promotion.
guest_runtime_delta_min_free_kib = 4 * 1024 * 1024
http_payload_dir = os.path.join(deploy_root, deploy_id, 'http-payload')
http_archive_name = 'Aglit-AI.app.tar'
http_archive_path = os.path.join(http_payload_dir, http_archive_name)
http_unpack_archive_name = 'dist-electron-unpacked.tar'
http_unpack_archive_path = os.path.join(http_payload_dir, http_unpack_archive_name)
http_signature_archive_name = 'code-signature.tar'
http_signature_archive_path = os.path.join(http_payload_dir, http_signature_archive_name)
http_frameworks_archive_name = 'frameworks-libvips.tar'
http_frameworks_archive_path = os.path.join(http_payload_dir, http_frameworks_archive_name)
configured_http_gateway = os.environ.get('HOST_FANOUT_HTTP_GATEWAY', '').strip()

def discover_host_vmnet_gateways():
    """Return IPv4 addresses on Tart/vmnet host bridges.

    Default Tart uses bridge100 at 192.168.64.1. Some managed hosts, including
    Miki, use a different vmnet subnet (observed: bridge100 192.168.2.1).
    """
    gateways = []
    try:
        result = subprocess.run(
            ['/sbin/ifconfig', '-a'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=10,
        )
        text = result.stdout.decode('utf-8', errors='replace')
    except Exception:
        return []
    current = ''
    interesting = False
    for line in text.splitlines():
        if line and not line.startswith('\t') and not line.startswith(' '):
            current = line.split(':', 1)[0]
            interesting = current.startswith('bridge') or current.startswith('vmenet')
            continue
        if not interesting or 'inet ' not in line:
            continue
        parts = line.split()
        try:
            ip = parts[parts.index('inet') + 1]
        except (ValueError, IndexError):
            continue
        if ip.count('.') == 3 and not ip.startswith('127.'):
            gateways.append(ip)
    return gateways

def discover_guest_default_gateway(vm_name):
    result = tart_shell(
        vm_name,
        "PATH=/usr/sbin:/sbin:/usr/bin:/bin route -n get default 2>/dev/null | "
        "awk '/gateway:/{print $2; exit}'",
        timeout=15,
        check=False,
    )
    ip = (result.stdout or b'').decode('utf-8', errors='replace').strip()
    if ip.count('.') == 3 and not ip.startswith('127.'):
        return ip
    return ''

def resolve_http_gateway_candidates(vm_name=None):
    candidates = []
    if vm_name:
        guest_gw = discover_guest_default_gateway(vm_name)
        if guest_gw:
            candidates.append(guest_gw)
    candidates.extend(discover_host_vmnet_gateways())
    if configured_http_gateway:
        candidates.append(configured_http_gateway)
    candidates.extend(['192.168.64.1', '192.168.64.2'])
    return list(dict.fromkeys(filter(None, candidates)))

http_gateway_candidates = resolve_http_gateway_candidates()
GUEST_SIGN_TIMEOUT_SECONDS = 600
GUEST_DEPLOY_LOCK_TTL_SECONDS = int(os.environ.get('HOST_FANOUT_GUEST_LOCK_TTL_SECONDS', '1800') or '1800')
PROMOTE_TIMEOUT_SECONDS = int(os.environ.get('HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS', '150') or '150')
GUEST_METADATA_TIMEOUT_SECONDS = int(os.environ.get('HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS', '60') or '60')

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
canonical_app_path = sys.argv[4] if len(sys.argv) > 4 else app_path
health_port = remote_port - 1
effective_remote_port = remote_port
start = time.time()
proc_patterns = []
for candidate_app_path in (app_path, canonical_app_path):
    candidate = f"{candidate_app_path}/Contents/MacOS/Aglit AI"
    if candidate not in proc_patterns:
        proc_patterns.append(candidate)

def has_process():
    for proc_pattern in proc_patterns:
        result = subprocess.run(
            ["pgrep", "-f", proc_pattern],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if result.returncode == 0:
            return True
    return False

def read_json(url, timeout=3):
    req = urllib.request.Request(url)
    from urllib.parse import urlsplit
    control_url = urlsplit(req.full_url)
    if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
        import os
        config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
        with open(config_path, "r", encoding="utf-8") as sdk_config:
            control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
        if not control_token:
            raise RuntimeError("SDK credential unavailable; refusing control request")
        req.add_header("x-aglit-sdk-authorization", control_token)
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
            from urllib.parse import urlsplit
            control_url = urlsplit(req.full_url)
            if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
                import os
                config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
                with open(config_path, "r", encoding="utf-8") as sdk_config:
                    control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
                if not control_token:
                    raise RuntimeError("SDK credential unavailable; refusing control request")
                req.add_header("x-aglit-sdk-authorization", control_token)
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
require_two_factor = (sys.argv[4] if len(sys.argv) > 4 else '0').strip().lower() in {'1', 'true', 'yes'}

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
# This runtime is already inside the managed guest; the flag enables outbound
# host-to-VM proxying, not VM identity. Never proxy into a stale nested VM port.
settings['runInVirtualMachine'] = False
settings.pop('vmExecutionConfig', None)
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['requireAnywhereAccessTwoFactor'] = require_two_factor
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
private_key_b64 = os.environ.get('AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64', '')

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
accounts_b64 = os.environ.get('AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64', '')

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

def normalize_managed_app_path(value):
    normalized = os.path.normpath(value)
    staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
    canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
    if staged_marker in normalized and normalized.endswith('Aglit AI.app'):
        return canonical_app
    return value

app_path = normalize_managed_app_path(sys.argv[1])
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
    ],
    'WorkingDirectory': os.path.expanduser('~'),
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    'EnvironmentVariables': {
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': '1',
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
        'AGLIT_AUTO_INSTALL_UPDATES': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0'),
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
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

TART_LOCKED_SUBCOMMANDS = {'exec', 'get', 'run', 'set', 'stop'}

def tart_lock_path(vm_name):
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name)
    return os.path.join('/tmp', f'aglit-tart-{safe_name}.lock')

def tart_subcommand_target(cmd):
    if len(cmd) < 3 or cmd[0] != tart or cmd[1] not in TART_LOCKED_SUBCOMMANDS:
        return None
    index = 2
    while index < len(cmd) and str(cmd[index]).startswith('-'):
        index += 1
    if index >= len(cmd):
        return None
    return cmd[index]

@contextlib.contextmanager
def maybe_tart_cli_lock(cmd):
    vm_name = tart_subcommand_target(cmd)
    if vm_name:
        os.makedirs('/tmp', exist_ok=True)
        with open(tart_lock_path(vm_name), 'w', encoding='utf-8') as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        return
    yield

def run(cmd, *, input_bytes=None, timeout=None, check=True):
    with maybe_tart_cli_lock(cmd):
        result = subprocess.run(
            cmd,
            input=input_bytes,
            stdin=subprocess.DEVNULL if input_bytes is None else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    if check and result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in cmd)
        command_preview = (
            command
            if len(command) <= 1_000
            else f'{command[:500]}... <{len(command)} command characters>'
        )
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[-2_000:]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command_preview}\nstdout={stdout_text}\nstderr={stderr_text}"
        )
    return result

def q(value):
    return shlex.quote(value)

def tart_get(vm_name):
    try:
        result = run([tart, 'get', vm_name, '--format', 'json'])
    except RuntimeError as exc:
        if 'does not exist' in str(exc):
            raise RuntimeError(
                f'Tart VM {vm_name!r} does not exist on this managed host. '
                'Restore the Aglit-captured image first: '
                'pnpm run bootstrap:managed-mac -- --target-host <host>'
            ) from exc
        raise
    return json.loads(result.stdout.decode('utf-8'))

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
    # Full bundles use the coherent plain-file app tree. Runtime-only payloads intentionally put
    # their changed JS in app.asar.unpacked, which must win over any preserved plain-file cache.
    plain_runtime = os.path.join(resources_root, 'app')
    unpacked_runtime = os.path.join(resources_root, 'app.asar.unpacked')
    candidates = (
        (unpacked_runtime, plain_runtime)
        if delta_unpacked_runtime_only
        else (plain_runtime, unpacked_runtime)
    )
    for candidate in candidates:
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
    aglit_sdk_package = os.path.join(host_runtime_root, 'node_modules', '@aglit-ai', 'sdk')
    if os.path.isdir(aglit_sdk_package):
        runtime_entries.append(os.path.join('node_modules', '@aglit-ai', 'sdk'))
    node_pty_package = os.path.join(host_runtime_root, 'node_modules', 'node-pty')
    if os.path.isdir(node_pty_package):
        runtime_entries.append(os.path.join('node_modules', 'node-pty'))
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
            '--no-mac-metadata',
            '-cf',
            http_unpack_archive_path,
            '-C',
            host_runtime_root,
            *runtime_entries,
        ],
        timeout=60 * 60,
    )
    signature_dir = os.path.join(
        host_payload_root, host_payload_name, 'Contents', '_CodeSignature'
    )
    if os.path.exists(http_signature_archive_path):
        os.remove(http_signature_archive_path)
    if delta_unpacked_runtime_only and os.path.isdir(signature_dir):
        run(
            [
                'tar',
                '--no-mac-metadata',
                '-cf',
                http_signature_archive_path,
                '-C',
                signature_dir,
                '.',
            ],
            timeout=120,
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
    if delta_js_only or delta_unpacked_runtime_only:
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
            print(
                f'guest HTTP payload server listening on 0.0.0.0:{port}; '
                f'host vmnet gateways={discover_host_vmnet_gateways()}',
                flush=True,
            )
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
    info = tart_get(vm_name)
    if info.get('Running') is True:
        try:
            run(
                [tart, 'exec', vm_name, '/bin/sh', '-lc', 'true'],
                timeout=GUEST_METADATA_TIMEOUT_SECONDS,
            )
            return
        except Exception as exec_exc:
            try:
                tart_shell(vm_name, 'true', timeout=GUEST_METADATA_TIMEOUT_SECONDS)
                print(
                    f'Tart exec is unreachable for {vm_name}; guest SSH via tart ip succeeded, continuing deploy',
                    file=sys.stderr,
                )
                return
            except Exception as shell_exc:
                raise RuntimeError(
                    f'Tart VM "{vm_name}" is running but the guest agent is unreachable; '
                    f'refusing to restart or repair a running VM during deploy. '
                    f'Recover the guest agent out-of-band, then rerun deploy: {exec_exc}'
                ) from shell_exc
    raise RuntimeError(f'Tart VM "{vm_name}" is not running; refusing to start VM during deploy.')

def ensure_vm_display(vm_name):
    if not capture_display:
        return
    try:
        info = tart_get(vm_name)
    except Exception as exc:
        print(f'warning: unable to read Tart display for {vm_name}: {exc}', file=sys.stderr)
        info = {}
    current_display = str(info.get('Display') or '').strip()
    if current_display.lower() != capture_display.lower():
        print(
            f'normalizing Tart display for {vm_name}: '
            f'{current_display or "<unknown>"} -> {capture_display}'
        )
        run([tart, 'set', vm_name, '--display', capture_display], timeout=60)
    run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)

def ensure_vm_launcher_display(vm_name):
    launcher_dir = os.path.expanduser('~/Library/Application Support/Aglit AI')
    log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
    launch_agent_dir = os.path.expanduser('~/Library/LaunchAgents')
    launcher_path = os.path.join(launcher_dir, f'run-{vm_name}-vm.sh')
    plist_path = os.path.join(launch_agent_dir, f'ai.aglit.{vm_name}-vm.plist')
    os.makedirs(launcher_dir, exist_ok=True)
    os.makedirs(log_dir, exist_ok=True)
    os.makedirs(launch_agent_dir, exist_ok=True)
    script = f'''#!/usr/bin/env bash
set -euo pipefail

# launchd uses a minimal PATH; Tart locates the Softnet helper by name.
# ~/.local/bin holds the user-space CPython bootstrap installs so hosts without
# Xcode CLT do not invoke the /usr/bin/python3 stub.
export PATH="${{HOME}}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

vm_name="${{AGLIT_TART_VM_NAME:-{vm_name}}}"
vm_display="${{AGLIT_TART_VM_DISPLAY:-{capture_display}}}"
tart_run_extra_args_raw="${{AGLIT_TART_RUN_EXTRA_ARGS:-}}"
log_dir="${{HOME}}/Library/Logs/Aglit AI"
mkdir -p "$log_dir"

resolve_tart_bin() {{
  local candidate
  for candidate in "${{AGLIT_TART_BIN:-}}" "{tart}" /opt/homebrew/bin/tart /usr/local/bin/tart "${{HOME}}/.local/bin/tart" "${{HOME}}/.local/opt/tart.app/Contents/MacOS/tart"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}}

tart_bin="$(resolve_tart_bin)" || {{
  printf 'Tart is not installed or executable; managed VM %s cannot start.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  exit 1
}}

softnet_ready() {{
  local softnet_bin owner
  for softnet_bin in /usr/local/bin/softnet /opt/homebrew/bin/softnet "${{HOME}}/.local/bin/softnet" "$(command -v softnet 2>/dev/null || true)"; do
    [[ -n "$softnet_bin" && -x "$softnet_bin" ]] || continue
    owner="$(/usr/bin/stat -f '%Su' "$softnet_bin" 2>/dev/null || true)"
    if [[ "$owner" == "root" ]] || /usr/bin/sudo -n true >/dev/null 2>&1; then
      export PATH="$(dirname "$softnet_bin"):${{PATH}}"
      return 0
    fi
  done
  return 1
}}

target_cpu() {{
  local host_cores
  host_cores="$(/usr/sbin/sysctl -n hw.logicalcpu 2>/dev/null || printf '2')"
  if [[ ! "$host_cores" =~ ^[0-9]+$ ]]; then
    host_cores=2
  fi
  local target=$((host_cores - 2))
  if (( target < 1 )); then
    target=1
  fi
  printf '%s\\n' "$target"
}}

vm_state() {{
  "$tart_bin" get "$vm_name" --format json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("State") or "")' 2>/dev/null || true
}}

while true; do
  if [[ "$(vm_state)" == "running" ]]; then
    sleep 15
    continue
  fi

  "$tart_bin" set "$vm_name" --cpu "$(target_cpu)" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  if [[ -n "$vm_display" ]]; then
    "$tart_bin" set "$vm_name" --display "$vm_display" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  "$tart_bin" set "$vm_name" --no-display-refit >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  if [[ "$(uname -s)" == "Darwin" ]]; then
    open -ga Tart >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  # Keep managed guests isolated from private LANs while using the host's
  # reliable uplink. Fall back to Tart NAT instead of boot-looping when a
  # host does not have an executable Softnet helper yet.
  tart_run_args=()
  if softnet_ready; then
    tart_run_args+=(--net-softnet)
  else
    printf 'Softnet is unavailable; starting %s with Tart NAT. Install Softnet, then restart the VM to enable isolation.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  fi
  if [[ -n "$tart_run_extra_args_raw" ]]; then
    # Split operator-provided Tart run flags such as "--capture-system-keys".
    # Keep this configurable because Tart's supported device flags vary by version.
    read -r -a tart_run_extra_args <<< "$tart_run_extra_args_raw"
    tart_run_args+=("${{tart_run_extra_args[@]}}")
  fi
  if (( ${{#tart_run_args[@]}} > 0 )); then
  if (( ${{#tart_run_args[@]}} > 0 )); then
    "$tart_bin" run "${{tart_run_args[@]}}" "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  else
    "$tart_bin" run "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  else
    "$tart_bin" run "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  sleep 2
done
'''
    current_script = None
    if os.path.exists(launcher_path):
        try:
            with open(launcher_path, 'r', encoding='utf-8') as handle:
                current_script = handle.read()
        except OSError:
            current_script = None
    if current_script != script:
        with open(launcher_path, 'w', encoding='utf-8') as handle:
            handle.write(script)
        os.chmod(launcher_path, 0o755)
    payload = {
        'Label': f'ai.aglit.{vm_name}-vm',
        'ProgramArguments': [launcher_path],
        'RunAtLoad': True,
        'KeepAlive': True,
        'StandardOutPath': os.path.join(log_dir, f'{vm_name}-vm-launcher.out.log'),
        'StandardErrorPath': os.path.join(log_dir, f'{vm_name}-vm-launcher.err.log'),
    }
    existing_payload = None
    if os.path.exists(plist_path):
        try:
            with open(plist_path, 'rb') as handle:
                existing_payload = plistlib.load(handle)
        except Exception:
            existing_payload = None
    if existing_payload != payload:
        with open(plist_path, 'wb') as handle:
            plistlib.dump(payload, handle)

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
capture_bmp_path="/tmp/aglit-managed-display-preflight.bmp"
rm -f "$capture_path" "$capture_error_path" "$capture_bmp_path"
if /usr/sbin/screencapture -x "$capture_path" >"$capture_error_path" 2>&1 && [ -s "$capture_path" ]; then
  if /usr/bin/sips -s format bmp "$capture_path" --out "$capture_bmp_path" >/dev/null 2>&1; then
    set +e
    python3 - "$capture_bmp_path" <<'CAPTURE_PY'
import struct
import sys

path = sys.argv[1]
data = open(path, "rb").read()
if len(data) < 54 or data[:2] != b"BM":
    raise SystemExit(2)
pixel_offset = struct.unpack_from("<I", data, 10)[0]
dib_size = struct.unpack_from("<I", data, 14)[0]
if dib_size < 40:
    raise SystemExit(2)
width = struct.unpack_from("<i", data, 18)[0]
height = struct.unpack_from("<i", data, 22)[0]
bpp = struct.unpack_from("<H", data, 28)[0]
if width <= 0 or height == 0 or bpp not in (24, 32):
    raise SystemExit(2)
abs_height = abs(height)
bytes_per_pixel = bpp // 8
row_stride = ((width * bytes_per_pixel + 3) // 4) * 4
total_pixels = width * abs_height
sample_every = max(1, total_pixels // 4000)
samples = 0
non_black = 0
for y in range(abs_height):
    row = pixel_offset + y * row_stride
    for x in range(width):
        index = y * width + x
        if index % sample_every:
            continue
        pos = row + x * bytes_per_pixel
        if pos + 2 >= len(data):
            continue
        b, g, r = data[pos], data[pos + 1], data[pos + 2]
        samples += 1
        if r + g + b > 30:
            non_black += 1
if samples and non_black / samples >= 0.005:
    raise SystemExit(0)
print(f"capture appears black: non_black={non_black} samples={samples}", file=sys.stderr)
raise SystemExit(65)
CAPTURE_PY
    capture_status=$?
    set -e
    if [ "$capture_status" -eq 0 ]; then
      exit 0
    fi
    exit "$capture_status"
  fi
  printf 'Managed Mac guest display preflight failed: screenshot captured but BMP conversion failed.\n' >&2
  exit 65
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

def ensure_guest_display_capture_ready(vm_name):
    guest = next((item for item in guest_targets if item.get('vmName') == vm_name), {})
    status = supervisor_status(
        vm_name,
        int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118')),
    )
    supervisor = (status or {}).get('supervisor') or {}
    active_id = supervisor.get('activeGenerationId')
    active = (supervisor.get('generations') or {}).get(active_id) or {}
    health = active.get('lastHealth') or {}
    publisher = supervisor.get('persistentPublisher') or {}
    if (
        active.get('desktopCaptureReady') is True
        and publisher.get('alive') is True
        and publisher.get('ready') is True
        and health.get('mainOk') is True
        and health.get('remoteOk') is True
        and health.get('publicAliasOk') is True
        and int(health.get('publicAliasStatus') or 0) == 200
    ):
        print(
            f'active persistent publisher and all serving health gates are ready for {vm_name}; '
            'skipping command-line capture preflight to preserve the live display surface',
            file=sys.stderr,
        )
        return
    try:
        assert_guest_display_capture_ready(vm_name)
    except Exception as exc:
        guest = next((item for item in guest_targets if item.get('vmName') == vm_name), {})
        status = supervisor_status(
            vm_name,
            int(guest.get('supervisorPort') or os.environ.get('HOST_FANOUT_SUPERVISOR_PORT', '49118')),
        )
        supervisor = (status or {}).get('supervisor') or {}
        active_id = supervisor.get('activeGenerationId')
        active = (supervisor.get('generations') or {}).get(active_id) or {}
        health = active.get('lastHealth') or {}
        publisher = supervisor.get('persistentPublisher') or {}
        if (
            active.get('desktopCaptureReady') is True
            and publisher.get('alive') is True
            and publisher.get('ready') is True
            and health.get('mainOk') is True
            and health.get('remoteOk') is True
            and health.get('publicAliasOk') is True
            and int(health.get('publicAliasStatus') or 0) == 200
        ):
            print(
                f'command-line capture preflight failed for {vm_name}, but the active '
                'persistent publisher and all serving health gates are ready; continuing '
                f'without restarting the Tart display surface: {exc}',
                file=sys.stderr,
            )
            return
        raise RuntimeError(
            f'capture preflight failed for {vm_name}; refusing to restart Tart display surface '
            f'during deploy. Fix the VM display out-of-band, then rerun deploy: {exc}'
        ) from exc

guest_shell_ssh_unavailable = set()

def tart_shell(vm_name, shell_command, *, timeout=None, input_bytes=None, check=True):
    ssh_target = guest_supervisor_ssh_targets.get(vm_name) if 'guest_supervisor_ssh_targets' in globals() and vm_name not in guest_shell_ssh_unavailable else None
    if ssh_target and '@' not in str(ssh_target):
        ssh_target = f'admin@{ssh_target}'
    if not ssh_target and vm_name not in guest_shell_ssh_unavailable:
        # tart exec uses a vsock gRPC socket that can die while the guest stays up.
        # tart ip still works in that state; SSH to the vmnet address is the durable shell.
        try:
            ip_result = run([tart, 'ip', vm_name], timeout=8, check=False)
            raw = ip_result.stdout.decode('utf-8', 'replace').strip() if ip_result.stdout else ''
            ip = raw.splitlines()[-1].strip() if raw else ''
            if ip.count('.') == 3 and all(part.isdigit() and 0 <= int(part) <= 255 for part in ip.split('.')):
                ssh_target = f'admin@{ip}'
        except Exception:
            ssh_target = None
    if ssh_target:
        try:
            encoded_command = base64.b64encode(shell_command.encode('utf-8')).decode('ascii')
            runner = (
                'import base64, subprocess, sys; '
                'command = base64.b64decode(sys.argv[1]).decode("utf-8"); '
                'result = subprocess.run(["/bin/sh", "-lc", command], input=sys.stdin.buffer.read(), '
                'stdout=sys.stdout.buffer, stderr=sys.stderr.buffer); '
                'raise SystemExit(result.returncode)'
            )
            remote_command = shlex.join(['python3', '-c', runner, encoded_command])
            ssh_result = run(
                [
                    'ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                    '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
                    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                    '-o', 'ServerAliveCountMax=4', ssh_target, remote_command,
                ],
                input_bytes=input_bytes,
                timeout=timeout,
                check=check,
            )
            # check=False allows a guest command to report failure, but SSH 255 means
            # the transport itself failed and must use the existing Tart recovery path.
            if ssh_result.returncode != 255:
                return ssh_result
            raise RuntimeError('guest SSH transport unavailable')
        except Exception as exc:
            guest_shell_ssh_unavailable.add(vm_name)
            print(
                f'direct guest shell failed for {vm_name} via {ssh_target}: {exc}; falling back to tart exec',
                file=sys.stderr,
            )
    tart_exec_args = [tart, 'exec']
    if input_bytes is not None:
        tart_exec_args.append('-i')
    tart_exec_args.extend([vm_name, '/bin/sh', '-lc', shell_command])
    return run(
        tart_exec_args,
        input_bytes=input_bytes,
        timeout=timeout,
        check=check,
    )

def guest_path_exists(vm_name, path):
    return tart_shell(vm_name, f'test -e {q(path)}', timeout=20, check=False).returncode == 0

def tart_python(vm_name, argv, script_bytes, *, timeout=None, managed_secrets=False, secret_env=None):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, json, os, sys; '
        'has_preamble = sys.argv[1] == "1"; '
        'encoded = sys.argv[2]; '
        'sys.argv = [sys.argv[0], *sys.argv[3:]]; '
        'os.environ.update(json.loads(base64.b64decode(sys.stdin.buffer.readline()))) if has_preamble else None; '
        'exec(compile(base64.b64decode(encoded), "<tart-python>", "exec"))'
    )
    command = shlex.join([
        'python3',
        '-c',
        runner,
        '1' if managed_secrets or secret_env else '0',
        encoded_script,
        *argv,
    ])
    return tart_shell(
        vm_name,
        command,
        input_bytes=managed_secret_preamble_bytes(secret_env) if managed_secrets or secret_env else None,
        timeout=timeout,
    )

guest_supervisor_ssh_targets = {
    str(target.get('vmName') or ''): str(target.get('dns') or '').strip()
    for target in guest_targets
    if target.get('vmName') and target.get('dns')
}
prefer_direct_supervisor_ssh = os.environ.get('HOST_FANOUT_DIRECT_SUPERVISOR_SSH', '1') != '0'
direct_supervisor_ssh_unavailable = set()

def supervisor_python(vm_name, argv, script_bytes, *, timeout=None, allow_tart_fallback=True, preflight_transport=False):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<supervisor-python>", "exec"))'
    )
    tart_command = [tart, 'exec', vm_name, 'python3', '-c', runner, encoded_script, *argv]
    def run_tart_once():
        if preflight_transport:
            ready = run([tart, 'exec', vm_name, 'python3', '-c', 'print("aglit-readonly-transport-ready")'], timeout=15)
            if ready.stdout.decode('utf-8').strip() != 'aglit-readonly-transport-ready':
                raise RuntimeError('Tart Python transport preflight did not verify')
        return run(tart_command, timeout=timeout)
    if prefer_direct_supervisor_ssh and vm_name not in direct_supervisor_ssh_unavailable:
        ssh_target = guest_supervisor_ssh_targets.get(vm_name)
        if ssh_target:
            if '@' not in ssh_target:
                ssh_target = f'admin@{ssh_target}'
            ssh_command = [
                'ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
                '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                '-o', 'ServerAliveCountMax=4', ssh_target,
            ]
            if preflight_transport:
                # Select transport using an independent read-only executable probe.
                # After a mutation begins, failure must never replay its script.
                probe = shlex.join(['python3', '-c', 'print("aglit-readonly-transport-ready")'])
                try:
                    ready = run([*ssh_command, probe], timeout=15)
                    if ready.stdout.decode('utf-8').strip() != 'aglit-readonly-transport-ready':
                        raise RuntimeError('direct Python transport preflight did not verify')
                except Exception:
                    direct_supervisor_ssh_unavailable.add(vm_name)
                    return run_tart_once()
            remote_command = shlex.join(['python3', '-c', runner, encoded_script, *argv])
            try:
                return run([*ssh_command, remote_command], timeout=timeout)
            except Exception as exc:
                if not allow_tart_fallback:
                    raise
                direct_supervisor_ssh_unavailable.add(vm_name)
                probe_detail = str(exc).strip().splitlines()[-1] if str(exc).strip() else type(exc).__name__
                print(
                    f'direct supervisor ssh probe failed for {vm_name} via {ssh_target}: '
                    f'{type(exc).__name__}: {probe_detail[:300]}; falling back to tart exec',
                    file=sys.stderr,
                )
    return run_tart_once()


def guest_deploy_lock_dir(slug):
    return os.path.join(deploy_root, f'.guest-deploy-lock-{slug}')

def acquire_guest_deploy_lock(vm_name, slug, device_name):
    lock_dir = guest_deploy_lock_dir(slug)
    result = tart_shell(
        vm_name,
        f'''
set -e
lock_dir={q(lock_dir)}
now="$(date +%s)"
if mkdir "$lock_dir" 2>/dev/null; then
  printf '%s\\n' "$now" > "$lock_dir/created_at"
  printf '%s\\n' {q(deploy_id)} > "$lock_dir/deploy_id"
  exit 0
fi
created="$(cat "$lock_dir/created_at" 2>/dev/null || stat -f %m "$lock_dir" 2>/dev/null || echo 0)"
case "$created" in
  ''|*[!0-9]*) created=0 ;;
esac
age=$((now - created))
owner="$(cat "$lock_dir/deploy_id" 2>/dev/null || true)"
if [ "$age" -gt {int(GUEST_DEPLOY_LOCK_TTL_SECONDS)} ]; then
  rm -rf "$lock_dir"
  mkdir "$lock_dir"
  printf '%s\\n' "$now" > "$lock_dir/created_at"
  printf '%s\\n' {q(deploy_id)} > "$lock_dir/deploy_id"
  echo "reclaimed stale guest deploy lock for {device_name} (previous deploy $owner, age ${{age}}s)" >&2
  exit 0
fi
echo "another managed deploy is already mutating this guest ({device_name}; owner ${{owner:-unknown}}; age ${{age}}s; ttl {int(GUEST_DEPLOY_LOCK_TTL_SECONDS)}s)" >&2
exit 75
''',
        timeout=20,
        check=False,
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode(errors='replace').strip()
        stdout_text = result.stdout.decode(errors='replace').strip()
        raise RuntimeError(stderr_text or stdout_text or f'guest deploy lock failed with exit {result.returncode}')
    print(f'acquired guest deploy lock for {device_name} [{vm_name}]')
    tart_shell(
        vm_name,
        r'''
set +e
sudo -n sysctl -w kern.ipc.somaxconn=1024 >/dev/null 2>&1 || true
''',
        timeout=15,
        check=False,
    )

def release_guest_deploy_lock(vm_name, slug):
    lock_dir = guest_deploy_lock_dir(slug)
    tart_shell(
        vm_name,
        f'''
lock_dir={q(lock_dir)}
if [ ! -f "$lock_dir/deploy_id" ] || [ "$(cat "$lock_dir/deploy_id" 2>/dev/null || true)" = {q(deploy_id)} ]; then
  rm -rf "$lock_dir"
fi
''',
        timeout=30,
        check=False,
    )

def verify_staged_app_bundle(vm_name, stage_app):
    tart_shell(
        vm_name,
        f'''
set -e
stage_app={q(stage_app)}
test -d "$stage_app"
test -x "$stage_app/Contents/MacOS/Aglit AI"
test -d "$stage_app/Contents/Resources"
if [ -f "$stage_app/Contents/Resources/app.asar" ]; then
  runtime_root="$stage_app/Contents/Resources/app.asar.unpacked"
elif [ -f "$stage_app/Contents/Resources/app/dist/index.html" ]; then
  runtime_root="$stage_app/Contents/Resources/app"
else
  echo "Staged app contains neither packaged app.asar nor unpacked app runtime" >&2
  exit 1
fi
test -x "$runtime_root/dist-electron/desktop-app/bin/screen-capture-helper"
test -x "$runtime_root/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
test -e "$stage_app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper.app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
''',
        timeout=30,
    )

def prune_guest_deploy_cache(vm_name, current_stage_dir):
    # Deploy-time cleanup is intentionally limited to transient staging and backup paths.
    # Immutable runtime generations may still back resumable providers or Chrome-owned native
    # messaging children. The deferred session-aware cleaner owns generation retention.
    tart_shell(
        vm_name,
        f'''
set -e
deploy_root={q(deploy_root)}
current_stage_dir={q(current_stage_dir)}
mkdir -p "$deploy_root/backups"
find "$deploy_root" -maxdepth 1 -type d \\( -name 'deploy-*.stage' -o -name 'manual-canonical-repair-*' \\) ! -path "$current_stage_dir" -exec rm -rf {{}} +
find "$deploy_root/backups" -mindepth 1 -maxdepth 1 -exec rm -rf {{}} +
''',
        timeout=900,
    )

def reclaim_guest_generations_for_space(vm_name):
    # Pre-stage reclaim: the post-success prune never runs if the free-space gate
    # fails first. Keep current/live generations; skip the guest-deploy-lock refusal.
    retention_command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    tart_shell(
        vm_name,
        f'''set -e
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --during-deploy --keep {q(str(max(1, int(os.environ.get("AGLIT_MANAGED_GENERATIONS_KEEP", "1")))))} --min-age-seconds 60
''',
        timeout=900,
    )

def schedule_guest_deploy_cache_prune(vm_name):
    retention_command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    cleanup_script = f'''set -u
deploy_root={q(deploy_root)}
lock_dir="$deploy_root/.deploy-cache-prune.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  owner_pid="$(cat "$lock_dir/owner-pid" 2>/dev/null || true)"
  case "$owner_pid" in
    ''|*[!0-9]*) owner_pid='' ;;
  esac
  if [ -n "$owner_pid" ] && kill -0 "$owner_pid" 2>/dev/null; then
    touch "$lock_dir/rerun"
    exit 0
  fi
  rm -rf "$lock_dir"
  mkdir "$lock_dir" 2>/dev/null || exit 0
fi
printf '%s\\n' "$$" > "$lock_dir/owner-pid"
trap 'rm -rf "$lock_dir"' EXIT HUP INT TERM
/usr/bin/renice 15 -p "$$" >/dev/null 2>&1 || true

path_is_running() {{
  # Chrome owns its native-messaging bridge, so a generation remains live while any process
  # references that generation rather than only while the Electron main binary is running.
  escaped_path="$(printf '%s' "$1/" | sed 's/[][(){{}}.^$*+?|\\/]/\\\\&/g')"
  pgrep -f "$escaped_path" >/dev/null 2>&1
}}

while :; do
  rm -f "$lock_dir/rerun"
  cutoff_epoch="$(($(date +%s) - 60))"
  keep_file="$lock_dir/keep"
  : > "$keep_file"

  for marker in "$deploy_root"/current/*.app-path; do
    [ -f "$marker" ] || continue
    app_path="$(sed -n '1p' "$marker" 2>/dev/null || true)"
    retained_path="${{app_path%/Aglit AI.app}}"
    case "$retained_path" in
      "$deploy_root"/generations/*|"$deploy_root"/*.stage)
        [ -d "$retained_path" ] && printf '%s\\n' "$retained_path" >> "$keep_file"
        ;;
    esac
  done

  for candidate in "$deploy_root"/deploy-*.stage "$deploy_root"/deploy-*.canonical-incoming.app "$deploy_root"/.deploy-*.canonical-incoming.app.*.tmp "$deploy_root"/manual-canonical-repair-* "$deploy_root"/broken-canonical-*.app; do
    [ -d "$candidate" ] || continue
    grep -Fxq "$candidate" "$keep_file" && continue
    candidate_mtime="$(stat -f '%m' "$candidate" 2>/dev/null || echo 0)"
    [ "$candidate_mtime" -le "$cutoff_epoch" ] || continue
    path_is_running "$candidate" && continue
    /usr/bin/nice -n 15 /bin/rm -rf "$candidate"
  done

  if [ -d "$deploy_root/backups" ]; then
    find "$deploy_root/backups" -mindepth 1 -maxdepth 1 -exec stat -f '%m %N' {{}} \\; 2>/dev/null |
      while IFS=' ' read -r candidate_mtime candidate; do
        [ "$candidate_mtime" -le "$cutoff_epoch" ] || continue
        /usr/bin/nice -n 15 /bin/rm -rf "$candidate"
      done
  fi

  # Session-aware retention is off the promotion path. A failed inventory leaves bundles intact.
  python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --keep {q(str(max(1, int(os.environ.get('AGLIT_MANAGED_GENERATIONS_KEEP', '1')))))} || echo "Generation retention deferred; see error above."

  rm -f "$keep_file" "$lock_dir/owner-pid"
  if [ -f "$lock_dir/rerun" ]; then
    continue
  fi
  if rmdir "$lock_dir" 2>/dev/null; then
    trap - EXIT HUP INT TERM
    break
  fi
done
'''
    encoded_script = base64.b64encode(cleanup_script.encode('utf-8')).decode('ascii')
    decoded_command = (
        f"printf '%s' {q(encoded_script)} | /usr/bin/base64 -D | /bin/sh"
    )
    tart_shell(
        vm_name,
        f'''set -e
mkdir -p {q(deploy_root)}
nohup /bin/sh -c {q(decoded_command)} </dev/null > {q(os.path.join(deploy_root, 'deploy-cache-prune.log'))} 2>&1 &
''',
        timeout=20,
    )

def sync_host_app_to_guest(vm_name, guest_stage_dir, http_port, delta_base_app_path=None):
    if delta_unpacked_runtime_only:
        stage_app_path = os.path.join(guest_stage_dir, 'Aglit AI.app')
        base_app_path = delta_base_app_path or target_app
        tart_shell(
            vm_name,
            f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
rm -rf {q(stage_app_path)}
mkdir -p {q(guest_stage_dir)}
if ! /bin/cp -cR {q(base_app_path)} {q(stage_app_path)}; then
  rm -rf {q(stage_app_path)}
  /usr/bin/ditto {q(base_app_path)} {q(stage_app_path)}
fi''',
            timeout=60 * 30,
        )
        backup_asar, backup_unpack_dir, backup_frameworks_dir = patch_guest_staged_app(
            vm_name, stage_app_path, http_port, deploy_id
        )
        # The candidate is an isolated APFS clone. Once its patch succeeds, rollback
        # belongs to the outer staged-app promotion, so retaining per-patch backups
        # inside the signed bundle only makes every later clone and codesign larger.
        finalize_guest_asar_patch(
            vm_name, backup_asar, backup_unpack_dir, backup_frameworks_dir
        )
        return
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    host_candidates_list = resolve_http_gateway_candidates(vm_name)
    host_candidates = ' '.join(host_candidates_list)
    print(
        f'guest payload HTTP candidates for {vm_name}: {host_candidates_list} port {http_port}',
        flush=True,
    )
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
  echo "trying payload HTTP $host_ip:$http_port/$archive_name" >&2
  probe="$(curl --connect-timeout 2 --max-time 5 -sI -o /dev/null -w '%{{http_code}}' "http://$host_ip:$http_port/$archive_name" || true)"
  if [ "$probe" = "000" ] || [ -z "$probe" ]; then
    echo "payload HTTP $host_ip:$http_port unreachable (code=${{probe:-empty}})" >&2
    continue
  fi
  for attempt in 1 2 3; do
    rm -f "$archive_tmp"
    if curl --connect-timeout 5 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
      tar -xf "$archive_tmp" -C "$guest_stage_dir"
      fetched=1
      echo "payload HTTP fetch succeeded from $host_ip:$http_port" >&2
      break
    fi
    echo "payload fetch attempt $attempt from $host_ip failed; retrying" >&2
    sleep 2
  done
  [ "$fetched" = "1" ] && break
done
rm -f "$archive_tmp"
if [ "$fetched" != "1" ]; then
  echo "failed to fetch payload archive from managed host (tried: {host_candidates} port $http_port)" >&2
  exit 1
fi
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
        timeout=60 * 60,
    )

def stream_host_app_to_guest(vm_name, guest_stage_dir):
    guest_stage_app = os.path.join(guest_stage_dir, host_payload_name)
    tart_cmd = [
        tart,
        'exec',
        '-i',
        vm_name,
        '/bin/sh',
        '-lc',
        f'''
set -e
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
guest_stage_dir={q(guest_stage_dir)}
guest_stage_app={q(guest_stage_app)}
mkdir -p "$guest_stage_dir"
rm -rf "$guest_stage_app"
tar -xf - -C "$guest_stage_dir"
test -d "$guest_stage_app"
test -f "$guest_stage_app/Contents/MacOS/Aglit AI"
''',
    ]
    tar_cmd = ['tar', '-cf', '-', '-C', host_payload_root, host_payload_name]
    with maybe_tart_cli_lock(tart_cmd):
        source = subprocess.Popen(
            tar_cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            result = subprocess.run(
                tart_cmd,
                stdin=source.stdout,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=60 * 60,
            )
        except Exception:
            source.kill()
            raise
        finally:
            if source.stdout:
                source.stdout.close()
        _, tar_stderr = source.communicate(timeout=60)
    if source.returncode != 0:
        stderr_text = tar_stderr.decode(errors="replace")[:400]
        raise RuntimeError(f"host tar stream failed ({source.returncode}): {stderr_text}")
    if result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in tart_cmd)
        stdout_text = result.stdout.decode(errors="replace")[:400]
        stderr_text = result.stderr.decode(errors="replace")[:400]
        raise RuntimeError(
            f"command failed ({result.returncode}): {command}\nstdout={stdout_text}\nstderr={stderr_text}"
        )

def guest_free_kib(vm_name):
    result = tart_shell(
        vm_name,
        "df -Pk /Applications | tail -1 | awk '{print $4}'",
        timeout=15,
    )
    value = result.stdout.decode('utf-8').strip()
    return int(value or '0')

def patch_guest_staged_app(vm_name, app_path, http_port, deploy_id):
    host_candidates = ' '.join(resolve_http_gateway_candidates(vm_name))
    bundle_url_path = host_payload_name.replace(' ', '%20')
    target_asar = os.path.join(app_path, 'Contents', 'Resources', 'app.asar')
    temp_asar = f'{target_asar}.incoming-{deploy_id}'
    backup_asar = f'{target_asar}.bak-{deploy_id}'
    target_unpacked_parent = os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked')
    target_resources_dir = os.path.join(app_path, 'Contents', 'Resources')
    plain_runtime_parent = os.path.join(app_path, 'Contents', 'Resources', 'app')
    target_unpacked_subtree = os.path.join(target_unpacked_parent, 'dist-electron')
    temp_unpack_root = f'{target_unpacked_parent}.incoming-{deploy_id}'
    backup_unpack_dir = f'{target_unpacked_subtree}.bak-{deploy_id}'
    temp_unpack_tar = f'{target_unpacked_subtree}.incoming-{deploy_id}.tar'
    target_frameworks_dir = os.path.join(app_path, 'Contents', 'Frameworks')
    backup_frameworks_dir = f'{target_frameworks_dir}.libvips-bak-{deploy_id}'
    temp_frameworks_dir = f'{target_frameworks_dir}.incoming-{deploy_id}'
    temp_frameworks_tar = f'{target_frameworks_dir}.incoming-{deploy_id}.tar'
    tart_shell(
        vm_name,
        f'''
set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
target_asar={q(target_asar)}
target_app_path={q(app_path)}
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
COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_tar" -C "$temp_unpack_root"
test -d "$temp_unpack_root/dist-electron"
if [ {q('1' if delta_unpacked_runtime_only else '0')} = "1" ]; then
  signature_dir="$target_app_path/Contents/_CodeSignature"
  mkdir -p "$signature_dir"
  fetched_signature=0
  for host_ip in {host_candidates}; do
    if curl --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_signature_archive_name}" >/dev/null 2>&1; then
      curl --connect-timeout 3 --max-time 120 -fsL "http://$host_ip:$http_port/{http_signature_archive_name}" -o "$temp_unpack_root/.code-signature.tar"
      COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_root/.code-signature.tar" -C "$signature_dir"
      rm -f "$temp_unpack_root/.code-signature.tar"
      fetched_signature=1
      break
    fi
  done
  if [ "$fetched_signature" != "1" ]; then
    echo "warning: deployer-sealed CodeSignature was not in the runtime delta; guest signature may need a later full bundle" >&2
  fi
  # Preserve native/runtime subtrees that runtime deltas do not own.
  for preserved_path in runtime desktop-app/scripts/vendor; do
    source_path="$target_unpacked_subtree/$preserved_path"
    destination_path="$temp_unpack_root/dist-electron/$preserved_path"
    if [ -e "$source_path" ]; then
      rm -rf "$destination_path"
      mkdir -p "$(dirname "$destination_path")"
      if ! /bin/cp -cR "$source_path" "$destination_path"; then
        /usr/bin/ditto "$source_path" "$destination_path"
      fi
    fi
  done
  # Merge canonical bin entries only when the delta does not provide them. Ordinary JS deltas
  # omit native helpers, while a helper-source change carries freshly signed replacement bytes.
  source_bin="$target_unpacked_subtree/desktop-app/bin"
  destination_bin="$temp_unpack_root/dist-electron/desktop-app/bin"
  if [ -d "$source_bin" ]; then
    mkdir -p "$destination_bin"
    for source_entry in "$source_bin"/*; do
      [ -e "$source_entry" ] || continue
      destination_entry="$destination_bin/$(basename "$source_entry")"
      [ -e "$destination_entry" ] && continue
      if ! /bin/cp -cR "$source_entry" "$destination_entry"; then
        /usr/bin/ditto "$source_entry" "$destination_entry"
      fi
    done
  fi
  # build-info.json is generated before the runtime-only payload intentionally drops unchanged
  # native helpers. Rebind its native artifact entries to the exact helper bytes merged into this
  # isolated candidate so the supervisor can verify the final bundle rather than stale build-host
  # state.
  build_info="$temp_unpack_root/dist-electron/desktop-app/build-info.json"
  native_root="$temp_unpack_root/dist-electron/desktop-app"
  python3 - "$build_info" "$native_root" <<'AGLIT_NATIVE_MANIFEST_PY'
import hashlib
import json
import os
import sys

build_info_path, native_root = sys.argv[1:3]
required_paths = [
    "bin/screen-capture-helper",
    "bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper",
]
with open(build_info_path, "r", encoding="utf-8") as handle:
    build_info = json.load(handle)
files = [
    entry
    for entry in (build_info.get("files") or [])
    if entry.get("path") not in required_paths
]
for relative_path in required_paths:
    artifact_path = os.path.join(native_root, *relative_path.split("/"))
    with open(artifact_path, "rb") as handle:
        artifact_bytes = handle.read()
    files.append({{
        "path": relative_path,
        "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "bytes": len(artifact_bytes),
    }})
build_info["files"] = sorted(files, key=lambda entry: entry.get("path", ""))
temporary_path = f"{{build_info_path}}.native-artifacts.tmp"
with open(temporary_path, "w", encoding="utf-8") as handle:
    json.dump(build_info, handle, indent=2)
    handle.write("\\n")
os.replace(temporary_path, build_info_path)
AGLIT_NATIVE_MANIFEST_PY
fi
if [ -d "$target_unpacked_subtree" ]; then
  mv "$target_unpacked_subtree" "$backup_unpack_dir"
fi
if [ {q('1' if delta_unpacked_runtime_only else '0')} != "1" ]; then
  mv "$target_asar" "$backup_asar"
  mv "$temp_asar" "$target_asar"
fi
mv "$temp_unpack_root/dist-electron" "$target_unpacked_subtree"
if [ {q('1' if delta_unpacked_runtime_only else '0')} = "1" ]; then
  # The currently installed supervisor predates the manifest-root verifier and validates native
  # helpers through app.asar.unpacked/bin. Keep that compatibility root byte-identical to the
  # canonical dist-electron helper tree so this candidate can safely promote the supervisor that
  # removes the legacy lookup. This is a copy of the same attested artifact, not a second source.
  canonical_bin="$target_unpacked_subtree/desktop-app/bin"
  compatibility_bin="$target_unpacked_parent/bin"
  rm -rf "$compatibility_bin"
  mkdir -p "$compatibility_bin"
  for source_entry in "$canonical_bin"/*; do
    [ -e "$source_entry" ] || continue
    if ! /bin/cp -cR "$source_entry" "$compatibility_bin/$(basename "$source_entry")"; then
      /usr/bin/ditto "$source_entry" "$compatibility_bin/$(basename "$source_entry")"
    fi
  done
fi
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
if [ -d "$temp_unpack_root/node_modules/@aglit-ai" ]; then
  mkdir -p "$target_unpacked_parent/node_modules/@aglit-ai"
  for package_dir in "$temp_unpack_root"/node_modules/@aglit-ai/*; do
    [ -d "$package_dir" ] || continue
    package_name="$(basename "$package_dir")"
    rm -rf "$target_unpacked_parent/node_modules/@aglit-ai/$package_name"
    mv "$package_dir" "$target_unpacked_parent/node_modules/@aglit-ai/$package_name"
  done
  rmdir "$temp_unpack_root/node_modules/@aglit-ai" 2>/dev/null || true
  rmdir "$temp_unpack_root/node_modules" 2>/dev/null || true
fi
if [ -d "$temp_unpack_root/node_modules/node-pty" ]; then
  mkdir -p "$target_unpacked_parent/node_modules"
  rm -rf "$target_unpacked_parent/node_modules/node-pty"
  mv "$temp_unpack_root/node_modules/node-pty" "$target_unpacked_parent/node_modules/node-pty"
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
  cp -cR "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron" 2>/dev/null || cp -R "$target_unpacked_subtree" "$plain_runtime_parent/dist-electron"
  if [ -d "$target_unpacked_parent/dist" ]; then
    rm -rf "$plain_runtime_parent/dist"
    cp -cR "$target_unpacked_parent/dist" "$plain_runtime_parent/dist" 2>/dev/null || cp -R "$target_unpacked_parent/dist" "$plain_runtime_parent/dist"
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
    unpacked_parent = os.path.dirname(backup_unpack_dir)
    resources_parent = os.path.dirname(backup_asar)
    tart_shell(
        vm_name,
        f'''set -e
rm -f {q(backup_asar)}
rm -rf {q(backup_unpack_dir)} {q(backup_frameworks_dir)}
find {q(unpacked_parent)} -mindepth 1 -maxdepth 1 -type d -name 'dist-electron.bak-*' -exec rm -rf {{}} +
find {q(resources_parent)} -mindepth 1 -maxdepth 1 -type f -name 'app.asar.bak-*' -delete
''',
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
        [app_path, str(smoke_wait_seconds), str(remote_port), target_app],
        smoke_script,
        timeout=smoke_wait_seconds + 15,
    )

def supervisor_status(vm_name, remote_port):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=5) as response:
    body = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={body[:200]!r}")
    print(body)
'''.encode('utf-8')
    try:
        result = supervisor_python(
            vm_name,
            [str(remote_port)],
            script,
            timeout=40,
            # Preserve the safe-promotion gate when guest SSH is degraded by
            # probing the same localhost endpoint through Tart host control.
            allow_tart_fallback=True,
        )
        return json.loads(result.stdout.decode('utf-8'))
    except Exception as exc:
        probe_detail = str(exc).strip().splitlines()[-1] if str(exc).strip() else type(exc).__name__
        print(
            f'supervisor status probe failed for {vm_name} on port {remote_port}: '
            f'{type(exc).__name__}: {probe_detail[:300]}',
            file=sys.stderr,
        )
        return None

def supervisor_available(vm_name, remote_port, wait_seconds=None):
    wait_budget = wait_seconds if wait_seconds is not None else max(30, smoke_wait_seconds)
    deadline = time.time() + wait_budget
    max_attempts = 2 if wait_seconds is not None and wait_seconds <= 8 else None
    attempts = 0
    while True:
        attempts += 1
        status = supervisor_status(vm_name, remote_port)
        if status and status.get('success') and status.get('supervisor'):
            return True
        if time.time() >= deadline or (max_attempts is not None and attempts >= max_attempts):
            return False
        time.sleep(min(3, max(0, deadline - time.time())))

def assert_no_aglit_tcc_policy_rows(vm_name):
    result = tart_shell(
        vm_name,
        r'''
set -e
query="with stale as (select id from policies where client like 'ai.aglit.%' or display like '%Aglit%' or display like '%Chrome Remote Desktop TCC Permissions%') select (select count(*) from stale) || '|' || (select count(*) from active_policy where policy_id in (select id from stale));"
check_db() {
  db="$1"
  label="$2"
  [ -f "$db" ] || return 0
  if [ -r "$db" ]; then
    output="$(sqlite3 "$db" "$query" 2>/tmp/aglit-tcc-check.err || true)"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
    output="$(sudo -n sqlite3 "$db" "$query" 2>/tmp/aglit-tcc-check.err || true)"
  else
    echo "Skipping unreadable $label TCC policy preflight; sudo is unavailable for $db" >&2
    return 0
  fi
  if [ -z "$output" ]; then
    err="$(cat /tmp/aglit-tcc-check.err 2>/dev/null || true)"
    echo "Skipping $label TCC policy preflight for $db: ${err:-sqlite query returned no output}" >&2
    return 0
  fi
  stale_policies="${output%%|*}"
  stale_active="${output##*|}"
  stale_policies="${stale_policies:-0}"
  stale_active="${stale_active:-0}"
  if [ "$stale_policies" -gt 0 ] || [ "$stale_active" -gt 0 ]; then
    echo "Refusing deploy: $label TCC.db contains Aglit-managed policy metadata (policies=$stale_policies active_policy=$stale_active)." >&2
    echo "Deploy must not mutate TCC.db. Remove only the stale ai.aglit policy metadata from the image out-of-band, then rerun." >&2
    exit 78
  fi
}
check_db "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "user"
check_db "/Library/Application Support/com.apple.TCC/TCC.db" "system"
''',
        timeout=20,
        check=False,
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode(errors='replace').strip()
        stdout_text = result.stdout.decode(errors='replace').strip()
        detail = stderr_text or stdout_text or f'exit code {result.returncode}'
        raise RuntimeError(detail)

def cleanup_unmanaged_aglit_stable_port(vm_name, app_path, remote_port):
    tart_shell(
        vm_name,
        f'''
set +e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
managed_app_path={q(app_path)}
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI --version" | while IFS= read -r pid; do
  [ -n "$pid" ] || continue
  echo "Stopping unmanaged Aglit --version probe pid $pid" >&2
  kill "$pid" >/dev/null 2>&1 || true
done
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  lsof -nP -tiTCP:{int(remote_port)} -sTCP:LISTEN 2>/dev/null | while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    case "$command" in
      *"$managed_app_path/Contents/MacOS/Aglit AI"*)
        echo "Stopping unmanaged Aglit listener on port {int(remote_port)} pid $pid: $command" >&2
        kill "$pid" >/dev/null 2>&1 || true
        ;;
    esac
  done
fi
''',
        timeout=20,
        check=False,
    )

def ensure_guest_managed_supervisor_preflight(vm_name, app_path, remote_port, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids):
    assert_no_aglit_tcc_policy_rows(vm_name)
    cleanup_unmanaged_aglit_stable_port(vm_name, app_path, remote_port)
    if supervisor_available(vm_name, remote_port, wait_seconds=8):
        repair_guest_managed_launch_agent_plist_if_needed(
            vm_name,
            app_path,
            device_id,
            device_name,
            require_two_factor,
            email_task_triggers_enabled,
            managed_workspace_ids,
        )
        ensure_managed_supervisor_workspace_scope(vm_name, remote_port, managed_workspace_ids)
        verify_guest_managed_capture_identity(vm_name)
        return True
    launch_agent = tart_shell(
        vm_name,
        'launchctl print "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1',
        timeout=10,
        check=False,
    )
    if launch_agent.returncode == 0 and (delta_unpacked_runtime_only or not sign_staged_app):
        recovery_source = (
            'signed runtime delta' if delta_unpacked_runtime_only else 'pre-signed full bundle'
        )
        print(
            f'managed supervisor is unhealthy on {vm_name}; staging a '
            f'{recovery_source} canonical recovery'
        )
        return False
    raise RuntimeError(
        f'managed supervisor is unavailable on {vm_name}; refusing deploy because managed mac '
        'rollouts require supervised generation promotion.'
    )

def ensure_managed_supervisor_workspace_scope(vm_name, remote_port, managed_workspace_ids):
    # A healthy listener can still be running with the previous workspace assignment.
    # Read only the expected non-secret setting; never emit the process environment.
    script = r'''
import json
import re
import subprocess
import sys
import urllib.request
port = int(sys.argv[1])
expected = set(json.loads(sys.argv[2]))
req = urllib.request.Request(f'http://127.0.0.1:{port}/__aglit/deploy/status')
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=10) as response:
    supervisor = json.load(response)['supervisor']
pid = (supervisor.get('process') or {}).get('pid')
if not isinstance(pid, int) or pid <= 0:
    raise RuntimeError('Supervisor status does not identify its process')
environment = subprocess.check_output(['ps', 'eww', '-p', str(pid)], text=True)
match = re.search(r'(?:^|\s)AGLIT_MANAGED_WORKSPACE_IDS=([^\s]*)', environment)
actual = set(filter(None, (match.group(1) if match else '').split(',')))
print(json.dumps({'matches': actual == expected}))
'''
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    matches = json.loads(result.stdout.decode('utf-8').strip()).get('matches') is True
    if matches:
        return
    if not allow_active_webrtc_promotion:
        raise RuntimeError('Managed workspace assignment changed; rerun with --allow-active-work-promotion for a controlled supervisor handoff')
    print('Checking active work before activating the corrected managed workspace assignment')
    require_supervisor_safe_for_managed_cutover(
        vm_name, remote_port, 'managed workspace supervisor restart'
    )
    restart_supervisor(vm_name, remote_port)
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    if json.loads(result.stdout.decode('utf-8').strip()).get('matches') is not True:
        raise RuntimeError('Supervisor workspace assignment is still stale after handoff')

def repair_guest_managed_launch_agent_plist_if_needed(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids):
    managed_workspace_ids_csv = ','.join(
        str(workspace_id).strip()
        for workspace_id in (managed_workspace_ids or [])
        if str(workspace_id).strip()
    )
    script = r'''
import os
import plistlib
import sys
from datetime import datetime, timezone

app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids = sys.argv[1:7]
label = 'ai.aglit.desktop.managed'
home = os.path.expanduser('~')
plist_path = os.path.join(home, 'Library', 'LaunchAgents', f'{label}.plist')
log_dir = os.path.join(home, 'Library', 'Logs', 'Aglit AI')
log_path = os.path.join(log_dir, 'managed-supervisor-watchdog.log')
os.makedirs(os.path.dirname(plist_path), exist_ok=True)
os.makedirs(log_dir, exist_ok=True)

canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
normalized_app_path = os.path.normpath(app_path)
staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
expected_app_path = (
    canonical_app
    if staged_marker in normalized_app_path and normalized_app_path.endswith('Aglit AI.app')
    else app_path
)
expected_executable = os.path.join(expected_app_path, 'Contents', 'MacOS', 'Aglit AI')
expected_workdir = os.path.expanduser('~')
expected_resources = os.path.join(app_path, 'Contents', 'Resources', 'workspaces')

payload = {}
if os.path.exists(plist_path):
    try:
        with open(plist_path, 'rb') as handle:
            payload = plistlib.load(handle)
    except Exception:
        payload = {}
env = dict(payload.get('EnvironmentVariables') or {})
program_args = payload.get('ProgramArguments') or []
current_executable = str(program_args[0]) if program_args else ''
current_workdir = str(payload.get('WorkingDirectory') or '')
current_resources = str(env.get('AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT') or '')
expected_worker_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
needs_rewrite = (
    current_executable != expected_executable
    or current_workdir != expected_workdir
    or current_resources != expected_resources
    or env.get('AGLIT_MANAGED_WORKSPACE_IDS') != managed_workspace_ids
    or env.get('AGLIT_MANAGED_DEVICE_ID') != device_id
    or env.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR') != require_two_factor
    or env.get('AGLIT_PUBLIC_API_BASE_URL') != 'https://console.aglit.ai'
    or not expected_worker_public_key
    or env.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY') != expected_worker_public_key
)
if not needs_rewrite:
    print('managed LaunchAgent plist already points at canonical app path')
    raise SystemExit(0)

env.update({
    'NODE_ENV': 'production',
    'AGLIT_RUNTIME_MODE': 'production',
    'AGLIT_IS_PACKAGED': '1',
    'AGLIT_DISABLE_AUTO_UPDATER': '1',
    'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
    'AGLIT_AUTO_INSTALL_UPDATES': '0',
    'AGLIT_MANAGED_DEVICE': '1',
    'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': require_two_factor,
    'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
    'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
    'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
    'AGLIT_MANAGED_APP_RENICE': env.get('AGLIT_MANAGED_APP_RENICE', '1'),
    'AGLIT_MANAGED_APP_NICE': os.environ.get('AGLIT_MANAGED_APP_NICE', '0'),
    'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
    'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
    'AGLIT_SDK_XPC_ONLY': '0',
    'PYTHONDONTWRITEBYTECODE': '1',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
    'AGLIT_MANAGED_DEVICE_ID': device_id,
    'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
    'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
    'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
    'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': expected_resources,
    'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
        os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
    ),
    'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': expected_worker_public_key,
    'AGLIT_USER_DATA_PATH': os.path.expanduser('~/Library/Application Support/Aglit AI'),
})
payload.update({
    'Label': label,
    'ProgramArguments': [
        expected_executable,
        '--aglit-runtime-supervisor',
    ],
    'WorkingDirectory': expected_workdir,
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    'Nice': int(env.get('AGLIT_MANAGED_APP_NICE', '0') or '0'),
    'EnvironmentVariables': env,
    'StandardOutPath': os.path.join(log_dir, 'managed-startup.out.log'),
    'StandardErrorPath': os.path.join(log_dir, 'managed-startup.err.log'),
})
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
stamp = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
message = f'{stamp} repaired managed LaunchAgent plist executable from {current_executable or "<missing>"} to {expected_executable}'
with open(log_path, 'a', encoding='utf-8') as handle:
    handle.write(message + '\n')
print(message)
'''.encode('utf-8')
    tart_python(
        vm_name,
        [
            app_path,
            device_id,
            device_name,
            '1' if require_two_factor else '0',
            '1' if email_task_triggers_enabled else '0',
            managed_workspace_ids_csv,
        ],
        script,
        timeout=30,
        managed_secrets=True,
    )

def verify_guest_managed_capture_identity(vm_name, signing_app_path=None):
    if not managed_macos_tcc_script_bytes:
        raise RuntimeError('managed macOS signing identity verifier was not provided to fanout')
    args = ['--app', target_app, '--verify-only']
    if signing_app_path:
        args.extend(['--signing-app', signing_app_path])
    result = tart_python(
        vm_name,
        args,
        managed_macos_tcc_script_bytes,
        timeout=90,
    )
    output = result.stdout.decode('utf-8', errors='replace').strip()
    print(f'managed macOS capture identity verified for {vm_name}: {output}')

def promotion_failure_classifier_source():
    return r'''def classify_promotion_failure(body, status):
    if not isinstance(body, dict):
        body = {}
    generation = body.get("generation")
    generation = generation if isinstance(generation, dict) else {}
    detail = " ".join(value for value in (body.get("message"), generation.get("lastError")) if isinstance(value, str))
    gate = "unknown"
    for needles, label in (
        (("MCP verification failed", "Candidate MCP", "Candidate packaged SDK", "Cannot find module"), "mcp"),
        (("desktop capture", "Desktop capture", "capture readiness", "capture became ready"), "capture"),
        (("extension", "browser bundle identity"), "extension"),
        (("routed verification", "candidate verification", "generation routing"), "routing"),
        (("invalid_generation_lifecycle_request",), "lifecycle"),
    ):
        if any(needle in detail for needle in needles):
            gate = label
            break
    phase = "unknown"
    if "post-promotion" in detail:
        phase = "post-promotion"
    elif "(candidate," in detail or "before promotion" in detail:
        phase = "candidate"
    code = status if type(status) is int and 100 <= status <= 599 else "unknown"
    reason = ""
    for needle, label in (
        ("content changed without a version bump", "extension-version-reused"),
        ("Managed unpacked source does not match", "extension-source-mismatch"),
        ("Live extension identity does not match", "extension-identity-mismatch"),
        ("Live extension version does not match", "extension-version-not-live"),
        ("Extension native messaging is not connected", "extension-disconnected"),
        ("did not pass automatic installation", "extension-install-not-verified"),
    ):
        if needle in detail:
            reason = f" reason={label}"
            break
    return f"promotion_gate={gate} promotion_phase={phase} status={code}{reason}"
'''


def sanitized_deploy_failure(exc):
    # Never echo run()'s command/encoded script, environment, or arbitrary response body.
    detail = str(exc)
    labels = []
    for needle, label in (
        ('Cannot find module', 'packaged SDK module resolution failed'),
        ('Candidate packaged SDK could not load', 'candidate packaged SDK could not load'),
        ('Permission denied', 'transport authentication denied'),
        ('Connection refused', 'transport connection refused'),
        ('invalid_generation_lifecycle_request', 'invalid generation lifecycle request'),
        ('timed out', 'operation timed out'),
    ):
        if needle in detail:
            labels.append(label)
    for code in (400, 401, 403, 404, 409, 500, 502, 503, 504):
        if f'status={code}' in detail or f'HTTP Error {code}:' in detail:
            labels.append(f'HTTP {code}')
    for gate in ('mcp', 'capture', 'extension', 'routing', 'lifecycle', 'unknown'):
        if f'promotion_gate={gate}' in detail:
            labels.append(f'gate={gate}')
    for phase in ('post-promotion', 'candidate', 'unknown'):
        if f'promotion_phase={phase}' in detail:
            labels.append(f'phase={phase}')
    for reason in ('extension-version-reused', 'extension-source-mismatch', 'extension-identity-mismatch', 'extension-version-not-live', 'extension-disconnected', 'extension-install-not-verified'):
        if f'reason={reason}' in detail:
            labels.append(f'reason={reason}')
    return type(exc).__name__ + ': ' + ('; '.join(labels) or 'details withheld to protect credentials')


def promotion_requires_recovery(vm_name, remote_port, generation_id):
    # A transport attempt alone does not prove that the candidate was ever created.
    # Unknown control state must preserve owners/bundles and never trigger recovery mutations.
    if not generation_id:
        return False
    try:
        status = supervisor_status(vm_name, remote_port)
        supervisor = (status or {}).get('supervisor') or {}
        generations = supervisor.get('generations')
        active_id = supervisor.get('activeGenerationId')
        # Exact active ownership takes precedence over contradictory terminal metadata.
        if active_id == generation_id:
            return True
        requested = generations.get(generation_id) if isinstance(generations, dict) else None
        if not isinstance(requested, dict):
            return False
        active = generations.get(active_id) if isinstance(generations, dict) else None
        health = active.get('lastHealth') if isinstance(active, dict) else None
        if requested.get('status') in ('failed', 'stopped') and active_id and (
            isinstance(health, dict) and health.get('mainOk') is True and health.get('remoteOk') is True
        ):
            # Explicit candidate rejection with a healthy preserved owner cannot turn into
            # successful promotion by waiting. Preserve all owners/bundles and report promptly.
            return False
        return True
    except Exception:
        return False


def generation_promotion_payload(app_path, generation_id):
    # Maintenance permits the explicit controller reload above. Generation promotion
    # still uses the normal health-gated contract; do not reject the maintenance flag.
    return json.dumps({'appPath': app_path, 'generationId': generation_id})

def promote_supervised_generation(vm_name, app_path, remote_port, generation_id):
    payload = generation_promotion_payload(app_path, generation_id)
    script = (promotion_failure_classifier_source() + r'''
import ctypes
import json
import os
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])
payload = json.loads(sys.argv[2])
promote_timeout = int(sys.argv[3])
last_err = None
success = False
def read_status_snapshot():
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
        from urllib.parse import urlsplit
        control_url = urlsplit(req.full_url)
        if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
            import os
            config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
            with open(config_path, "r", encoding="utf-8") as sdk_config:
                control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
            if not control_token:
                raise RuntimeError("SDK credential unavailable; refusing control request")
            req.add_header("x-aglit-sdk-authorization", control_token)
        with urllib.request.urlopen(req, timeout=10) as response:
            status = json.loads(response.read().decode())
        supervisor = status.get("supervisor") or {}
        generations = supervisor.get("generations") or {}
        compact_generations = {
            gen_id: {
                "status": generation.get("status"),
                "pid": generation.get("pid"),
                "mainPort": generation.get("mainPort"),
                "remotePort": generation.get("remotePort"),
                "desktopCaptureReady": generation.get("desktopCaptureReady"),
                "lastError": generation.get("lastError"),
                "lastHealth": generation.get("lastHealth"),
            }
            for gen_id, generation in generations.items()
        }
        return {
            "activeGenerationId": supervisor.get("activeGenerationId"),
            "generations": compact_generations,
        }
    except Exception as status_error:
        return {"statusSnapshotError": f"{type(status_error).__name__}: {status_error}"}

def matching_active_generation():
    requested_app = payload.get("appPath")
    requested_fingerprint = None
    for build_path in (
        os.path.join(requested_app, "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
        os.path.join(requested_app, "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
    ):
        try:
            with open(build_path, "r", encoding="utf-8") as handle:
                requested_fingerprint = json.load(handle).get("fingerprint")
            if requested_fingerprint:
                break
        except (FileNotFoundError, json.JSONDecodeError):
            continue
    if not requested_fingerprint:
        return None

    snapshot = read_status_snapshot()
    active_id = snapshot.get("activeGenerationId")
    active = (snapshot.get("generations") or {}).get(active_id) or {}
    if (
        active.get("status") != "ready"
        or active.get("desktopCaptureReady") is not True
    ):
        return None
    main_port = active.get("mainPort")
    remote_port_for_generation = active.get("remotePort")
    if not isinstance(main_port, int) or not isinstance(remote_port_for_generation, int):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{main_port}/health", timeout=10) as response:
            main_health = json.loads(response.read().decode())
        with urllib.request.urlopen(f"http://127.0.0.1:{remote_port_for_generation}/health", timeout=10) as response:
            remote_health = json.loads(response.read().decode())
    except Exception:
        return None
    active_fingerprint = (main_health.get("buildInfo") or {}).get("fingerprint")
    if (
        main_health.get("status") != "ok"
        or remote_health.get("status") != "ok"
        or main_health.get("generationId") != active_id
        or remote_health.get("generationId") != active_id
        or active_fingerprint != requested_fingerprint
    ):
        return None
    active_app = active.get("appPath")
    if not active_app or os.path.normpath(active_app) != os.path.normpath(requested_app):
        # Matching bytes do not make a different or unknown bundle path safe. Let the supervisor
        # create and promote the requested immutable generation instead of treating an omitted
        # appPath as proof that the active process owns the staged candidate.
        return None
    return {
        "success": True,
        "requestedGenerationId": payload.get("generationId"),
        "activeGenerationId": active_id,
        "generation": active,
        "promotionSkippedMatchingBuild": True,
    }

matching_active = matching_active_generation()
if matching_active:
    print(json.dumps(matching_active))
    success = True

# Promotion is non-idempotent: the supervisor may have consumed the staged app even when the
# client sees a timeout or error response. Inspect persisted supervisor state once, but never
# submit the same staged path a second time and mask the original failure.
attempts = range(1, 2) if not success else ()
for attempt in attempts:
    try:
        body = json.dumps(payload).encode("utf-8")
        sdk_config_path = (
            os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH")
            or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH")
            or os.path.join(
                os.environ.get("AGLIT_SDK_IPC_DIR")
                or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"),
                "sdk-ipc.json",
            )
        )
        with open(sdk_config_path, "r", encoding="utf-8") as sdk_handle:
            promotion_sdk_token = str((json.load(sdk_handle) or {}).get("token") or "").strip()
        if not promotion_sdk_token:
            raise RuntimeError("SDK credential unavailable; refusing promotion")
        req = urllib.request.Request(
            f"http://127.0.0.1:{remote_port}/__aglit/deploy/promote",
            data=body,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-aglit-sdk-authorization": promotion_sdk_token,
            },
            method="POST",
        )
        from urllib.parse import urlsplit
        control_url = urlsplit(req.full_url)
        if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
            import os
            config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
            with open(config_path, "r", encoding="utf-8") as sdk_config:
                control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
            if not control_token:
                raise RuntimeError("SDK credential unavailable; refusing control request")
            req.add_header("x-aglit-sdk-authorization", control_token)
        with urllib.request.urlopen(req, timeout=promote_timeout) as response:
            text = response.read().decode()
            if response.status != 200:
                raise RuntimeError(classify_promotion_failure({}, response.status))
            parsed = json.loads(text)
            active_generation_id = parsed.get("activeGenerationId")
            if parsed.get("success") is not True or active_generation_id != payload.get("generationId"):
                raise RuntimeError("promotion_gate=routing promotion_phase=unknown status=200")
            print(text)
            success = True
            break
    except Exception as error:
        last_err = error
        snapshot = read_status_snapshot()
        requested_id = payload.get("generationId")
        active_generation = (snapshot.get("generations") or {}).get(requested_id) or {}
        if (
            snapshot.get("activeGenerationId") == requested_id
            and active_generation.get("status") in ("ready", "draining")
        ):
            print(json.dumps({
                "success": True,
                "requestedGenerationId": requested_id,
                "activeGenerationId": requested_id,
                "generation": active_generation,
                "promotionResponseRecovered": True,
            }))
            success = True
            break
        if isinstance(error, urllib.error.HTTPError):
            text = error.read().decode()
            try:
                response_body = json.loads(text)
            except Exception:
                response_body = {}
            summary = classify_promotion_failure(response_body, error.code)
            print(json.dumps({"promotionClientError": {"classification": summary}}), flush=True)
            raise RuntimeError(summary) from None
        summary = classify_promotion_failure({"message": str(error)}, None)
        print(json.dumps({"promotionClientError": {"classification": summary}}), flush=True)
        raise RuntimeError(summary) from None
if not success and last_err:
    raise last_err
# success if we broke without raising
''').encode('utf-8')
    promote_timeout = max(30, int(PROMOTE_TIMEOUT_SECONDS))
    result = supervisor_python(
        vm_name,
        [str(remote_port), payload, str(promote_timeout)],
        script,
        timeout=promote_timeout + 90,
        # Promotion consumes the staged path. Recover by reading exact generation state,
        # never by resubmitting the mutation through a second transport.
        allow_tart_fallback=False,
        preflight_transport=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def recovered_canonical_generation_is_ready(vm_name, remote_port, target_app, staged_app, wait_seconds=180):
    deadline = time.time() + max(1, wait_seconds)
    target_norm = os.path.normpath(target_app)
    while time.time() < deadline:
        try:
            status = supervisor_status(vm_name, remote_port)
            supervisor = (status or {}).get('supervisor') or {}
            generations = supervisor.get('generations') or {}
            active_id = supervisor.get('activeGenerationId')
            active = generations.get(active_id) or {}
            active_path = os.path.normpath(active.get('appPath') or '')
            health = active.get('lastHealth') or {}
            active_main_port = int(active.get('mainPort') or 0)
            active_remote_port = int(active.get('remotePort') or 0)
            if (
                active_id
                and active_path == target_norm
                and health.get('ok') is True
                and health.get('mainOk') is True
                and health.get('remoteOk') is True
                and active_main_port > 0
                and active_remote_port > 0
            ):
                script = r'''
import hashlib
import json
import os
import sys
import urllib.request

target_app = sys.argv[1]
staged_app = sys.argv[2]
active_remote_port = int(sys.argv[3])
active_main_port = int(sys.argv[4])

def read_build(path):
    candidates = [
        os.path.join(path, "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
        os.path.join(path, "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
    ]
    build_info = next((candidate for candidate in candidates if os.path.isfile(candidate)), candidates[0])
    with open(build_info, "rb") as handle:
        raw = handle.read()
    parsed = json.loads(raw.decode("utf-8"))
    return {
        "buildId": parsed.get("buildId"),
        "fingerprint": parsed.get("fingerprint"),
        "sha256": hashlib.sha256(raw).hexdigest(),
    }

req = urllib.request.Request(
    f"http://127.0.0.1:{active_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=30000"
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=35) as response:
    readiness = json.loads(response.read().decode())
if not (readiness.get("success") is True and readiness.get("status") == "ready"):
    raise RuntimeError(f"desktop capture not ready: {json.dumps(readiness)[:400]}")

with urllib.request.urlopen(f"http://127.0.0.1:{active_main_port}/health", timeout=10) as response:
    live_health = json.loads(response.read().decode())
live_build_info = live_health.get("buildInfo") if isinstance(live_health, dict) else None
if not isinstance(live_build_info, dict):
    raise RuntimeError(f"live main health missing buildInfo: {json.dumps(live_health)[:400]}")
live_build = {
    "buildId": live_build_info.get("buildId"),
    "fingerprint": live_build_info.get("fingerprint"),
}

print(json.dumps({
    "target": read_build(target_app),
    "staged": read_build(staged_app),
    "live": live_build,
    "readiness": readiness,
}))
'''.encode('utf-8')
                result = supervisor_python(
                    vm_name,
                    [target_app, staged_app, str(active_remote_port), str(active_main_port)],
                    script,
                    timeout=45,
                )
                build = json.loads(result.stdout.decode('utf-8'))
                target_build = build.get('target') or {}
                staged_build = build.get('staged') or {}
                live_build = build.get('live') or {}
                if (
                    target_build.get('fingerprint')
                    and target_build.get('fingerprint') == staged_build.get('fingerprint')
                    and target_build.get('fingerprint') == live_build.get('fingerprint')
                ):
                    print(
                        'supervised promotion recovered to a capture-ready canonical generation '
                        f'{active_id} with matching live build '
                        f'{target_build.get("buildId") or target_build.get("fingerprint")}'
                    )
                    return True
        except Exception as recovery_check_exc:
            print(f'waiting for canonical recovery after uncertain promotion: {recovery_check_exc}')
        time.sleep(2)
    return False

def report_desktop_ready(vm_name, remote_port, generation_id):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
generation_id = sys.argv[2]
body = json.dumps({"generationId": generation_id}).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/report-desktop-ready",
    data=body,
    headers={"Content-Type": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=5) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
'''.encode('utf-8')
    supervisor_python(vm_name, [str(remote_port), generation_id], script, timeout=10)

def restart_supervisor(vm_name, remote_port):
    before = supervisor_status(vm_name, remote_port).get('supervisor') or {}
    capabilities = before.get('capabilities') or {}
    if int(capabilities.get('controllerServiceAdoptionVersion') or 0) < 1:
        raise RuntimeError(
            'running controller cannot preserve its stable listener during service adoption; '
            'refusing the legacy close/exit/reload transition'
        )
    before_pid = (before.get('process') or {}).get('pid')
    script = r'''
import json
import sys
import time
import urllib.request

remote_port = int(sys.argv[1])
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/restart-supervisor",
    data=b"{}",
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=10) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
# The endpoint persists generation state before acknowledging the restart.
time.sleep(0.5)
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port)], script, timeout=20)
    parsed = json.loads(result.stdout.decode('utf-8'))
    after = supervisor_status(vm_name, remote_port).get('supervisor') or {}
    after_pid = (after.get('process') or {}).get('pid')
    if not before_pid or after_pid != before_pid:
        raise RuntimeError('controller service adoption did not preserve the stable listener owner')
    return parsed

def set_managed_supervisor_app_path(vm_name, app_path):
    script = r'''
import os
import plistlib
import sys

app_path = os.path.normpath(sys.argv[1])
label = 'ai.aglit.desktop.managed'
plist_path = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
if not os.path.exists(plist_path):
    raise RuntimeError(f'managed LaunchAgent plist is missing: {plist_path}')
with open(plist_path, 'rb') as handle:
    payload = plistlib.load(handle)
program_args = list(payload.get('ProgramArguments') or [])
if not program_args:
    raise RuntimeError('managed LaunchAgent has no ProgramArguments')
executable = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
if not os.path.isfile(executable):
    raise RuntimeError(f'managed supervisor executable is missing: {executable}')
program_args[0] = executable
payload['ProgramArguments'] = program_args
payload['WorkingDirectory'] = os.path.expanduser('~')
environment = dict(payload.get('EnvironmentVariables') or {})
environment['AGLIT_PUBLIC_API_BASE_URL'] = 'https://console.aglit.ai'
environment['AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT'] = os.path.join(
    app_path, 'Contents', 'Resources', 'workspaces'
)
payload['EnvironmentVariables'] = environment
temporary_path = f'{plist_path}.{os.getpid()}.tmp'
with open(temporary_path, 'wb') as handle:
    plistlib.dump(payload, handle)
os.replace(temporary_path, plist_path)
print(executable)
'''.encode('utf-8')
    supervisor_python(vm_name, [app_path], script, timeout=15)

def preflight_managed_supervisor_handoff(vm_name, candidate_app_path, remote_port, expected_active_id):
    script = r'''
import hashlib
import json
import os
import subprocess
import sys
import urllib.request

candidate_app, remote_port, expected_active_id = sys.argv[1], int(sys.argv[2]), sys.argv[3]
skip_desktop_capture_ready_gate = sys.argv[4] == '1'
uid = str(os.getuid())
domain = f'gui/{uid}'
main_label = 'ai.aglit.desktop.managed'

def read_status(port, control_path='/__aglit/deploy/status', body=None):
    req = urllib.request.Request(
        f'http://127.0.0.1:{port}{control_path}',
        data=json.dumps(body).encode('utf-8') if body is not None else None,
        headers={'content-type': 'application/json'},
    )
    from urllib.parse import urlsplit
    control_url = urlsplit(req.full_url)
    if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
        import os
        config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
        with open(config_path, "r", encoding="utf-8") as sdk_config:
            control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
        if not control_token:
            raise RuntimeError("SDK credential unavailable; refusing control request")
        req.add_header("x-aglit-sdk-authorization", control_token)
    with urllib.request.urlopen(req, timeout=5) as response:
        return json.loads(response.read().decode('utf-8'))

def app_from_executable(executable):
    marker = f'{os.sep}Contents{os.sep}MacOS{os.sep}'
    return executable.split(marker, 1)[0] if marker in executable else ''

def build_identity(app_path):
    candidates = [
        os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'build-info.json'),
        os.path.join(app_path, 'Contents', 'Resources', 'app', 'dist-electron', 'desktop-app', 'build-info.json'),
    ]
    for build_path in candidates:
        try:
            with open(build_path, 'rb') as handle:
                raw = handle.read()
            parsed = json.loads(raw.decode('utf-8'))
            main_bundle = next(
                (entry for entry in (parsed.get('files') or []) if entry.get('path') == 'electron/main.js'),
                {},
            )
            return {
                'buildId': parsed.get('buildId'),
                'fingerprint': parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
                'supervisorFingerprint': parsed.get('supervisorFingerprint') or main_bundle.get('sha256') or parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
                'publisherFingerprint': parsed.get('publisherFingerprint'),
                'path': build_path,
            }
        except (FileNotFoundError, json.JSONDecodeError):
            continue
    raise RuntimeError(f'build-info.json is missing or invalid under {app_path}')

current_status = read_status(remote_port)
current_supervisor = current_status.get('supervisor') or {}
current_process = current_supervisor.get('process') or {}
actual_active_id = current_supervisor.get('activeGenerationId')
active = (current_supervisor.get('generations') or {}).get(actual_active_id) or {}
if not actual_active_id and expected_active_id:
    raise RuntimeError('managed supervisor has no active generation before handoff')
if actual_active_id and actual_active_id != expected_active_id:
    raise RuntimeError(
        f'managed supervisor active generation changed before handoff: '
        f'expected={expected_active_id} actual={actual_active_id}'
    )
if actual_active_id and active.get('desktopCaptureReady') is not True and not skip_desktop_capture_ready_gate:
    # Older generations deployed with capture gating disabled have no saved readiness.
    # Revalidate the real helper instead of making that stale flag block its own repair.
    active_remote_port = int(active.get('remotePort') or 0)
    if active_remote_port <= 0:
        raise RuntimeError(f'active generation {actual_active_id} has no capture probe port')
    probe_request = urllib.request.Request(
        f'http://127.0.0.1:{active_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=45000'
    )
    with urllib.request.urlopen(probe_request, timeout=50) as response:
        capture_probe = json.loads(response.read().decode('utf-8'))
    if capture_probe.get('success') is not True or capture_probe.get('generationId') != actual_active_id:
        raise RuntimeError(f'active generation {actual_active_id} failed live desktop capture readiness')
    # Record only the successful generation-matched probe via the supervisor API,
    # so a preserving controller handoff can retain this verified readiness.
    report = read_status(remote_port, '/__aglit/deploy/report-desktop-ready', {'generationId': actual_active_id})
    if report.get('success') is not True:
        raise RuntimeError(f'could not persist verified capture readiness for {actual_active_id}')
    # Candidate capture remains independently gated during promotion.

loaded = subprocess.run(
    ['launchctl', 'print', f'{domain}/{main_label}'], capture_output=True, text=True, check=True
).stdout
loaded_program = ''
for line in loaded.splitlines():
    stripped = line.strip()
    if stripped.startswith('program = '):
        loaded_program = stripped[len('program = '):]
        break
current_app = str(current_process.get('appPath') or '').strip() or app_from_executable(loaded_program)
if not current_app:
    raise RuntimeError('unable to resolve the currently loaded supervisor app path')
current_build = dict(current_process.get('buildInfo') or {})
if not current_build.get('supervisorFingerprint'):
    current_build = build_identity(current_app)
else:
    current_build['path'] = current_app
candidate_build = build_identity(candidate_app)
current_build['publisherFingerprint'] = (
    (current_supervisor.get('persistentPublisher') or {}).get('fingerprint')
    or current_build.get('publisherFingerprint')
)
installed_build = build_identity(current_app)
installed_bundle_matches = installed_build['supervisorFingerprint'] == current_build['supervisorFingerprint']
if current_build['supervisorFingerprint'] == candidate_build['supervisorFingerprint']:
    print(json.dumps({
        'updateRequired': False,
        'installedBundleMatches': installed_bundle_matches,
        'currentAppPath': current_app,
        'currentBuild': current_build,
        'candidateBuild': candidate_build,
        'activeGenerationId': actual_active_id,
    }))
    raise SystemExit(0)

# The canonical handoff below already restarts the launchd-owned supervisor and
# verifies its exact fingerprint, durable active generation, and capture-ready
# state with rollback. Starting a second Electron app from the hidden stage here
# duplicates that check and is unreliable on macOS (LaunchServices can accept the
# job without ever starting the staged executable). Keep this preflight purely
# deterministic and perform the one real launch from the canonical path.
print(json.dumps({
    'updateRequired': True,
    'installedBundleMatches': installed_bundle_matches,
    'currentAppPath': current_app,
    'currentBuild': current_build,
    'candidateBuild': candidate_build,
    'activeGenerationId': actual_active_id,
}))
raise SystemExit(0)
'''.encode('utf-8')
    result = supervisor_python(
        vm_name,
        [
            candidate_app_path,
            str(remote_port),
            expected_active_id,
            '1' if skip_desktop_capture_ready_gate else '0',
        ],
        script,
        timeout=50,
        allow_tart_fallback=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def managed_controller_idle_probe_source():
    return r'''
import hashlib
import json
import os
import plistlib
import urllib.request
import urllib.error

def idle_snapshot(remote_port):
    config_path = os.environ.get('AGLIT_API_SDK_IPC_CONFIG_PATH') or os.environ.get('AGLIT_SDK_IPC_CONFIG_PATH') or os.path.join(os.environ.get('AGLIT_SDK_IPC_DIR') or os.path.expanduser('~/Library/Application Support/Aglit AI/ipc'), 'sdk-ipc.json')
    with open(config_path) as handle:
        token = json.load(handle)['token']
    def get(port, path):
        headers = {'Connection': 'close'}
        if not path.startswith('/__aglit/deploy/'):
            headers['x-aglit-sdk-authorization'] = token
        request = urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            error.close()
            # Old controllers can misroute authenticated control reads. New
            # controllers explicitly challenge this loopback read with 401.
            if not path.startswith('/__aglit/deploy/') or error.code != 401:
                raise
            request.add_header('x-aglit-sdk-authorization', token)
            with urllib.request.urlopen(request, timeout=10) as response:
                return json.load(response)
    supervisor = get(remote_port, '/__aglit/deploy/status')['supervisor']
    publisher = supervisor.get('persistentPublisher')
    # An unready publisher is required: generation drain cannot prove that a
    # separately owned, ready publisher has no attached viewers.
    if not isinstance(publisher, dict) or publisher.get('ready') is not False:
        return {'safe': False, 'reason': 'publisher-viewer-state-not-idle'}
    active = supervisor.get('activeGenerationId')
    if not active:
        return {'safe': False, 'reason': 'active-generation-missing'}
    owners = []
    for generation in supervisor['generations'].values():
        pid = generation.get('pid')
        if not pid:
            continue
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            continue
        port = generation.get('mainPort')
        if not port:
            return {'safe': False, 'reason': 'live-generation-drain-missing'}
        drain = get(port, '/system/deploy/drain-status')
        if (drain.get('success') is not True or drain.get('activeTaskRuns') != [] or
            any(type(drain.get(key)) is not int or drain[key] != 0 for key in
                ('activeProviderInvocations', 'activeWebRtcSessions', 'unknownProviderLinkages'))):
            return {'safe': False, 'reason': 'live-generation-work-or-unknown'}
        owners.append([generation['id'], pid, port])
    if not owners or not any(owner[0] == active for owner in owners):
        return {'safe': False, 'reason': 'active-owner-unverified'}
    plist_path = os.path.expanduser('~/Library/LaunchAgents/ai.aglit.desktop.managed.plist')
    with open(plist_path, 'rb') as handle:
        raw = handle.read()
    return {'safe': True, 'activeGenerationId': active,
            'controllerPid': supervisor['process']['pid'], 'owners': sorted(owners),
            'launchConfigSha256': hashlib.sha256(raw).hexdigest()}
'''

def managed_controller_idle_snapshot(vm_name, remote_port):
    source = managed_controller_idle_probe_source() + '\nimport sys\nprint(json.dumps(idle_snapshot(int(sys.argv[1]))))\n'
    try:
        result = supervisor_python(vm_name, [str(remote_port)], source.encode('utf-8'), timeout=60)
        return json.loads(result.stdout.decode('utf-8'))
    except Exception:
        # Unknown state preserves the existing controller and live listeners.
        return {'safe': False, 'reason': 'idle-drain-unavailable'}

def reload_managed_supervisor_launch_agent(vm_name, idle_evidence=None, remote_port=None):
    script = managed_controller_idle_probe_source() + r'''
import os
import subprocess
import sys
if len(sys.argv) > 1:
    expected = json.loads(sys.argv[2])
    observed = idle_snapshot(int(sys.argv[1]))
    if not observed.get('safe') or observed != expected:
        raise RuntimeError('controller owner, active generation, configuration, or work changed before idle reload')

uid = str(os.getuid())
label = 'ai.aglit.desktop.managed'
domain = f'gui/{uid}'
service = f'{domain}/{label}'
plist_path = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
import time
with open(plist_path, 'rb') as handle:
    expected_program = plistlib.load(handle)['ProgramArguments'][0]
subprocess.run(['launchctl', 'bootout', service], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# bootout acknowledges before an exiting job has actually been removed. Do not
# mistake that old job for a watchdog-loaded replacement after bootstrap fails.
deadline = time.monotonic() + 30
while True:
    loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True)
    if loaded.returncode != 0:
        break
    if time.monotonic() >= deadline:
        raise RuntimeError('previous managed LaunchAgent did not disappear; refusing ambiguous reload')
    time.sleep(0.25)
subprocess.run(['launchctl', 'enable', service], check=True)
result = subprocess.run(['launchctl', 'bootstrap', domain, plist_path], capture_output=True, text=True)
# A watchdog may bootstrap after disappearance. Accept only the configured
# program with a live replacement PID, never an exiting original owner.
deadline = time.monotonic() + 30
while True:
    loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True)
    fields = {}
    if loaded.returncode == 0:
        for line in loaded.stdout.splitlines():
            key, separator, value = line.strip().partition(' = ')
            if separator and key in ('program', 'pid'):
                fields[key] = value
        pid = int(fields.get('pid') or 0)
        if fields.get('program') != expected_program:
            raise RuntimeError('replacement LaunchAgent program does not match reviewed configuration')
        if pid and len(sys.argv) > 1 and pid == expected['controllerPid']:
            raise RuntimeError('bootstrap retained the previous exiting owner')
        if pid:
            try:
                os.kill(pid, 0)
            except PermissionError:
                # EPERM proves the exact launchd-reported PID exists but belongs
                # to another GUI identity. It is not a failed bootstrap.
                pass
            break
    if time.monotonic() >= deadline:
        raise RuntimeError('bootstrap did not establish a verified replacement managed owner')
    time.sleep(0.25)
subprocess.run(['launchctl', 'kickstart', service], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
'''
    script = script.encode('utf-8')
    arguments = [str(remote_port), json.dumps(idle_evidence)] if idle_evidence is not None else []
    supervisor_python(vm_name, arguments, script, timeout=120, allow_tart_fallback=False, preflight_transport=True)

def read_loaded_managed_supervisor_identity(vm_name):
    script = r'''
import hashlib
import json
import os
import subprocess

service = f'gui/{os.getuid()}/ai.aglit.desktop.managed'
loaded = subprocess.run(['launchctl', 'print', service], capture_output=True, text=True, check=True).stdout
program = ''
for line in loaded.splitlines():
    stripped = line.strip()
    if stripped.startswith('program = '):
        program = stripped[len('program = '):]
        break
marker = f'{os.sep}Contents{os.sep}MacOS{os.sep}'
app_path = program.split(marker, 1)[0] if marker in program else ''
if not app_path:
    raise RuntimeError('unable to resolve loaded managed supervisor app path')
for build_path in [
    os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'build-info.json'),
    os.path.join(app_path, 'Contents', 'Resources', 'app', 'dist-electron', 'desktop-app', 'build-info.json'),
]:
    try:
        with open(build_path, 'rb') as handle:
            raw = handle.read()
        parsed = json.loads(raw.decode('utf-8'))
        main_bundle = next(
            (entry for entry in (parsed.get('files') or []) if entry.get('path') == 'electron/main.js'),
            {},
        )
        print(json.dumps({
            'appPath': app_path,
            'supervisorFingerprint': parsed.get('supervisorFingerprint') or main_bundle.get('sha256') or parsed.get('fingerprint') or hashlib.sha256(raw).hexdigest(),
        }))
        raise SystemExit(0)
    except (FileNotFoundError, json.JSONDecodeError):
        continue
raise RuntimeError(f'build-info.json is missing or invalid under {app_path}')
'''.encode('utf-8')
    result = supervisor_python(vm_name, [], script, timeout=10)
    return json.loads(result.stdout.decode('utf-8'))

def verify_managed_supervisor_handoff(vm_name, remote_port, expected_active_id, expected_fingerprint, allow_kickstart=False, allow_generation_recovery=False):
    # A cold Electron supervisor must hydrate the preserved generation, tunnel, and publisher.
    # Keep the identity/continuity gates strict while allowing realistic managed-VM startup time.
    deadline = time.time() + 180
    last_error = None
    last_kickstart_at = 0
    while time.time() < deadline:
        try:
            status = supervisor_status(vm_name, remote_port)
            supervisor = (status or {}).get('supervisor') or {}
            process_status = supervisor.get('process') or {}
            build_info = process_status.get('buildInfo') or {}
            reported_fingerprint = build_info.get('supervisorFingerprint')
            if not reported_fingerprint:
                reported_fingerprint = read_loaded_managed_supervisor_identity(vm_name).get(
                    'supervisorFingerprint'
                )
            active_generation_id = supervisor.get('activeGenerationId')
            active = (supervisor.get('generations') or {}).get(active_generation_id) or {}
            health = active.get('lastHealth') or {}
            if (
                (active_generation_id == expected_active_id or (allow_generation_recovery and bool(active_generation_id)))
                and reported_fingerprint == expected_fingerprint
                and process_status.get('standby') is not True
                and health.get('mainOk') is True
                and health.get('remoteOk') is True
                and (
                    active.get('desktopCaptureReady') is True
                    or skip_desktop_capture_ready_gate
                )
            ):
                return status
            last_error = RuntimeError(
                f'identity/continuity mismatch: pid={process_status.get("pid")}, '
                f'build={reported_fingerprint}, expectedActive={expected_active_id}, '
                f'active={supervisor.get("activeGenerationId")}, '
                f'mainOk={health.get("mainOk")}, remoteOk={health.get("remoteOk")}, '
                f'desktopCaptureReady={active.get("desktopCaptureReady")}'
            )
        except Exception as error:
            last_error = error
            if allow_kickstart and time.time() - last_kickstart_at >= 8:
                tart_shell(
                    vm_name,
                    'launchctl kickstart -k "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1 || true',
                    timeout=10,
                    check=False,
                )
                last_kickstart_at = time.time()
        time.sleep(1)
    raise RuntimeError(f'supervisor handoff verification failed: {last_error}')

def supervisor_supports_safe_promotion(vm_name, remote_port, status=None, canonical_preserved=False):
    if status is None:
        status = supervisor_status(vm_name, remote_port)
    supervisor = (status or {}).get('supervisor') or {}
    capabilities = supervisor.get('capabilities') or {}
    active_id = supervisor.get('activeGenerationId')
    active = (supervisor.get('generations') or {}).get(active_id) or {}
    health = active.get('lastHealth') or {}
    # Continuity v1 promotes a separately staged immutable bundle without committing
    # canonical replacement while a live active generation exists. Recovery v2 remains
    # mandatory for missing-active recovery or any canonical bundle replacement.
    live_immutable_promotion = (
        canonical_preserved
        and bool(active_id)
        and active.get('status') == 'ready'
        and int(active.get('pid') or 0) > 0
        and bool(active.get('appPath'))
        and health.get('ok') is True
        and health.get('mainOk') is True
        and health.get('remoteOk') is True
    )
    return (
        capabilities.get('preservesUnpromotedCandidates') is True
        and capabilities.get('protectsInFlightPromotionFromReaping') is True
        and capabilities.get('durablePromotionState') is True
        and int(capabilities.get('mcpCanaryVerifyTimeoutMs') or 0) >= 120000
        and int(capabilities.get('pinnedMcpSdkConfigVersion') or 0) >= 1
        and int(capabilities.get('stableSdkHttpPublicationVersion') or 0) >= 2
        and int(capabilities.get('managedChromeExtensionReadinessVersion') or 0) >= 2
        and int(capabilities.get('retiredGenerationProfileRetentionVersion') or 0) >= 1
        and int(capabilities.get('activeWorkCutoverContinuityVersion') or 0) >= 1
        and (int(capabilities.get('immutableBundleRecoveryVersion') or 0) >= 2 or live_immutable_promotion)
    )

def reap_supervisor(vm_name, remote_port, force=False):
    script = r'''
import json
import sys
import urllib.request

remote_port = int(sys.argv[1])
force = sys.argv[2] == "1"
body = json.dumps({"force": force}).encode("utf-8")
req = urllib.request.Request(
    f"http://127.0.0.1:{remote_port}/__aglit/deploy/reap",
    data=body,
    headers={"Content-Type": "application/json", "Accept": "application/json"},
    method="POST",
)
from urllib.parse import urlsplit
control_url = urlsplit(req.full_url)
if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
    import os
    config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
    with open(config_path, "r", encoding="utf-8") as sdk_config:
        control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
    if not control_token:
        raise RuntimeError("SDK credential unavailable; refusing control request")
    req.add_header("x-aglit-sdk-authorization", control_token)
with urllib.request.urlopen(req, timeout=60) as response:
    text = response.read().decode()
    if response.status != 200:
        raise RuntimeError(f"status={response.status} body={text[:400]!r}")
    print(text)
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port), '1' if force else '0'], script, timeout=75)
    return json.loads(result.stdout.decode('utf-8'))

def supervisor_safe_for_managed_cutover(vm_name, remote_port):
    script = r'''
import json
import os
import sys
import time
import urllib.error
import urllib.request

remote_port = int(sys.argv[1])

def read_json_with_retry(url, timeout=5, wait_seconds=45, headers=None):
    deadline = time.time() + wait_seconds
    last_error = None
    while True:
        try:
            req = urllib.request.Request(url, headers=headers or {})
            from urllib.parse import urlsplit
            control_url = urlsplit(req.full_url)
            if control_url.hostname in ("127.0.0.1", "localhost", "::1") and control_url.path.startswith("/__aglit/deploy/"):
                import os
                config_path = (os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH") or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH") or os.path.join(os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser("~/Library/Application Support/Aglit AI/ipc"), "sdk-ipc.json"))
                with open(config_path, "r", encoding="utf-8") as sdk_config:
                    control_token = str((json.load(sdk_config) or {}).get("token") or "").strip()
                if not control_token:
                    raise RuntimeError("SDK credential unavailable; refusing control request")
                req.add_header("x-aglit-sdk-authorization", control_token)
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.loads(response.read().decode())
        except (OSError, urllib.error.URLError, TimeoutError) as error:
            last_error = error
            if time.time() >= deadline:
                raise RuntimeError(f"timed out waiting for {url}: {last_error}") from error
            time.sleep(2)

status = read_json_with_retry(f"http://127.0.0.1:{remote_port}/__aglit/deploy/status")
supervisor = status.get("supervisor") or {}
active_id = supervisor.get("activeGenerationId")
if not active_id:
    print(json.dumps({"safe": True, "reason": "no-active-generation"}))
    raise SystemExit(0)
generation = (supervisor.get("generations") or {}).get(active_id) or {}
active_main_port = int(generation.get("mainPort") or 0)
if not active_main_port:
    print(json.dumps({
        "safe": False,
        "activeGenerationId": active_id,
        "reason": "active-generation-main-port-unknown",
    }))
    raise SystemExit(0)
config_path = (
    os.environ.get("AGLIT_API_SDK_IPC_CONFIG_PATH")
    or os.environ.get("AGLIT_SDK_IPC_CONFIG_PATH")
    or os.path.join(
        os.environ.get("AGLIT_SDK_IPC_DIR") or os.path.expanduser(
            "~/Library/Application Support/Aglit AI/ipc"
        ),
        "sdk-ipc.json",
    )
)
try:
    with open(config_path, "r", encoding="utf-8") as handle:
        sdk_token = str((json.load(handle) or {}).get("token") or "").strip()
except (OSError, ValueError, TypeError) as error:
    raise RuntimeError("active generation SDK credential unavailable; refusing cutover") from error
if not sdk_token:
    raise RuntimeError("active generation SDK credential unavailable; refusing cutover")
drain = read_json_with_retry(
    f"http://127.0.0.1:{active_main_port}/system/deploy/drain-status",
    wait_seconds=15,
    headers={"x-aglit-sdk-authorization": sdk_token},
)
active_provider_invocations = int(drain.get("activeProviderInvocations") or 0)
active_webrtc_sessions = int(drain.get("activeWebRtcSessions") or 0)
active_task_runs = drain.get("activeTaskRuns") or []
unknown_provider_linkages = int(drain.get("unknownProviderLinkages") or 0)
safe = (
    drain.get("success") is True
    and active_provider_invocations == 0
    and active_webrtc_sessions == 0
    and len(active_task_runs) == 0
    and unknown_provider_linkages == 0
)
print(json.dumps({
    "safe": safe,
    "activeGenerationId": active_id,
    "activeMainPort": active_main_port,
    "drain": drain,
    "blockingReasons": [
        reason
        for reason, blocked in (
            ("active-provider-invocations", active_provider_invocations > 0),
            ("active-webrtc-sessions", active_webrtc_sessions > 0),
            ("active-task-runs", len(active_task_runs) > 0),
            ("unknown-provider-linkages", unknown_provider_linkages > 0),
        )
        if blocked
    ],
}))
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(remote_port)], script, timeout=15)
    data = json.loads(result.stdout.decode('utf-8'))
    return bool(data.get('safe')), data

def require_supervisor_safe_for_managed_cutover(vm_name, remote_port, action):
    safe, evidence = supervisor_safe_for_managed_cutover(vm_name, remote_port)
    if not safe:
        raise RuntimeError(
            f'refusing {action} while active work is attached: '
            + json.dumps(evidence, sort_keys=True)
        )
    return evidence

def stop_guest_managed_runtime_for_cutover(vm_name, app_path):
    tart_shell(
        vm_name,
        f'''
set +e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
pkill -TERM -f {q(app_path + '/Contents/MacOS/Aglit AI')} >/dev/null 2>&1 || true
pkill -TERM -f '/Applications/.aglit-deploys/backups/Aglit AI-.*\\.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -TERM -f '/Applications/.aglit-deploys/generations/.*/Aglit AI\\.app/Contents/MacOS/Aglit AI' >/dev/null 2>&1 || true
pkill -TERM -f 'chrome-native-host' >/dev/null 2>&1 || true
sleep 3
''',
        timeout=20,
    )

def wait_for_public_alias_health(device_id, device_name, vm_name, generation_id):
    if skip_desktop_capture_ready_gate:
        print(f'skipping public alias health gate for {device_name} [{vm_name}]')
        return
    external_health_url = f"https://{device_id}-api.aglit.ai/remote-access/api/health"
    deadline = time.time() + max(60, smoke_wait_seconds)
    last_error = ""
    attempt = 0
    while time.time() < deadline:
        attempt += 1
        try:
            result = subprocess.run(
                [
                    "/usr/bin/curl",
                    "-fsS",
                    "--max-time",
                    "15",
                    "-H",
                    "Accept: application/json",
                    external_health_url,
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
            if result.returncode != 0:
                raise RuntimeError(
                    f"curl exit={result.returncode} stderr={result.stderr.strip()[:300]!r}"
                )
            body = result.stdout
            parsed = json.loads(body)
            upstream = parsed.get("upstreamHealth") if isinstance(parsed.get("upstreamHealth"), dict) else parsed
            runtime = upstream.get("runtime") if isinstance(upstream.get("runtime"), dict) else parsed.get("runtime")
            generation_health = parsed.get("generationHealth") if isinstance(parsed.get("generationHealth"), dict) else None
            status_ok = parsed.get("status") == "ok" and (
                not isinstance(upstream, dict) or upstream.get("status", "ok") == "ok"
            )
            supervisor_ok = (
                parsed.get("server") == "deploy-supervisor"
                and isinstance(generation_health, dict)
                and generation_health.get("remoteOk") is True
            )
            reported_active_generation = parsed.get("activeGenerationId") or (
                upstream.get("activeGenerationId") if isinstance(upstream, dict) else None
            )
            supervisor_generation_ok = (
                reported_active_generation == generation_id
                and isinstance(generation_health, dict)
                and generation_health.get("mainGenerationId") == generation_id
                and generation_health.get("remoteGenerationId") == generation_id
            )
            direct_generation_ok = (
                parsed.get("generationId") == generation_id
                or (
                    isinstance(upstream, dict)
                    and upstream.get("generationId") == generation_id
                )
            )
            reported_device_id = runtime.get("deviceId") if isinstance(runtime, dict) else ""
            device_ok = not reported_device_id or reported_device_id == device_id
            direct_ok = parsed.get("server") != "deploy-supervisor" and status_ok
            if device_ok and (
                (supervisor_ok and supervisor_generation_ok)
                or (direct_ok and direct_generation_ok)
            ):
                print(
                    f'public alias health is ready for {device_name} [{vm_name}] '
                    f'({device_id}) after supervised generation {generation_id}'
                )
                return
            last_error = f"unexpected health body={body[:300]!r}"
        except Exception as exc:
            last_error = str(exc)
        print(
            f'waiting for public alias health after supervised generation {generation_id} '
            f'for {device_id} (attempt {attempt}): {last_error}',
            file=sys.stderr,
        )
        time.sleep(5)
    raise RuntimeError(
        f'public alias did not become healthy after supervised generation {generation_id} '
        f'for {device_id}: {last_error}'
    )

def recover_unhealthy_supervisor_with_staged_app(vm_name, stage_app, target_app, backup_app, remote_port):
    # The candidate is already signed, prewarmed, and staged atomically. Recovery
    # must not depend on transient runtime activity or controller bookkeeping.
    install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app)
    set_managed_supervisor_app_path(vm_name, target_app)
    reload_managed_supervisor_launch_agent(vm_name)


def install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
rm -rf {q(backup_app)}
/usr/bin/python3 - {q(stage_app)} {q(target_app)} {q(backup_app)} <<'AGLIT_ATOMIC_SWAP_PY'
import ctypes
import os
import sys

stage_app, target_app, backup_app = sys.argv[1:4]
if not os.path.isdir(stage_app):
    raise RuntimeError(f'managed deploy stage is missing: {stage_app}')
if not os.path.isdir(target_app):
    os.replace(stage_app, target_app)
    raise SystemExit(0)

AT_FDCWD = -2
RENAME_SWAP = 0x00000002
libc = ctypes.CDLL(None, use_errno=True)
renameatx_np = libc.renameatx_np
renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameatx_np.restype = ctypes.c_int
if renameatx_np(
    AT_FDCWD,
    os.fsencode(stage_app),
    AT_FDCWD,
    os.fsencode(target_app),
    RENAME_SWAP,
) != 0:
    error_number = ctypes.get_errno()
    raise OSError(error_number, os.strerror(error_number), stage_app, target_app)
os.replace(stage_app, backup_app)
AGLIT_ATOMIC_SWAP_PY
''',
        timeout=600,
    )

def restore_supervised_canonical_app(vm_name, target_app, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
if [ -d {q(backup_app)} ]; then
  /usr/bin/python3 - {q(target_app)} {q(backup_app)} <<'AGLIT_ATOMIC_SWAP_PY'
import ctypes
import os
import shutil
import sys

target_app, backup_app = sys.argv[1:3]
AT_FDCWD = -2
RENAME_SWAP = 0x00000002
libc = ctypes.CDLL(None, use_errno=True)
renameatx_np = libc.renameatx_np
renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
renameatx_np.restype = ctypes.c_int
if renameatx_np(
    AT_FDCWD,
    os.fsencode(target_app),
    AT_FDCWD,
    os.fsencode(backup_app),
    RENAME_SWAP,
) != 0:
    error_number = ctypes.get_errno()
    raise OSError(error_number, os.strerror(error_number), target_app, backup_app)
shutil.rmtree(backup_app)
AGLIT_ATOMIC_SWAP_PY
fi
''',
        timeout=600,
    )

def finalize_supervised_canonical_app(vm_name, stage_dir, backup_app):
    tart_shell(
        vm_name,
        f'''
set -e
echo "Preserving supervised deploy stage until a later cache prune: {q(stage_dir)}"
if [ -d {q(backup_app)} ]; then
  echo "Preserving previous managed app backup during supervisor drain: {q(backup_app)}"
fi
''',
        timeout=30,
    )

def refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(vm_name, generation_app_path, target_app, backup_app):
    if not generation_app_path or os.path.normpath(generation_app_path) == os.path.normpath(target_app):
        return
    tart_shell(
        vm_name,
        f'''
set -e
uid="$(id -u)"
label="ai.aglit.desktop.managed"
target_app={q(target_app)}
generation_app_path={q(generation_app_path)}
backup_app={q(backup_app)}
expected_program="$target_app/Contents/MacOS/Aglit AI"
current_program="$(launchctl print "gui/$uid/$label" 2>/dev/null | /usr/bin/sed -n 's/^\\s*program = //p' | /usr/bin/head -1 || true)"
target_build_info="$target_app/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
generation_build_info="$generation_app_path/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
case "$current_program" in
  "$expected_program")
    echo "Deferring canonical app refresh because the managed LaunchAgent is currently running from the canonical app path."
    exit 0
    ;;
esac
if [ ! -d "$generation_app_path" ]; then
  echo "Cannot refresh canonical app; promoted generation app is missing: $generation_app_path" >&2
  exit 0
fi
tmp_app="$target_app.refreshing-$$"
rm -rf "$tmp_app" "$backup_app"
/usr/bin/ditto "$generation_app_path" "$tmp_app"
if [ -d "$target_app" ]; then
  mv "$target_app" "$backup_app"
fi
mv "$tmp_app" "$target_app"
echo "Refreshed canonical managed app from promoted generation because supervisor program/build was stale: ${{current_program:-<unknown>}}"
''',
        timeout=120,
    )

def seed_remote_access_device(vm_name, device_id, device_name, require_two_factor):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name, '1' if require_two_factor else '0'],
        system_settings_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
    )

def seed_managed_trusted_apps(vm_name):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        trusted_apps_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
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

known_ids = ["bbobmchijgohbkajmidhccpdgmdfinno", "eachkimkigjndnpfnaonddkfhpmahpkf", "iofbnhmcehcinljmjnjgmneadmpjchag"]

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

extension_ids = sorted(set(known_ids))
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
/usr/bin/python3 "$tmp_script" || echo "Skipping Chrome file URL policy install; policy maintenance is non-fatal" >&2
rm -f "$tmp_script"
''',
        timeout=20,
    )

def verify_guest_model_gateway(vm_name):
    # Run before touching serving runtime/configuration. Liveness is not readiness:
    # candidate reverse tunnels must never become production model dependencies.
    script = b'''
import ipaddress
import json
import os
import urllib.parse
import urllib.request

config = os.path.expanduser('~/.aglit-ai/codex-proxy.env')
if not os.path.isfile(config):
    # Demo runtimes use the authenticated Aglit provider directly, without this signer.
    # Their runtime readiness gates still apply; do not invent a second proxy dependency.
    print(json.dumps({'signerGateApplicable': False, 'reason': 'no_standalone_signer'}))
    raise SystemExit(0)
with urllib.request.urlopen('http://127.0.0.1:49281/health', timeout=10) as response:
    health = json.load(response)
target = urllib.parse.urlsplit(health.get('targetBaseUrl') or '')
host = (target.hostname or '').lower().rstrip('.')
try:
    ipaddress.ip_address(host)
    numeric_host = True
except ValueError:
    numeric_host = False
if (target.scheme != 'https' or not host or numeric_host or target.username or target.password
        or target.port not in (None, 443) or target.path not in ('', '/') or target.query or target.fragment
        or '.' not in host or host.endswith(('.localhost', '.local', '.internal', '.test', '.invalid', '.dev', '.trycloudflare.com'))):
    raise RuntimeError('Production model gateway must be durable HTTPS DNS, not a candidate/local tunnel; refusing rollout')
# Check the effective loaded POST route without spending model quota. The local
# signer rewrites this to the authenticated public /api/models/v1/preflight route.
request = urllib.request.Request('http://127.0.0.1:49281/backend-api/codex/preflight',
    data=b'{}', headers={'Content-Type': 'application/json',
        'User-Agent': 'aglit-managed-readiness/1.0'})
with urllib.request.urlopen(request, timeout=15) as response:
    if (response.status != 204 or
            response.headers.get('x-aglit-model-gateway-preflight') != 'ready'):
        raise RuntimeError('Model gateway POST preflight failed; refusing rollout')
print(json.dumps({'modelGatewayReady': True, 'gatewayHost': host, 'preflight': True}))
'''
    tart_python(vm_name, [], script, timeout=75)

def configure_guest_demo_model_provider(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    script_b64 = guest.get('demoModelProviderScriptBase64')
    if not script_b64:
        raise RuntimeError('Demo model-provider setup is missing; refusing rollout')
    tart_python(vm_name, [], base64.b64decode(script_b64), timeout=60)

def verify_guest_demo_isolation(vm_name, guest, app_path=None, replacement_preflight=False):
    if guest.get('sourceAccess') != 'demo-only':
        return
    script_b64 = guest.get('demoIsolationScriptBase64')
    if not script_b64:
        raise RuntimeError('Demo isolation audit is missing; refusing rollout')
    args = [app_path] if app_path else []
    if replacement_preflight:
        if guest.get('demoCleanReplacementVerified') is not True:
            raise RuntimeError('Demo migration requires a locally audited full signed replacement')
        args.append('--clean-replacement-preflight')
    result = tart_python(vm_name, args, base64.b64decode(script_b64), timeout=90)
    if replacement_preflight:
        guest['demoSourceRemediationRequired'] = json.loads(result.stdout.decode('utf-8')).get('cleanReplacementRequired') is True

def complete_guest_demo_replacement(vm_name, guest, generation_app_path, generation_id, backup_app, canonical_replaced=False):
    if guest.get('sourceAccess') != 'demo-only':
        return
    verify_guest_demo_isolation(vm_name, guest, generation_app_path)
    if guest.get('demoSourceRemediationRequired') and not canonical_replaced:
        if not allow_active_webrtc_promotion:
            raise RuntimeError('Demo source remediation needs the existing explicit supervisor maintenance handoff')
        port = int(guest.get('supervisorPort') or 49118)
        handoff = preflight_managed_supervisor_handoff(vm_name, generation_app_path, port, generation_id)
        fingerprint = (handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
        # The replacement generation is already healthy. Move the controller through
        # the existing verified handoff before refreshing its old canonical bundle.
        set_managed_supervisor_app_path(vm_name, generation_app_path)
        require_supervisor_safe_for_managed_cutover(
            vm_name, port, 'demo replacement supervisor restart'
        )
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
        refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(
            vm_name, generation_app_path, target_app, backup_app
        )
        verify_guest_demo_isolation(vm_name, guest, target_app)
        set_managed_supervisor_app_path(vm_name, target_app)
        require_supervisor_safe_for_managed_cutover(
            vm_name, port, 'canonical supervisor restart'
        )
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
    verify_guest_demo_isolation(vm_name, guest, target_app)


def prune_guest_demo_source_bundles(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    try:
        tart_python(vm_name, [
            '--deploy-root', deploy_root, '--apply', '--keep', '1', '--min-age-seconds', '60',
            '--demo-source-audit-base64', guest['demoIsolationScriptBase64'],
        ], base64.b64decode(managed_macos_retention_script_b64), timeout=180)
        verify_guest_demo_isolation(vm_name, guest, target_app)
    except Exception as exc:
        # Keep the newly verified runtime serving. Source cleanup may not delete
        # bundles still held by a provider, native bridge, or persisted session.
        raise SystemExit('Demo isolation pending: protected old source bundles remain; clean runtime preserved') from exc

def seed_guest_device_identity(vm_name, guest):
    identity = guest.get('deviceIdentity') or {}
    private_key_b64 = identity.get('privateKeyBase64') or ''
    if not private_key_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name],
        device_identity_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_DEVICE_PRIVATE_KEY_B64': private_key_b64},
    )

def seed_guest_signing_keychain(vm_name, guest):
    keychain_b64 = guest.get('signingKeychainBase64') or ''
    if not keychain_b64:
        return
    script_b64 = guest.get('signingKeychainSeedScriptBase64') or ''
    if not script_b64:
        raise RuntimeError('Managed signing bootstrap helper is missing')
    tart_python(
        vm_name,
        [sign_identity],
        base64.b64decode(script_b64),
        timeout=60,
        secret_env={
            'AGLIT_MANAGED_SIGNING_KEYCHAIN_B64': keychain_b64,
            'AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD': guest.get('signingKeychainPassword') or 'admin',
        },
    )

def seed_guest_managed_accounts(vm_name, guest):
    accounts_b64 = guest.get('accountCredentialsBase64') or ''
    if not accounts_b64:
        return
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    device_id = guest.get('deviceId') or ''
    tart_python(
        vm_name,
        [app_support_name, device_id],
        managed_account_seed_script,
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_ACCOUNT_CREDENTIALS_B64': accounts_b64},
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
    last_error = None
    for attempt in range(1, 4):
        try:
            tart_shell(vm_name, f'test -d {q(target_app)}', timeout=15)
            return True
        except Exception as exc:
            last_error = exc
            if attempt < 3:
                time.sleep(2)
    try:
        run(
            [tart, 'exec', vm_name, '/bin/sh', '-lc', f'test -d {q(target_app)}'],
            timeout=15,
        )
        print(
            f'direct guest baseline probe failed for {vm_name}; verified the canonical app '
            'through a read-only Tart fallback',
            file=sys.stderr,
        )
        return True
    except Exception as fallback_error:
        print(
            f'canonical app baseline probe failed for {vm_name} after 3 direct attempts '
            f'and a read-only Tart fallback: direct={last_error}; tart={fallback_error}',
            file=sys.stderr,
        )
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
    launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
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

def guest_model_proxy_env(vm_name):
    target = next((guest for guest in guest_targets if guest.get('vmName') == vm_name), None)
    demo_only = target is None or target.get('sourceAccess') == 'demo-only'
    return {
        key: '' if demo_only else os.environ.get(key, '').strip()
        for key in ('AGLIT_PROXY_DUMMY_TOKEN', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL')
    }

def install_guest_managed_launch_agent(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, preserve_running_supervisor=False):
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
IFS= read -r managed_secret_env_b64
managed_secret_exports="$(MANAGED_SECRET_ENV_B64="$managed_secret_env_b64" python3 -c 'import base64,json,os,shlex; values=json.loads(base64.b64decode(os.environ["MANAGED_SECRET_ENV_B64"])); [print("export %s=%s" % (key, shlex.quote(str(value)))) for key,value in values.items()]')"
eval "$managed_secret_exports"
unset managed_secret_env_b64 managed_secret_exports MANAGED_SECRET_ENV_B64
uid="$(id -u)"
label={q(label)}
plist_path="$HOME/Library/LaunchAgents/$label.plist"
log_dir="$HOME/Library/Logs/Aglit AI"
mkdir -p "$(dirname "$plist_path")" "$log_dir"
audio_label="ai.aglit.desktop.audio-output-guard"
audio_plist="$HOME/Library/LaunchAgents/$audio_label.plist"
launchctl bootout "gui/$uid/$audio_label" >/dev/null 2>&1 || true
rm -f "$audio_plist" "$HOME/Library/Application Support/Aglit AI/managed-audio-output-guard.sh"
watchdog_label="ai.aglit.desktop.managed-supervisor-watchdog"
watchdog_script="$HOME/Library/Application Support/Aglit AI/managed-supervisor-watchdog.sh"
watchdog_plist="$HOME/Library/LaunchAgents/$watchdog_label.plist"
cat > "$watchdog_script" <<'WATCHDOG'
#!/bin/zsh
set +e
label="ai.aglit.desktop.managed"
uid="$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
log_file="$HOME/Library/Logs/Aglit AI/managed-supervisor-watchdog.log"
mkdir -p "$(dirname "$log_file")"
audit() {{
  printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >> "$log_file"
}}
if [ ! -f "$plist" ]; then
  audit "managed plist missing; cannot recover supervisor"
  exit 0
fi
if launchctl print-disabled "gui/$uid" 2>/dev/null | /usr/bin/grep -E "\"$label\" => (true|disabled)" >/dev/null 2>&1; then
  audit "managed LaunchAgent intentionally disabled; preserving pause"
  exit 0
fi
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  audit "managed LaunchAgent not loaded; bootstrapping"
  launchctl bootstrap "gui/$uid" "$plist" >> "$log_file" 2>&1 ||
    launchctl load -w "$plist" >> "$log_file" 2>&1 ||
    true
fi
if ! launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  audit "managed LaunchAgent still unavailable after bootstrap attempt"
  exit 0
fi
# Launchd owns process lifecycle through KeepAlive. Once the managed service is
# loaded, the watchdog must not infer application health or restart a running
# desktop from HTTP latency; doing so tears down healthy tunnels and streams.
WATCHDOG
chmod 755 "$watchdog_script"
cat > "$watchdog_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$watchdog_label</string>
  <key>ProgramArguments</key>
  <array><string>$watchdog_script</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$log_dir/managed-supervisor-watchdog.out.log</string>
  <key>StandardErrorPath</key><string>$log_dir/managed-supervisor-watchdog.err.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$uid/$watchdog_label" >/dev/null 2>&1 || true
launchctl enable "gui/$uid/$watchdog_label" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$uid" "$watchdog_plist" || launchctl load -w "$watchdog_plist" || true
# RunAtLoad starts the watchdog during bootstrap. Do not synchronously kickstart it
# here: the watchdog may kickstart the managed supervisor, which can deadlock the
# deploy handoff while this bootstrap shell is still waiting for it to return.
AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_MANAGED_REQUIRE_TWO_FACTOR={q('1' if require_two_factor else '0')} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY="$AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY" AGLIT_CLOUDFLARE_TURN_KEY_ID="$AGLIT_CLOUDFLARE_TURN_KEY_ID" AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN="$AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN" AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_WEBRTC_MEDIA_FANOUT={q(os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
import os
import plistlib

def normalize_managed_app_path(value):
    normalized = os.path.normpath(value)
    staged_marker = f'{os.sep}.aglit-deploys{os.sep}'
    canonical_app = os.path.join(os.sep, 'Applications', 'Aglit AI.app')
    if staged_marker in normalized and normalized.endswith('Aglit AI.app'):
        return canonical_app
    return value

requested_app_path = os.environ['AGLIT_MANAGED_APP_PATH']
app_path = normalize_managed_app_path(requested_app_path)
device_id = os.environ['AGLIT_MANAGED_DEVICE_ID']
device_name = os.environ['AGLIT_MANAGED_DEVICE_NAME']
managed_require_two_factor = os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0').strip() or '0'
email_task_triggers_enabled = os.environ['AGLIT_EMAIL_TASK_TRIGGERS_ENABLED']
managed_workspace_ids = os.environ['AGLIT_MANAGED_WORKSPACE_IDS']
cloudflare_turn_key_id = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_ID', '').strip()
cloudflare_turn_key_api_token = os.environ.get('AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN', '').strip()
cloudflare_turn_ttl_seconds = os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', '').strip()
webrtc_media_fanout = os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', '').strip()
cloudflare_stream_webrtc_publish_url = os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', '').strip()
cloudflare_stream_webrtc_playback_url = os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', '').strip()
proxy_dummy_token = os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', '').strip()
local_model_proxy_base_url = os.environ.get('AGLIT_LOCAL_MODEL_PROXY_BASE_URL', '').strip()
remote_worker_identity_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
plist_path = os.environ['AGLIT_MANAGED_PLIST_PATH']
executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
bundled_workspace_root = os.path.join(requested_app_path, 'Contents', 'Resources', 'workspaces')
log_dir = os.path.expanduser('~/Library/Logs/Aglit AI')
payload = {{
    'Label': 'ai.aglit.desktop.managed',
    'ProgramArguments': [
        executable_path,
        '--aglit-runtime-supervisor',
    ],
    'WorkingDirectory': os.path.expanduser('~'),
    'RunAtLoad': True,
    'KeepAlive': True,
    'AbandonProcessGroup': True,
    # Normal priority is inherited by tools, shells, and dev servers; never boost the whole tree.
    'Nice': int(os.environ.get('AGLIT_MANAGED_APP_NICE', '0') or '0'),
    'EnvironmentVariables': {{
        'NODE_ENV': 'production',
        'AGLIT_RUNTIME_MODE': 'production',
        'AGLIT_IS_PACKAGED': '1',
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': managed_require_two_factor,
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_MANAGED_APP_RENICE': os.environ.get('AGLIT_MANAGED_APP_RENICE', '1'),
        'AGLIT_MANAGED_APP_NICE': os.environ.get('AGLIT_MANAGED_APP_NICE', '0'),
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
        'AGLIT_SDK_XPC_ONLY': '0',
        'PYTHONDONTWRITEBYTECODE': '1',
        'AGLIT_REMOTE_ACCESS_DEVICE_ID': device_id,
        'AGLIT_MANAGED_DEVICE_ID': device_id,
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME': device_name,
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED': email_task_triggers_enabled,
        'AGLIT_MANAGED_WORKSPACE_IDS': managed_workspace_ids,
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT': bundled_workspace_root,
        'AGLIT_MANAGED_DEVICE_REGISTRY_FILE': os.environ.get(
            'AGLIT_MANAGED_DEVICE_REGISTRY_FILE',
            os.path.expanduser('~/Projects/aglit-ai/packages/public-api/src/worker/managed-device-registry.json'),
        ),
        'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY': remote_worker_identity_public_key,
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
if webrtc_media_fanout:
    payload['EnvironmentVariables']['AGLIT_WEBRTC_MEDIA_FANOUT'] = webrtc_media_fanout
if cloudflare_stream_webrtc_publish_url:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL'] = cloudflare_stream_webrtc_publish_url
if cloudflare_stream_webrtc_playback_url:
    payload['EnvironmentVariables']['AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL'] = cloudflare_stream_webrtc_playback_url
if proxy_dummy_token:
    payload['EnvironmentVariables']['AGLIT_PROXY_DUMMY_TOKEN'] = proxy_dummy_token
if local_model_proxy_base_url:
    payload['EnvironmentVariables']['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'] = local_model_proxy_base_url
# Replacing the launch configuration must preserve an explicit scheduler pause.
if os.path.isfile(plist_path):
    with open(plist_path, 'rb') as handle:
        previous_environment = plistlib.load(handle).get('EnvironmentVariables') or {{}}
    for pause_setting in ('AGLIT_DISABLE_TASK_SCHEDULER', 'AGLIT_DISABLE_TASK_RESUMPTION', 'AGLIT_DISABLE_EVALUATION_PUBLISHER', 'AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT'):
        if previous_environment.get(pause_setting) in ('0', '1'):
            payload['EnvironmentVariables'][pause_setting] = previous_environment[pause_setting]
with open(plist_path, 'wb') as handle:
    plistlib.dump(payload, handle)
AGLIT_MANAGED_PLIST_PY
test -f "$plist_path"
if [ {q('1' if preserve_running_supervisor else '0')} = "1" ]; then
  exit 0
fi
	managed_app_path={q(app_path)}
	# Do not mutate macOS TCC.db during deploy. Privacy grants must come from the managed VM image or an approved MDM/PPPC profile.
for key in \
  SERVER_PORT \
  REMOTE_ACCESS_SERVER_PORT \
  REMOTE_CHAT_PORT \
  REMOTE_WEBHOOK_PORT \
  ELECTRON_BRIDGE_PORT \
  AGLIT_ALLOW_MULTIPLE_INSTANCES \
  AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT \
  AGLIT_USER_DATA_PATH \
  AGLIT_ELECTRON_USER_DATA_PATH
do
  launchctl unsetenv "$key" >/dev/null 2>&1 || true
done
launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
launch_agent_ready() {{
  launchctl print "gui/$uid/$label" >/dev/null 2>&1 &&
    pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null 2>&1
}}
prioritize_managed_app() {{
  if [ "${{AGLIT_MANAGED_APP_RENICE:-1}}" != "1" ]; then
    return 0
  fi
  target_nice="${{AGLIT_MANAGED_APP_NICE:-0}}"
  {{
    pgrep -f "$managed_app_path/Contents/" 2>/dev/null || true
    pgrep -f "screen-capture-helper" 2>/dev/null || true
  }} | sort -u | while IFS= read -r app_pid; do
    [ -n "$app_pid" ] || continue
    taskpolicy -B -p "$app_pid" >/dev/null 2>&1 || true
    if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo -n renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
        echo "Unable to set Aglit AI priority for pid $app_pid" >&2
    else
      renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
        echo "Unable to set Aglit AI priority for pid $app_pid; sudo is unavailable" >&2
    fi
  done
}}
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if launch_agent_ready; then
    prioritize_managed_app
    exit 0
  fi
  bootstrap_status=0
  launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
  bootstrap_output="$(launchctl bootstrap "gui/$uid" "$plist_path" 2>&1)" || bootstrap_status="$?"
  if [ "${{bootstrap_status:-0}}" != "0" ]; then
    printf '%s\n' "$bootstrap_output" >&2
    launchctl load -w "$plist_path" >/dev/null 2>&1 || true
  fi
  launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do
    if launch_agent_ready; then
      prioritize_managed_app
      exit 0
    fi
    sleep 0.5
  done
done
launchctl print "gui/$uid/$label" >/dev/null
prioritize_managed_app
pgrep -f "$managed_app_path/Contents/MacOS/Aglit AI" >/dev/null
''',
        input_bytes=managed_secret_preamble_bytes(),
        timeout=40,
    )
    if not preserve_running_supervisor:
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
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR',
        'AGLIT_REMOTE_ACCESS_DEVICE_NAME',
        'AGLIT_EMAIL_TASK_TRIGGERS_ENABLED',
        'AGLIT_MANAGED_WORKSPACE_IDS',
        'AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT',
        'AGLIT_USER_DATA_PATH',
        'AGLIT_PUBLIC_API_BASE_URL',
        'AGLIT_PROXY_DUMMY_TOKEN',
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT',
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '1'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '0'),
        'AGLIT_SDK_XPC_ONLY': '0',
        'AGLIT_MANAGED_DEVICE': '1',
        'AGLIT_MANAGED_REQUIRE_TWO_FACTOR': os.environ.get('AGLIT_MANAGED_REQUIRE_TWO_FACTOR', '0'),
        'AGLIT_DISABLE_BACKGROUND_THROTTLING': '0',
        'AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS': '1',
        'AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT': '0',
        'AGLIT_MANAGED_GENERATION_NICE': os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0',
        'AGLIT_SKIP_STARTUP_RUNTIME_ENSURE': '1',
        # A packaged managed app must never inherit a local-dev URL from the
        # user's launchd environment.
        'AGLIT_PUBLIC_API_BASE_URL': 'https://console.aglit.ai',
        'AGLIT_PROXY_DUMMY_TOKEN': os.environ.get('AGLIT_PROXY_DUMMY_TOKEN', ''),
        'AGLIT_LOCAL_MODEL_PROXY_BASE_URL': os.environ.get(
            'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
            '',
        ),
        **{str(key): str(value) for key, value in env_overrides.items()},
        **guest_model_proxy_env(vm_name),
    }
    env_lines = '\n'.join(f'launchctl setenv {q(key)} {q(value)}' for key, value in env.items())
    export_lines = '\n'.join(f'export {key}={q(value)}' for key, value in env.items())
    executable_path = os.path.join(app_path, 'Contents', 'MacOS', 'Aglit AI')
    tart_shell(
        vm_name,
        f'''
set -e
{env_lines}
{export_lines}
if [ ! -x {q(executable_path)} ]; then
  echo "Aglit executable is missing or not executable: {executable_path}" >&2
  exit 1
fi
guest_home="$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory 2>/dev/null | awk '{{print $2}}')"
if [ -n "$guest_home" ] && [ -d "$guest_home" ]; then
  export HOME="$guest_home"
  export AGLIT_USER_DATA_PATH="$HOME/Library/Application Support/Aglit AI"
  launchctl setenv AGLIT_USER_DATA_PATH "$AGLIT_USER_DATA_PATH"
  cd "$guest_home"
fi
nohup {q(executable_path)} > /tmp/aglit-managed-open.log 2>&1 &
''',
        timeout=20,
    )

def rollback_guest(vm_name, stage_dir, backup_app, require_two_factor=False):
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
  launchctl setenv AGLIT_MANAGED_REQUIRE_TWO_FACTOR {q('1' if require_two_factor else '0')}
  launchctl setenv AGLIT_DISABLE_BACKGROUND_THROTTLING 0
  launchctl setenv AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS 1
  launchctl setenv AGLIT_ENABLE_WORKSPACE_START_STREAM_HEARTBEAT 0
  launchctl setenv AGLIT_MANAGED_GENERATION_NICE {q(os.environ.get('AGLIT_MANAGED_GENERATION_NICE') or '0')}
  launchctl setenv AGLIT_MANAGED_APP_RENICE {q(os.environ.get('AGLIT_MANAGED_APP_RENICE', '1'))}
  launchctl setenv AGLIT_MANAGED_APP_NICE {q(os.environ.get('AGLIT_MANAGED_APP_NICE', '0'))}
  launchctl setenv AGLIT_SKIP_STARTUP_RUNTIME_ENSURE 1
  launchctl setenv AGLIT_PUBLIC_API_BASE_URL https://console.aglit.ai
  launchctl setenv AGLIT_PROXY_DUMMY_TOKEN {q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])}
  launchctl setenv AGLIT_LOCAL_MODEL_PROXY_BASE_URL {q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])}
  if [ -f "$plist" ]; then
    launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$uid" "$plist" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
  else
    echo "Managed LaunchAgent plist is missing after rollback; refusing to launch unmanaged app with open -na." >&2
  fi
  if [ "${{AGLIT_MANAGED_APP_RENICE:-1}}" = "1" ]; then
    target_nice="${{AGLIT_MANAGED_APP_NICE:-0}}"
    {{
      pgrep -f {q(target_app + '/Contents/')} 2>/dev/null || true
      pgrep -f "screen-capture-helper" 2>/dev/null || true
    }} | sort -u | while IFS= read -r app_pid; do
      [ -n "$app_pid" ] || continue
      taskpolicy -B -p "$app_pid" >/dev/null 2>&1 || true
      if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
        sudo -n renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
          echo "Unable to set Aglit AI priority for pid $app_pid" >&2
      else
        renice "$target_nice" -p "$app_pid" >/dev/null 2>&1 ||
          echo "Unable to set Aglit AI priority for pid $app_pid; sudo is unavailable" >&2
      fi
    done
  fi
fi
'''
    try:
        tart_shell(vm_name, rollback_command, timeout=30)
    except Exception:
        return

def recover_guest_managed_launch_agent(vm_name, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, supervisor_port):
    try:
        if supervisor_available(vm_name, supervisor_port, wait_seconds=2):
            print(
                f'preserving healthy managed supervisor after failed deploy for {device_name} [{vm_name}]'
            )
            return
        if not guest_target_app_exists(vm_name, target_app):
            print(
                f'cannot recover managed LaunchAgent for {device_name} [{vm_name}]: canonical app is missing',
                file=sys.stderr,
            )
            return
        install_guest_managed_launch_agent(
            vm_name,
            target_app,
            device_id,
            device_name,
            require_two_factor,
            email_task_triggers_enabled,
            managed_workspace_ids,
        )
        if not supervisor_available(vm_name, supervisor_port, wait_seconds=60):
            print(
                f'managed LaunchAgent recovery did not expose supervisor for {device_name} [{vm_name}]',
                file=sys.stderr,
            )
    except Exception as recovery_exc:
        print(
            f'managed LaunchAgent recovery failed for {device_name} [{vm_name}]: {recovery_exc}',
            file=sys.stderr,
        )

if delta_js_only:
    for guest in guest_targets:
        ensure_vm_running(guest['vmName'])
        ensure_vm_launcher_display(guest['vmName'])
        ensure_vm_display(guest['vmName'])
        if not skip_desktop_capture_ready_gate:
            ensure_guest_display_capture_ready(guest['vmName'])
        if not guest_target_app_exists(guest['vmName'], target_app):
            if delta_unpacked_runtime_only:
                raise RuntimeError(
                    'managed macOS runtime-only deploy requires an existing canonical app '
                    'baseline; refusing to build an unsafe full-bundle fallback from a runtime delta'
                )
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break

build_http_payload()
http_server, http_port = start_http_payload_server()

active_guest_locks = set()

def stop_if_ssh_parent_disappears():
    while True:
        time.sleep(1)
        if os.getppid() == 1:
            os.kill(os.getpid(), signal.SIGTERM)
            return

def terminate_for_disconnect(_signum, _frame):
    raise SystemExit('managed deploy transport disconnected')

signal.signal(signal.SIGTERM, terminate_for_disconnect)
threading.Thread(target=stop_if_ssh_parent_disappears, daemon=True).start()

results = []
try:
    for guest in guest_targets:
        vm_name = guest['vmName']
        device_id = guest['deviceId']
        device_name = guest['deviceName']
        require_two_factor = bool(guest.get('requireAnywhereAccessTwoFactor'))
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
        supervisor_bootstrap_verified = False
        supervisor_recovery_required = False
        missing_active_recovery_base = False
        guest_lock_acquired = False
        started_at = time.time()
        print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
        ensure_vm_running(vm_name)
        ensure_vm_launcher_display(vm_name)
        ensure_vm_display(vm_name)
        if not skip_desktop_capture_ready_gate:
            ensure_guest_display_capture_ready(vm_name)
        try:
            acquire_guest_deploy_lock(vm_name, slug, device_name)
            guest_lock_acquired = True
            active_guest_locks.add((vm_name, slug))
            verify_guest_model_gateway(vm_name)
            seed_remote_access_device(vm_name, device_id, device_name, require_two_factor)
            verify_guest_demo_isolation(vm_name, guest, replacement_preflight=True)
            configure_guest_demo_model_provider(vm_name, guest)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_guest_signing_keychain(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            if guest.get('sourceAccess') != 'demo-only':
                remove_guest_duplicate_apps(vm_name, target_app)
            target_exists = guest_target_app_exists(vm_name, target_app)
            if target_exists:
                supervisor_recovery_required = skip_desktop_capture_ready_gate or not ensure_guest_managed_supervisor_preflight(
                    vm_name,
                    target_app,
                    supervisor_port,
                    device_id,
                    device_name,
                    require_two_factor,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
                )
            if delta_unpacked_runtime_only and not target_exists:
                raise RuntimeError(
                    'canonical app disappeared after runtime-only preflight; refusing to stage '
                    'an incomplete full-bundle fallback from the runtime delta'
                )
            if delta_js_only and not target_exists:
                print('canonical app is missing; falling back to full bundle install path')
                if not os.path.exists(http_archive_path):
                    run(
                        ['tar', '-cf', http_archive_path, '-C', host_payload_root, host_payload_name],
                        timeout=60 * 60,
                    )
                use_asar_patch = False
            else:
                try:
                    if guest.get('sourceAccess') != 'demo-only':
                        prune_guest_deploy_cache(vm_name, stage_dir)
                except Exception as exc:
                    print(f'warning: guest deploy cache prune failed; continuing rollout: {exc}')
                free_kib = guest_free_kib(vm_name)
                use_asar_patch = delta_js_only or delta_unpacked_runtime_only
                required_free_kib = (
                    guest_runtime_delta_min_free_kib
                    if delta_unpacked_runtime_only
                    else guest_full_bundle_min_free_kib
                )
                if free_kib < required_free_kib:
                    print(
                        f'guest free space remains low after transient cache pruning '
                        f'({free_kib} KiB available); reclaiming unused generations before staging'
                    )
                    try:
                        reclaim_guest_generations_for_space(vm_name)
                    except Exception as reclaim_exc:
                        print(
                            f'warning: generation reclaim failed; continuing with current free space: {reclaim_exc}'
                        )
                    free_kib = guest_free_kib(vm_name)
                if free_kib < required_free_kib:
                    raise RuntimeError(
                        f'guest free space is too low for an isolated managed rollout '
                        f'({free_kib} KiB available; {required_free_kib} KiB required); '
                        'preserving the serving generation and refusing to create a candidate stage'
                    )
            if use_asar_patch:
                print('cloning the canonical guest app and applying the runtime delta to an isolated stage')
            # sync_host_app_to_guest owns the APFS clone-and-patch implementation for runtime
            # deltas. Keep the shared isolated-stage/promotion block enabled; bypassing it turns
            # a runtime-only rollout into a no-op that never creates a candidate generation.
            use_asar_patch = False
            if not use_asar_patch:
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
                try:
                    delta_base_app_path = target_app
                    if delta_unpacked_runtime_only:
                        if supervisor_recovery_required:
                            missing_active_recovery_base = True
                            print(
                                'basing runtime delta recovery on the canonical signed app because '
                                'the supervisor has no healthy active generation'
                            )
                        else:
                            base_status = supervisor_status(vm_name, supervisor_port) or {}
                            base_supervisor = base_status.get('supervisor') or base_status
                            base_active_id = base_supervisor.get('activeGenerationId')
                            base_active = (
                                (base_supervisor.get('generations') or {}).get(base_active_id) or {}
                            )
                            candidate_base_path = base_active.get('appPath')
                            candidate_base_label = base_active_id
                            if not candidate_base_path and not base_active_id:
                                supervisor_process = base_supervisor.get('process') or {}
                                supervisor_app_path = supervisor_process.get('appPath')
                                if (
                                    isinstance(supervisor_app_path, str)
                                    and '/.aglit-deploys/generations/' in supervisor_app_path
                                ):
                                    candidate_base_path = supervisor_app_path
                                    candidate_base_label = 'live immutable supervisor bundle'
                                    missing_active_recovery_base = True
                            if (
                                not candidate_base_path
                                or (
                                    base_active_id
                                    and base_active.get('status') not in ('ready', 'draining')
                                )
                            ):
                                raise RuntimeError(
                                    'runtime delta requires the supervisor active generation as its '
                                    f'base; status did not provide a ready immutable app path '
                                    f'(activeGenerationId={base_active_id!r})'
                                )
                            if not guest_path_exists(vm_name, candidate_base_path):
                                raise RuntimeError(
                                    'runtime delta active-generation base is missing from the guest: '
                                    f'{candidate_base_path}'
                                )
                            delta_base_app_path = candidate_base_path
                            print(
                                'basing runtime delta on active immutable generation '
                                f'{candidate_base_label} instead of stale canonical app'
                            )
                    sync_host_app_to_guest(
                        vm_name,
                        stage_dir,
                        http_port,
                        delta_base_app_path=delta_base_app_path,
                    )
                except Exception as sync_exc:
                    if delta_unpacked_runtime_only:
                        raise
                    print(
                        f'guest HTTP payload fetch failed for {device_name} [{vm_name}]; '
                        f'retrying with tart stdin tar stream: {sync_exc}',
                        file=sys.stderr,
                    )
                    stream_host_app_to_guest(vm_name, stage_dir)
                if sign_staged_app:
                    tart_shell(
                        vm_name,
                        # The runtime delta only changes sealed Resources in an APFS clone of
                        # the already Developer-ID-signed canonical app. Preserve its nested
                        # signatures and refresh only the outer bundle seal.
                        f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
# Signing is I/O-bound and must finish inside the bounded SSH operation. Darwin background I/O
# can reduce hashing of the multi-gigabyte app bundle to a few megabytes per minute, exhausting the
# timeout while the live runtime remains healthy. Keep CPU priority low, but use normal I/O policy.
find {q(os.path.join(stage_app, 'Contents', 'MacOS'))} -mindepth 1 -maxdepth 1 ! -name 'Aglit AI' -exec rm -rf {{}} +
# libvips delta replacement keeps rollback material beside Contents/Frameworks.
# That sibling is not a valid app-bundle subcomponent and must never reach
# codesign or canonical promotion.
find {q(os.path.join(stage_app, 'Contents'))} -mindepth 1 -maxdepth 1 -type d -name 'Frameworks.libvips-bak-*' -exec rm -rf {{}} +
signing_keychain="$HOME/Library/Keychains/aglit-signing.keychain-db"
entitlements_file="$(mktemp /tmp/aglit-managed-entitlements.XXXXXX)"
trap 'rm -f "$entitlements_file"' EXIT
if [ -f "$signing_keychain" ]; then
  security unlock-keychain -p "${{AGLIT_MANAGED_SIGNING_KEYCHAIN_PASSWORD:-admin}}" "$signing_keychain"
  if codesign -d --entitlements :- {q(stage_app)} > "$entitlements_file" 2>/dev/null && plutil -lint "$entitlements_file" >/dev/null 2>&1; then
    codesign --force --keychain "$signing_keychain" --entitlements "$entitlements_file" --sign {q(sign_identity)} {q(stage_app)}
  else
    codesign --force --keychain "$signing_keychain" --sign {q(sign_identity)} {q(stage_app)}
  fi
else
  if codesign -d --entitlements :- {q(stage_app)} > "$entitlements_file" 2>/dev/null && plutil -lint "$entitlements_file" >/dev/null 2>&1; then
    codesign --force --entitlements "$entitlements_file" --sign {q(sign_identity)} {q(stage_app)}
  else
    codesign --force --sign {q(sign_identity)} {q(stage_app)}
  fi
fi
codesign --verify --deep --strict {q(stage_app)}''',
                        timeout=GUEST_SIGN_TIMEOUT_SECONDS,
                    )
                verify_staged_app_bundle(vm_name, stage_app)
                verify_guest_demo_isolation(vm_name, guest, stage_app)
                if delta_unpacked_runtime_only:
                    # The managed guest may be under severe disk pressure. Promotion gives the
                    # supervisor-owned MCP canary a bounded startup window, so fault the candidate
                    # Node runtime and both MCP entry files into the guest page cache before that
                    # timer starts. The active generation continues serving throughout this read.
                    tart_shell(
                        vm_name,
                        f'''set -e
/usr/bin/renice 15 -p $$ >/dev/null 2>&1 || true
/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1 || true
for runtime_file in \
  {q(os.path.join(stage_app, 'Contents', 'MacOS', 'Aglit AI'))} \
  {q(os.path.join(stage_app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'electron', 'main.js'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'runtime', 'node'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'))} \
  {q(os.path.join(stage_app, 'Contents', 'Resources', 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.bundle.js'))}; do
  test -r "$runtime_file"
  /bin/cat "$runtime_file" >/dev/null
done''',
                        timeout=300,
                    )
                    print('prewarmed candidate Electron, Node, and MCP runtime before promotion gate')
                verify_guest_managed_capture_identity(vm_name, signing_app_path=stage_app)

                if supervisor_recovery_required or not supervisor_available(
                    vm_name, supervisor_port, wait_seconds=8
                ):
                    recover_unhealthy_supervisor_with_staged_app(
                        vm_name, stage_app, target_app, backup_app, supervisor_port
                    )
                    supervised_canonical_replaced = True

                if not supervisor_available(vm_name, supervisor_port):
                    raise RuntimeError(
                        'runtime supervisor is unavailable; refusing managed mac deploy because '
                        'rollouts require supervised generation promotion'
                    )
                generation_id = re.sub(r'[^A-Za-z0-9._-]+', '-', f'{deploy_id}-{slug}')
                print(
                    f'promoting canonical app through managed runtime supervisor for {generation_id}; '
                    'the replacement must pass health and desktop-capture gates'
                )
                # The stable supervisor owns the localhost controller listener. It remains alive when it
                # satisfies the current readiness contract. If it does not, use the supervisor's durable
                # generation-preserving restart contract to activate the new controller bytes.
                active_before_handoff = (supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('activeGenerationId')
                if not active_before_handoff and not missing_active_recovery_base:
                    raise RuntimeError('managed supervisor has no active generation before promotion')
                if not active_before_handoff:
                    print('promoting the staged recovery candidate as the first active generation')
                candidate_app_path = target_app if supervised_canonical_replaced else stage_app
                pre_promotion_handoff = preflight_managed_supervisor_handoff(
                    vm_name, candidate_app_path, supervisor_port, active_before_handoff or ''
                )
                supervisor_fingerprint_changed = bool(pre_promotion_handoff.get('updateRequired'))
                canonical_preserved = (
                    bool(active_before_handoff)
                    and not supervised_canonical_replaced
                    and os.path.normpath(candidate_app_path) != os.path.normpath(target_app)
                    and pre_promotion_handoff.get('installedBundleMatches') is True
                )
                supervisor_lacks_safe_promotion = not supervisor_supports_safe_promotion(
                    vm_name, supervisor_port, canonical_preserved=canonical_preserved
                )
                promotion_app_path = candidate_app_path
                supervisor_bundle_mismatch = pre_promotion_handoff.get('installedBundleMatches') is False
                # Old controllers may advertise a readiness contract while still dropping
                # failed live owners. Upgrade a genuinely idle controller before its next
                # candidate; keep the normal preserving path whenever idle is unproven.
                if supervisor_fingerprint_changed and active_before_handoff:
                    idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                    if idle.get('safe'):
                        previous_supervisor_app = pre_promotion_handoff['currentAppPath']
                        previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                        candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                        if idle.get('activeGenerationId') != active_before_handoff or idle.get('controllerPid') != ((supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('process') or {}).get('pid'):
                            raise RuntimeError('controller changed before idle maintenance')
                        if managed_controller_idle_snapshot(vm_name, supervisor_port) != idle:
                            raise RuntimeError('work or controller configuration changed before staging idle maintenance')
                        if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                            install_staged_app_for_supervised_promotion(vm_name, candidate_app_path, target_app, backup_app)
                            supervised_canonical_replaced = True
                        set_managed_supervisor_app_path(vm_name, target_app)
                        staged_idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                        unchanged = {key: value for key, value in idle.items() if key != 'launchConfigSha256'}
                        if not staged_idle.get('safe') or {key: value for key, value in staged_idle.items() if key != 'launchConfigSha256'} != unchanged:
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                            set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                            raise RuntimeError('work or owner changed before idle controller reload')
                        try:
                            reload_managed_supervisor_launch_agent(vm_name, staged_idle, supervisor_port)
                            handoff_status = verify_managed_supervisor_handoff(vm_name, supervisor_port, active_before_handoff, candidate_fingerprint, allow_kickstart=False)
                        except Exception as maintenance_error:
                            rollback_idle = managed_controller_idle_snapshot(vm_name, supervisor_port)
                            if not rollback_idle.get('safe') or rollback_idle.get('activeGenerationId') != active_before_handoff:
                                raise RuntimeError('idle controller upgrade failed; rollback blocked by unknown or newly active work; preserving bundles and owners') from maintenance_error
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                            set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                            rollback_staged = managed_controller_idle_snapshot(vm_name, supervisor_port)
                            if not rollback_staged.get('safe') or any(rollback_staged.get(key) != rollback_idle.get(key) for key in ('controllerPid', 'activeGenerationId', 'owners')):
                                raise RuntimeError('controller changed before rollback reload') from maintenance_error
                            reload_managed_supervisor_launch_agent(vm_name, rollback_staged, supervisor_port)
                            verify_managed_supervisor_handoff(vm_name, supervisor_port, active_before_handoff, previous_fingerprint, allow_kickstart=False)
                            raise RuntimeError('idle controller upgrade failed and prior controller was restored') from maintenance_error
                        supervisor_bootstrap_verified = True
                        promotion_app_path = target_app
                        supervisor_lacks_safe_promotion = not supervisor_supports_safe_promotion(vm_name, supervisor_port, status=handoff_status)
                        supervisor_bundle_mismatch = False
                        print('idle controller upgraded before promotion; preserved previous active generation and capture')
                # A compatible live controller can promote application generations while its
                # own update remains deferred. Only a missing safety contract or drift in
                # its loaded canonical bundle requires adoption before promotion.
                publisher_fingerprint_changed = (
                    (pre_promotion_handoff.get('currentBuild') or {}).get('publisherFingerprint')
                    != (pre_promotion_handoff.get('candidateBuild') or {}).get('publisherFingerprint')
                )
                # Publisher protocol updates must adopt the matching controller before promotion;
                # otherwise a compatible-but-old controller can still reject the new publisher.
                if supervisor_lacks_safe_promotion or supervisor_bundle_mismatch or (
                    not supervisor_bootstrap_verified
                    and supervisor_fingerprint_changed and publisher_fingerprint_changed
                ):
                    running_capabilities = (supervisor_status(vm_name, supervisor_port).get('supervisor') or {}).get('capabilities') or {}
                    if int(running_capabilities.get('controllerServiceAdoptionVersion') or 0) < 1:
                        raise RuntimeError(
                            'running controller lacks preserving service adoption; '
                            'refusing canonical replacement and legacy listener shutdown'
                        )
                    if not supervisor_fingerprint_changed and not supervisor_bundle_mismatch:
                        raise RuntimeError(
                            'running supervisor lacks the current safe-promotion readiness contract '
                            'and the staged build does not provide a newer controller'
                        )
                    previous_supervisor_app = pre_promotion_handoff['currentAppPath']
                    previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        'bootstrapping the current safe-promotion readiness contract from the staged '
                        f'supervisor ({previous_fingerprint} -> {candidate_fingerprint})'
                    )
                    if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                        install_staged_app_for_supervised_promotion(
                            vm_name, candidate_app_path, target_app, backup_app
                        )
                        supervised_canonical_replaced = True
                    promotion_app_path = target_app
                    set_managed_supervisor_app_path(vm_name, target_app)
                    try:
                        # The preflight requires retaining the existing listener owner.
                        # The endpoint verifies replacement bytes and adopts compatible
                        # service methods before acknowledging; launchd is not reloaded.
                        if allow_active_webrtc_promotion:
                            # Explicit maintenance may reconnect viewers and recover a stopped
                            # generation. Normal rollouts continue to preserve the listener.
                            reload_managed_supervisor_launch_agent(vm_name)
                        else:
                            restart_supervisor(vm_name, supervisor_port)
                        handoff_status = verify_managed_supervisor_handoff(
                            vm_name,
                            supervisor_port,
                            active_before_handoff,
                            candidate_fingerprint,
                            allow_generation_recovery=allow_active_webrtc_promotion,
                        )
                        if allow_active_webrtc_promotion:
                            active_before_handoff = (handoff_status.get('supervisor') or {}).get('activeGenerationId')

                    except Exception as handoff_error:
                        try:
                            observed = supervisor_status(vm_name, supervisor_port).get('supervisor') or {}
                        except Exception:
                            if not allow_active_webrtc_promotion:
                                raise
                            observed = {}
                        observed_fingerprint = ((observed.get('process') or {}).get('buildInfo') or {}).get('supervisorFingerprint')
                        if not allow_active_webrtc_promotion and observed_fingerprint != previous_fingerprint:
                            raise RuntimeError(
                                f'controller adoption outcome is not the original service; '
                                f'retaining canonical bytes and listener for inspection: {handoff_error}'
                            ) from handoff_error
                        print(f'controller adoption failed before switching service: {handoff_error}', file=sys.stderr)
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        set_managed_supervisor_app_path(vm_name, previous_supervisor_app)
                        if allow_active_webrtc_promotion:
                            reload_managed_supervisor_launch_agent(vm_name)
                        # Failed normal preflight leaves the original listener alive.
                        verify_managed_supervisor_handoff(
                            vm_name,
                            supervisor_port,
                            active_before_handoff,
                            previous_fingerprint,
                            allow_generation_recovery=allow_active_webrtc_promotion,
                        )
                        raise RuntimeError(
                            f'safe-promotion supervisor bootstrap failed and was rolled back: {handoff_error}'
                        ) from handoff_error
                    if not supervisor_supports_safe_promotion(
                        vm_name, supervisor_port, status=handoff_status
                    ):
                        raise RuntimeError(
                            'upgraded supervisor did not report the current safe-promotion readiness contract'
                        )
                    supervisor_bootstrap_verified = True
                if supervisor_fingerprint_changed:
                    current_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        ('supervisor code changed; explicitly reloaded controller for maintenance '
                         if allow_active_webrtc_promotion else
                         'supervisor code changed; preserving the stable supervisor process during ')
                        + f'promotion ({current_fingerprint} -> {candidate_fingerprint})'
                    )
                else:
                    # Keep the stable supervisor and active generation untouched. The supervisor
                    # validates the isolated stage, atomically swaps it into the canonical path,
                    # and only then moves routing to the healthy replacement generation.
                    print('supervisor build is unchanged; promoting the isolated stage without restart')
                supervised_promote_attempted = True
                requested_generation_id = generation_id
                expected_promoted_supervisor_fingerprint = (
                    (pre_promotion_handoff.get(
                        'candidateBuild' if supervisor_bootstrap_verified else 'currentBuild'
                    ) or {}).get('supervisorFingerprint')
                )
                result = promote_supervised_generation(
                    vm_name,
                    promotion_app_path,
                    supervisor_port,
                    requested_generation_id,
                )
                reported_active_generation_id = (result or {}).get('activeGenerationId')
                if reported_active_generation_id != requested_generation_id:
                    raise RuntimeError(
                        f'supervised promotion did not activate the requested generation '
                        f'{requested_generation_id}; supervisor remained on '
                        f'{reported_active_generation_id or "unknown"}'
                    )
                generation_id = requested_generation_id
                wait_for_public_alias_health(device_id, device_name, vm_name, generation_id)
                generation_app_path = (
                    ((result or {}).get('activeGeneration') or {}).get('appPath')
                    or ((result or {}).get('generation') or {}).get('appPath')
                )
                if not generation_app_path:
                    post_promotion_status = supervisor_status(vm_name, supervisor_port)
                    post_promotion_supervisor = (post_promotion_status or {}).get('supervisor') or {}
                    generation_app_path = (
                        ((post_promotion_supervisor.get('generations') or {}).get(generation_id) or {}).get('appPath')
                    )
                if not generation_app_path:
                    raise RuntimeError(
                        f'supervised promotion {generation_id} did not return an active app path'
                    )
                handoff = preflight_managed_supervisor_handoff(
                    vm_name, generation_app_path, supervisor_port, generation_id
                )
                observed_controller_fingerprint = (
                    (handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                )
                if observed_controller_fingerprint != expected_promoted_supervisor_fingerprint:
                    raise RuntimeError('controller identity changed during generation promotion')
                if handoff.get('updateRequired') and allow_active_webrtc_promotion:
                    candidate_fingerprint = (handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    # Controller replacement closes live sockets. Only the explicitly
                    # disruptive maintenance mode may recycle this stable listener.
                    set_managed_supervisor_app_path(vm_name, generation_app_path)
                    print(
                        'supervisor code changed; checking active work before replacing the '
                        f'controller ({candidate_fingerprint})'
                    )
                    cutover_safe, cutover_evidence = supervisor_safe_for_managed_cutover(
                        vm_name, supervisor_port
                    )
                    if not cutover_safe:
                        raise RuntimeError(
                            'runtime generation is promoted, but controller restart is blocked by '
                            'active work: ' + json.dumps(cutover_evidence, sort_keys=True)
                        )
                    expected_promoted_supervisor_fingerprint = candidate_fingerprint
                    restart_supervisor(vm_name, supervisor_port)
                    verify_managed_supervisor_handoff(
                        vm_name,
                        supervisor_port,
                        generation_id,
                        candidate_fingerprint,
                    )
                elif handoff.get('updateRequired'):
                    set_managed_supervisor_app_path(vm_name, generation_app_path)
                    print(
                        'runtime generation promoted; supervisor update staged for maintenance. '
                        'Preserving the current controller and its live client connections.'
                    )
                else:
                    current_fingerprint = (handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    # The supervisor owns the stable localhost listener used by native provider
                    # invocations. Restarting it after an otherwise successful UI/API generation
                    # promotion severs those live sessions. TCC belongs to the capture generation;
                    # it is not a reason to rotate an unchanged session-owning supervisor.
                    print(
                        'supervisor build is unchanged; preserving the current supervisor process '
                        f'{current_fingerprint}'
                    )
                supervised_promote_attempted = False
                if os.path.normpath(generation_app_path) == os.path.normpath(target_app):
                    print('supervised promotion is live from the canonical macOS app path')
                else:
                    print(
                        'supervised promotion is live from an immutable generation; '
                        'skipping synchronous canonical app refresh to avoid deploy-time stream stalls'
                    )
                tart_shell(
                    vm_name,
                    f'''
set -e
mkdir -p {q(deploy_root)}/current
test -s {q(os.path.join(generation_app_path, 'Contents', 'Resources', 'app.asar'))}
printf '%s\\n' {q(generation_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))}
mv -f {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))} {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
                    ''',
                    timeout=20,
                )
                install_guest_managed_launch_agent(
                    vm_name,
                    generation_app_path,
                    device_id,
                    device_name,
                    require_two_factor,
                    email_task_triggers_enabled,
                    guest.get('managedWorkspaceIds') or [],
                    preserve_running_supervisor=True,
                )
            if guest.get('sourceAccess') == 'demo-only':
                complete_guest_demo_replacement(vm_name, guest, generation_app_path, generation_id, backup_app,
                                                canonical_replaced=supervised_canonical_replaced)
            elapsed_ms = int((time.time() - started_at) * 1000)
            print(f'guest deploy succeeded in {elapsed_ms / 1000:.1f}s')
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            prune_guest_demo_source_bundles(vm_name, guest)
            try:
                if guest.get('sourceAccess') != 'demo-only':
                    schedule_guest_deploy_cache_prune(vm_name)
            except Exception as exc:
                print(f'warning: unable to schedule guest deploy cache prune: {exc}')
            results.append({
                'deviceId': device_id,
                'deviceName': device_name,
                'vmName': vm_name,
                'elapsedMs': elapsed_ms,
            })
        except Exception as exc:
            failure_summary = sanitized_deploy_failure(exc)
            print(f'guest deploy original failure for {vm_name}: {failure_summary}', file=sys.stderr, flush=True)
            if supervised_promote_attempted and not promotion_requires_recovery(
                vm_name, supervisor_port, requested_generation_id
            ):
                print('requested generation is absent, unknown, or terminal with a healthy preserved active; preserving controller, '
                      'runtime owners, and staged bundles without recovery', file=sys.stderr, flush=True)
                if guest_lock_acquired:
                    release_guest_deploy_lock(vm_name, slug)
                    guest_lock_acquired = False
                raise SystemExit(f'guest deploy failed without recoverable promotion: {failure_summary}') from None
            if asar_backup:
                try:
                    rollback_guest_asar_patch(vm_name, asar_backup, unpack_backup, frameworks_backup)
                except Exception:
                    pass
            if supervised_promote_attempted:
                # A supervisor handoff can close the client transport after promotion has already
                # committed. Never infer success from stale stdout or from any healthy generation:
                # verify the exact requested generation, controller fingerprint, runtime health,
                # desktop capture, and stable alias before recovering the rollout as successful.
                try:
                    recovered_status = verify_managed_supervisor_handoff(
                        vm_name,
                        supervisor_port,
                        requested_generation_id,
                        expected_promoted_supervisor_fingerprint,
                    )
                    if not supervisor_supports_safe_promotion(
                        vm_name, supervisor_port, status=recovered_status,
                        canonical_preserved=canonical_preserved
                    ):
                        raise RuntimeError(
                            'recovered supervisor does not report the safe-promotion contract'
                        )
                    recovered_supervisor = (recovered_status or {}).get('supervisor') or {}
                    recovered_generation = (
                        (recovered_supervisor.get('generations') or {}).get(requested_generation_id)
                        or {}
                    )
                    generation_app_path = recovered_generation.get('appPath')
                    if not generation_app_path:
                        raise RuntimeError(
                            f'recovered generation {requested_generation_id} has no app path'
                        )
                    wait_for_public_alias_health(
                        device_id,
                        device_name,
                        vm_name,
                        requested_generation_id,
                    )
                    tart_shell(
                        vm_name,
                        f'''set -e
mkdir -p {q(deploy_root)}/current
test -s {q(os.path.join(generation_app_path, 'Contents', 'Resources', 'app.asar'))}
printf '%s\\n' {q(generation_app_path)} > {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))}
mv -f {q(os.path.join(deploy_root, 'current', f'{slug}.app-path.tmp'))} {q(os.path.join(deploy_root, 'current', f'{slug}.app-path'))}
                        ''',
                        timeout=20,
                    )
                    complete_guest_demo_replacement(vm_name, guest, generation_app_path, requested_generation_id, backup_app,
                                                    canonical_replaced=supervised_canonical_replaced)
                    elapsed_ms = int((time.time() - started_at) * 1000)
                    print(
                        'supervised promotion transport failed after commit; recovered exact '
                        f'generation {requested_generation_id} in {elapsed_ms / 1000:.1f}s'
                    )
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    prune_guest_demo_source_bundles(vm_name, guest)
                    try:
                        if guest.get('sourceAccess') != 'demo-only':
                            schedule_guest_deploy_cache_prune(vm_name)
                    except Exception as cleanup_exc:
                        print(f'warning: unable to schedule guest deploy cache prune: {cleanup_exc}')
                    results.append({
                        'deviceId': device_id,
                        'deviceName': device_name,
                        'vmName': vm_name,
                        'elapsedMs': elapsed_ms,
                    })
                    continue
                except Exception as exact_recovery_error:
                    print(
                        'exact promoted-generation recovery failed; preserving the prior active '
                        f'generation and staged app: {exact_recovery_error}',
                        file=sys.stderr,
                    )
                if recovered_canonical_generation_is_ready(
                    vm_name,
                    supervisor_port,
                    target_app,
                    stage_app,
                ):
                    complete_guest_demo_replacement(vm_name, guest, target_app, '', backup_app, canonical_replaced=True)
                    elapsed_ms = int((time.time() - started_at) * 1000)
                    print(f'guest deploy recovered and succeeded in {elapsed_ms / 1000:.1f}s')
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    prune_guest_demo_source_bundles(vm_name, guest)
                    try:
                        if guest.get('sourceAccess') != 'demo-only':
                            schedule_guest_deploy_cache_prune(vm_name)
                    except Exception as cleanup_exc:
                        print(f'warning: unable to schedule guest deploy cache prune: {cleanup_exc}')
                    results.append({
                        'deviceId': device_id,
                        'deviceName': device_name,
                        'vmName': vm_name,
                        'elapsedMs': elapsed_ms,
                    })
                    continue
                else:
                    # A canonical swap can restart the launchd-owned supervisor and close the
                    # promotion response. Verify that recovery against the new bundle before
                    # restoring the old canonical app; restoring first makes recovery impossible
                    # and turns every valid supervisor handoff into a false deployment failure.
                    # A verified supervisor upgrade owns the canonical bundle independently
                    # of the candidate runtime. Do not replace its files underneath the live
                    # process merely because a later runtime/publisher gate failed.
                    if supervised_canonical_replaced and not supervisor_bootstrap_verified:
                        try:
                            restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        except Exception:
                            pass
                    try:
                        status_after_failure = supervisor_status(vm_name, supervisor_port)
                        supervisor = (status_after_failure or {}).get('supervisor') or {}
                        active_generation_id = supervisor.get('activeGenerationId')
                        if not active_generation_id:
                            print(
                                'managed supervisor has no active generation after failed promotion; '
                                'restarting managed LaunchAgent to restore previous runtime'
                            )
                            install_guest_managed_launch_agent(
                                vm_name,
                                target_app,
                                device_id,
                                device_name,
                                require_two_factor,
                                email_task_triggers_enabled,
                                guest.get('managedWorkspaceIds') or [],
                            )
                            wait_for_public_alias_health(
                                device_id,
                                device_name,
                                vm_name,
                                'recover-active-after-failed-promote',
                            )
                    except Exception as recovery_exc:
                        print(
                            f'managed LaunchAgent recovery after failed promotion also failed: {recovery_exc}',
                            file=sys.stderr,
                        )
                        print(
                            'managed supervisor status is unavailable after failed promotion; '
                            'restarting managed LaunchAgent to restore previous runtime'
                        )
                        install_guest_managed_launch_agent(
                            vm_name,
                            target_app,
                            device_id,
                            device_name,
                            require_two_factor,
                            email_task_triggers_enabled,
                            guest.get('managedWorkspaceIds') or [],
                        )
                        if not supervisor_available(vm_name, supervisor_port, wait_seconds=60):
                            raise RuntimeError(
                                'managed supervisor did not become available after failed-promote LaunchAgent restart'
                            )
                        wait_for_public_alias_health(
                            device_id,
                            device_name,
                            vm_name,
                            'recover-supervisor-unavailable-after-failed-promote',
                        )
                    if guest_lock_acquired:
                        release_guest_deploy_lock(vm_name, slug)
                        guest_lock_acquired = False
                    raise SystemExit(
                        f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
                    ) from exc
            try:
                tart_shell(vm_name, f'rm -rf {q(stage_dir)}', timeout=20)
            except Exception:
                pass
            recover_guest_managed_launch_agent(
                vm_name,
                device_id,
                device_name,
                require_two_factor,
                email_task_triggers_enabled,
                guest.get('managedWorkspaceIds') or [],
                supervisor_port,
            )
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            raise SystemExit(
                f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
            ) from exc
finally:
    for locked_vm_name, locked_slug in list(active_guest_locks):
        try:
            release_guest_deploy_lock(locked_vm_name, locked_slug)
        except Exception:
            pass
    try:
        http_server.terminate()
        http_server.wait(timeout=5)
    except Exception:
        pass

print(json.dumps({'results': results}, indent=2))
PY
  } | ssh "$TAILSCALE_HOST" "$remote_env_cmd"
fi

# Only after all demo guests completed strict promotion and retained-source checks,
# remove the exact obsolete transfer archive that a completed host cache replacement leaves behind.
if [[ "$DEMO_CLEAN_REPLACEMENT_VERIFIED" == "1" ]]; then
  run_host_shell "
set -eu
cache=$(shell_quote "$host_payload_cache_root")
test ! -L $(shell_quote "$DEPLOY_ROOT")
test ! -L \"\$cache\"
archive=\"\$cache/.$host_payload_name.bundle.tar.gz\"
test ! -L \"\$archive\"
if [ -f \"\$archive\" ]; then
  error_file=\$(mktemp \"\$cache/.demo-cache-audit.XXXXXX\")
  trap 'rm -f \"\$error_file\"' EXIT
  set +e
  /usr/sbin/lsof -nP -- \"\$archive\" >/dev/null 2>\"\$error_file\"
  inventory_status=\$?
  set -e
  if [ -s \"\$error_file\" ] || [ \"\$inventory_status\" != 1 ]; then
    echo 'Demo isolation pending: previous transport archive is open or inventory failed' >&2
    exit 1
  fi
  rm -f \"\$archive\" \"\$archive.sha256\"
fi
"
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
    target.dns || "",
  ];
  console.log(fields.join("\t"));
}
' | while IFS=$'\t' read -r device_id device_name vm_name remote_port guest_dns; do
  if [[ -n "$device_id" && -n "$vm_name" && "$remote_port" =~ ^[0-9]+$ ]]; then
    verify_managed_guest_anywhere_access "$device_id" "$device_name" "$vm_name" "$remote_port" "$guest_dns"
  fi
done

echo "Remote host fanout deploy succeeded."
