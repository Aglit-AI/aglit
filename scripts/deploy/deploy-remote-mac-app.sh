#!/usr/bin/env bash

set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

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
  --recover-idle-bootstrap       Recover one non-serving guest only after authenticated idle-work proof
  --allow-active-work-promotion   Permit physical-host replacement and
                                  stopped-generation recovery during maintenance
  --help                          Show this help

Examples:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host-id agle.tailnet.ts.net

  scripts/deploy/deploy-remote-mac-app.sh \
    --device-id 6ff440cb793a8849
EOF
}

# This is an app-local startup policy, distinct from public release selection.
# Signed native owners check and install by default. Explicit operator 0/1
# overrides are retained; an existing live owner's policy changes only after warm readiness.
export AGLIT_DISABLE_AUTO_UPDATER="${AGLIT_DISABLE_AUTO_UPDATER-0}"
case "$AGLIT_DISABLE_AUTO_UPDATER" in
  0|1) ;;
  *) echo "AGLIT_DISABLE_AUTO_UPDATER must be 0 or 1." >&2; exit 1 ;;
esac
export AGLIT_AUTO_INSTALL_UPDATES="${AGLIT_AUTO_INSTALL_UPDATES-1}"
case "$AGLIT_AUTO_INSTALL_UPDATES" in
  0|1) ;;
  *) echo "AGLIT_AUTO_INSTALL_UPDATES must be 0 or 1." >&2; exit 1 ;;
esac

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
    'AGLIT_DISABLE_AUTO_UPDATER',
    'AGLIT_AUTO_INSTALL_UPDATES',
    'HOST_RUNTIME_TARGETS_B64',
    'HOST_FANOUT_GUEST_TARGETS_B64',
)
payload = {key: os.environ.get(key, '') for key in keys}
print(base64.b64encode(json.dumps(payload, separators=(',', ':')).encode('utf-8')).decode('ascii'))
PY
}

MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/pipeline-app/data/managed-device-registry.json"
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
RECOVER_IDLE_BOOTSTRAP=0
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
MANAGED_CHROME_POLICY_SCRIPT_B64="$(base64 < "$ROOT_DIR/scripts/deploy/install-managed-chrome-file-url-policy.sh" | tr -d '\n')"
MANAGED_MACOS_TCC_SCRIPT_B64="$(base64 < "$MANAGED_MACOS_TCC_SCRIPT_PATH" | tr -d '\n')"
MANAGED_MACOS_RETENTION_SCRIPT_B64="$(python3 "$ROOT_DIR/scripts/deploy/managed-macos-deploy-retention.py" --bundle-source-base64)"
MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64="$(base64 < "$ROOT_DIR/scripts/deploy/managed-macos-replayd-watchdog.py" | tr -d '\n')"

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
    --recover-idle-bootstrap)
      RECOVER_IDLE_BOOTSTRAP=1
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

# A runtime-only desktop patch does not change the model signer. Reinstalling it
# here can stall or reject a healthy app rollout while model streams are active.
# Full provisioning still bootstraps the signer unless explicitly overridden.
if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" && -z "${AGLIT_SKIP_MODEL_PROXY_BOOTSTRAP+x}" ]]; then
  SKIP_MODEL_PROXY_BOOTSTRAP=1
fi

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

source_free_kib="$(df -Pk "$SOURCE_APP" | awk 'END { print $4 }')"
if [[ "$source_free_kib" =~ ^[0-9]+$ ]] && (( source_free_kib < 25 * 1024 * 1024 )); then
  echo "WARNING: deploy source has less than 25 GiB free (${source_free_kib} KiB). Clean build artifacts before the next rollout." >&2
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

preserve_native_host_controller() {
  local app entry source found=1
  for app in "/Applications/Aglit AI.app" "$HOME/Applications/Aglit AI.app"; do
    entry="$app/Contents/Resources/customer-host-entry.json"
    if [[ ! -e "$entry" && ! -L "$entry" ]]; then continue; fi
    # This is preservation only: a marker never grants VM or device authority.
    # An unverified marker also forbids destructive legacy cleanup.
    if [[ ! -d "$app" || -L "$app" || ! -f "$entry" || -L "$entry" ]] ||
      ! /usr/bin/codesign --verify --deep --strict -R '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"' "$app" >/dev/null 2>&1 ||
      [[ "$(/usr/bin/plutil -extract kind raw -o - "$entry" 2>/dev/null)" != 'aglit-customer-controller-entry-v1' ]] ||
      [[ "$(/usr/bin/plutil -extract runtimeMode raw -o - "$entry" 2>/dev/null)" != 'production' ]] ||
      [[ "$(/usr/bin/plutil -extract modelExecution raw -o - "$entry" 2>/dev/null)" != 'guest' ]] ||
      [[ "$(/usr/bin/plutil -extract hostTaskRuntime raw -o - "$entry" 2>/dev/null)" != 'false' ]]; then
      echo "Host controller could not be verified; refusing legacy physical-host cleanup: $app" >&2
      return 2
    fi
    source="$(/usr/bin/plutil -extract sourceCommit raw -o - "$entry" 2>/dev/null)"
    if [[ ! "$source" =~ ^[a-f0-9]{40}$ ]]; then return 2; fi
    echo "Preserving verified native host controller: $app"
    found=0
  done
  return "$found"
}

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

  local preservation_status
  if preserve_native_host_controller; then return 0; else preservation_status=$?; fi
  if [[ "$preservation_status" != 1 ]]; then return "$preservation_status"; fi

  process_match_pattern() {
    local pattern="$1"
    if [[ "$pattern" == /* ]]; then
      printf "^[/]%s" "${pattern#/}"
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
const runtimeData = require(path.join(repoRoot, "scripts/deploy/managed-runtime-data.cjs"));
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
  target.runtimeDataBase64 = runtimeData.runtimeDataBase64(repoRoot, deviceId);
  target.runtimeDataSeedScriptBase64 = runtimeData.seedScriptBase64;
  target.privateWorkspacePreservationScriptBase64 = fs.readFileSync(
    path.join(repoRoot, "scripts/deploy/managed-private-workspace.py")
  ).toString("base64");
  target.privateWorkspaceAsarReaderScriptBase64 = fs.readFileSync(
    path.join(repoRoot, "scripts/deploy/asar-closed-inventory.py")
  ).toString("base64");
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
  printf '%s' "$resolved_host_json" | ROOT_DIR="$ROOT_DIR" node -e '
const fs = require("fs");
const path = require("path");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const repoRoot = process.env.ROOT_DIR;
const runtimeData = require(path.join(repoRoot, "scripts/deploy/managed-runtime-data.cjs"));
for (const target of data.hostTargets || []) {
  target.runtimeDataBase64 = runtimeData.runtimeDataBase64(repoRoot, target.deviceId);
  target.runtimeDataSeedScriptBase64 = runtimeData.seedScriptBase64;
}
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
if [[ "$RECOVER_IDLE_BOOTSTRAP" == "1" && ( "$HOST_TARGET_COUNT" != "0" || "$GUEST_TARGET_COUNT" != "1" ) ]]; then
  echo "Idle bootstrap recovery requires exactly one managed guest and no physical-host app target." >&2
  exit 1
fi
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
if [[ "$DELTA_UNPACKED_RUNTIME_ONLY" == "1" && "$SIGN_STAGED_APP" == "0" ]]; then
  test -x "$SOURCE_APP/Contents/MacOS/Aglit AI"
  test -f "$SOURCE_APP/Contents/Info.plist"
  test -f "$SOURCE_APP/Contents/_CodeSignature/CodeResources"
  /usr/bin/codesign --verify --deep --strict "$SOURCE_APP"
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

if [[ -n "${AGLIT_MANAGED_SSH_JUMP_HOST:-}" ]]; then
  SSH_BASE_ARGS+=(-J "$AGLIT_MANAGED_SSH_JUMP_HOST")
fi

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

# Sum logical bytes in the sealed app only; allocated du blocks undercount sparse
# files and APFS clones that will be materialized by the guest tar extraction.
source_bundle_kib="$(python3 - "$SOURCE_APP" <<'PY_BUNDLE_SIZE'
import os, stat, sys
size = 0
def fail_inventory(error):
    raise error
for root, dirs, files in os.walk(sys.argv[1], followlinks=False, onerror=fail_inventory):
    for name in dirs + files:
        info = os.lstat(os.path.join(root, name))
        size += 4096
        if stat.S_ISREG(info.st_mode):
            size += (info.st_size + 4095) // 4096 * 4096
print(max(1, (size + 1023) // 1024))
PY_BUNDLE_SIZE
)"

ensure_remote_host_disk_headroom() {
  local budget_script="$ROOT_DIR/scripts/deploy/managed-host-disk-budget.sh"
  if [[ "$HOST_LOCAL_MODE" == "1" ]]; then
    /bin/bash "$budget_script" "$DEPLOY_ROOT" "$GUEST_TARGET_COUNT" "$DELTA_UNPACKED_RUNTIME_ONLY" "$source_bundle_kib"
  else
    ssh "${SSH_BASE_ARGS[@]}" "$TAILSCALE_HOST" \
      "/bin/bash -s -- $(printf '%q' "$DEPLOY_ROOT") $(printf '%q' "$GUEST_TARGET_COUNT") $(printf '%q' "$DELTA_UNPACKED_RUNTIME_ONLY") $(printf '%q' "$source_bundle_kib")" \
      < "$budget_script"
  fi
}

ensure_remote_host_disk_headroom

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
  run_host_shell "export PATH; $(declare -f preserve_native_host_controller)"$'\n''
set +e
if preserve_native_host_controller; then exit 0; else preservation_status=$?; fi
if [ "$preservation_status" != 1 ]; then exit "$preservation_status"; fi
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
pkill -TERM -f "^/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1 || true
pkill -TERM -f "^/Applications/Aglit AI.app/Contents/Resources/app/node_modules/cloudflared" >/dev/null 2>&1 || true
pkill -TERM -f "^/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared" >/dev/null 2>&1 || true
sleep 2
if launchctl print "gui/$uid/$label" >/dev/null 2>&1; then
  echo "Warning: physical host managed runtime is still loaded after cleanup; continuing VM-only rollout." >&2
fi
if pgrep -f "^/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" >/dev/null 2>&1; then
  echo "Warning: physical host Aglit AI process is still running after cleanup; continuing VM-only rollout." >&2
fi
' || echo "Warning: unable to verify physical host cleanup over SSH; continuing VM-only rollout." >&2
}

if [[ "$HOST_TARGET_COUNT" == "0" ]]; then
  disable_remote_physical_host_managed_runtime_for_vm_target
fi

release_remote_lock() {
  run_host_shell "
recovery_lock=\"\$HOME/.aglit-vm-recovery/operation.lock\"
if [ -f \"\$recovery_lock/deploy_id\" ] && [ \"\$(cat \"\$recovery_lock/deploy_id\")\" = '$deploy_id' ]; then
  rm -f \"\$recovery_lock/deploy_id\"
  rmdir \"\$recovery_lock\"
fi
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
    ssh \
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

# Delta transport reconstructs the complete signed installer bundle in an owned
# staging directory. It never patches or activates a serving generation.
try_verified_bundle_delta_transfer() {
  local expected_cdhash source_bundle_id expected_build_hash source_info
  local cache_q incoming_q incoming_path stage_root_q target_q baseline_status
  expected_cdhash="$(codesign -dv --verbose=4 "$SOURCE_APP" 2>&1 | awk -F= '/^CDHash=/{print $2;exit}')"
  source_bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$SOURCE_APP/Contents/Info.plist" 2>/dev/null)"
  [[ "$expected_cdhash" =~ ^[a-fA-F0-9]{40}$ ]] || return 1
  [[ "$source_bundle_id" =~ ^[a-zA-Z0-9.-]+$ ]] || return 1
  codesign --verify --deep --strict "$SOURCE_APP" >/dev/null 2>&1 || return 1
  source_info="$SOURCE_APP/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json"
  [[ -f "$source_info" ]] || source_info="$SOURCE_APP/Contents/Resources/app/dist-electron/desktop-app/build-info.json"
  [[ -f "$source_info" ]] || return 1
  expected_build_hash="$(shasum -a 256 "$source_info" | awk '{print $1}')"
  cache_q="$(shell_quote "$host_payload_cache_root")"
  target_q="$(shell_quote "$host_payload_app")"
  incoming_path="$DEPLOY_ROOT/$deploy_id/.transport-delta-$host_payload_name"
  incoming_q="$(shell_quote "$incoming_path")"
  stage_root_q="$(shell_quote "$DEPLOY_ROOT/$deploy_id")"
  if ! baseline_status="$(run_host_shell "
    set -e
    test ! -L $cache_q
    test -d $target_q && test ! -L $target_q
    codesign --verify --deep --strict $target_q >/dev/null 2>&1
    baseline_id=\$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' $target_q/Contents/Info.plist)
    test \"\$baseline_id\" = '$source_bundle_id'
    test ! -e $incoming_q && test ! -L $incoming_q
    mkdir -p $stage_root_q
    test ! -L $stage_root_q
    # APFS cloning preserves the verified baseline without editing its files.
    cp -cR $target_q $incoming_q
    printf 'ready\\n'
  ")"; then
    run_host_shell "rm -rf $incoming_q" >/dev/null 2>&1 || true
    return 1
  fi
  [[ "$baseline_status" == "ready" ]] || return 1
  echo "Transfer mode: delta-preferred; reconstructing complete signed bundle from verified host cache."
  if ! "${RSYNC_BASE_CMD[@]}" -a --delete --checksum --no-whole-file --partial --stats \
      --timeout="${AGLIT_MANAGED_HOST_TRANSFER_IO_TIMEOUT_SECONDS:-60}" \
      "$SOURCE_APP/" "${TAILSCALE_HOST}:$(printf '%q' "$incoming_path")/"; then
    run_host_shell "rm -rf $incoming_q" >/dev/null 2>&1 || true
    return 1
  fi
  if ! run_host_shell "
    set -e
    codesign --verify --deep --strict $incoming_q >/dev/null 2>&1
    actual_cdhash=\$(codesign -dv --verbose=4 $incoming_q 2>&1 | awk -F= '/^CDHash=/{print \$2;exit}')
    test \"\$actual_cdhash\" = '$expected_cdhash'
    info=$incoming_q/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json
    if [ ! -f \"\$info\" ]; then info=$incoming_q/Contents/Resources/app/dist-electron/desktop-app/build-info.json; fi
    actual_build_hash=\$(shasum -a 256 \"\$info\" | awk '{print \$1}')
    test \"\$actual_build_hash\" = '$expected_build_hash'
    rm -rf $target_q
    mv $incoming_q $target_q
    touch $target_q
  "; then
    run_host_shell "rm -rf $incoming_q" >/dev/null 2>&1 || true
    return 1
  fi
  echo "Delta transport verified against source signature and build metadata; normal guest admission remains required."
  return 0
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

  if [[ "${AGLIT_MANAGED_PREFER_DELTA_TRANSFER:-0}" == "1" ]]; then
    if try_verified_bundle_delta_transfer; then return 0; fi
    echo "Delta transfer unavailable or verification failed; falling back to complete verified archive transport."
  fi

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
# The minute poller and deployments share an atomic physical-host gate.
run_host_shell "set -eu; umask 077; mkdir -p \"\$HOME/.aglit-vm-recovery\"; mkdir \"\$HOME/.aglit-vm-recovery/operation.lock\"; printf '%s' '$deploy_id' > \"\$HOME/.aglit-vm-recovery/operation.lock/deploy_id\""
run_host_shell "rm -rf '$DEPLOY_ROOT/$deploy_id'" >/dev/null
prune_remote_host_deploy_cache
ensure_remote_host_disk_headroom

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
    # The physical-host payload cache is locked for this rollout. Rehash actual
    # cached bytes before omitting an unchanged Codex package from the uplink;
    # the complete cached package remains available for guest staging/signature checks.
    copy_codex_component() {
      local relative="$1" identity component_helper remote_check
      component_helper="$ROOT_DIR/scripts/deploy/managed-mac-component-fingerprint.py"
      [[ -f "$component_helper" ]] || return 0
      identity="$(python3 "$component_helper" "$source_runtime_root/$relative")" || return 0
      remote_check='for python in "$HOME/.local/bin/python3" /opt/homebrew/bin/python3 /usr/local/bin/python3; do if test -x "$python"; then exec "$python" - '
      remote_check+="$(shell_quote "$host_payload_app/Contents/Resources/app.asar.unpacked/$relative") $(shell_quote "$identity"); fi; done; exit 1"
      if HOST_TRANSFER_TIMEOUT_SECONDS=15 run_host_transfer_ssh "$TAILSCALE_HOST" "$remote_check" < "$component_helper" >/dev/null 2>&1; then
        echo "Reusing byte-verified host component: $relative"
        return 1
      fi
      return 0
    }
    runtime_delta_entries=(dist-electron)
    if [[ -d "$source_runtime_root/dist" ]]; then
      runtime_delta_entries+=(dist)
    fi
    if [[ -d "$source_runtime_root/node_modules/@openai/codex" ]] && copy_codex_component node_modules/@openai/codex; then
      runtime_delta_entries+=(node_modules/@openai/codex)
    fi
    if [[ -d "$source_runtime_root/node_modules/@aglit-ai/sdk" ]]; then
      runtime_delta_entries+=(node_modules/@aglit-ai/sdk)
    fi
    if [[ ! -d "$source_runtime_root/node_modules/@aglit-ai/types" ]]; then
      echo "Managed runtime delta is missing its current shared types package" >&2
      exit 1
    fi
    runtime_delta_entries+=(node_modules/@aglit-ai/types)
    if [[ -d "$source_runtime_root/node_modules/undici" ]]; then
      runtime_delta_entries+=(node_modules/undici)
    fi
    for codex_native_dir in "$source_runtime_root"/node_modules/@openai/codex-darwin-*; do
      if [[ -d "$codex_native_dir" ]] && copy_codex_component "node_modules/@openai/$(basename "$codex_native_dir")"; then
        runtime_delta_entries+=("node_modules/@openai/$(basename "$codex_native_dir")")
      fi
    done
    delta_entry_suffix="${deploy_id}-${HOST_IDENTIFIER}"
    delta_entry_suffix="${delta_entry_suffix//[^A-Za-z0-9._-]/-}"
    bundled_workspace_delta_entry="__aglit_bundled_workspaces-${delta_entry_suffix}"
    bundled_action_tools_delta_entry="__aglit_action_tools-${delta_entry_suffix}"
    bundled_webauthn_proxy_delta_entry="__aglit_chrome_extension-${delta_entry_suffix}"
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
    bundled_webauthn_proxy_resources="$SOURCE_APP/Contents/Resources/chrome-extension"
    if [[ -d "$bundled_webauthn_proxy_resources" ]]; then
      cp -R "$bundled_webauthn_proxy_resources" "$runtime_delta_stage_root/$bundled_webauthn_proxy_delta_entry"
      runtime_delta_tar_args+=(-C "$runtime_delta_stage_root" "$bundled_webauthn_proxy_delta_entry")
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
        if [ -d \"\$incoming_dir/node_modules/undici\" ]; then
          mkdir -p \"\$target_parent/node_modules\"
          rm -rf \"\$target_parent/node_modules/undici\"
          mv \"\$incoming_dir/node_modules/undici\" \"\$target_parent/node_modules/undici\"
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
        webauthn_proxy_delta_dir=\$(find \"\$incoming_dir\" -maxdepth 1 -type d -name '__aglit_chrome_extension*' -print -quit)
        if [ -n \"\$webauthn_proxy_delta_dir\" ]; then
          rm -rf \"\$target_resources/chrome-extension\"
          mv \"\$webauthn_proxy_delta_dir\" \"\$target_resources/chrome-extension\"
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
      # CodeResources is bound by the CodeDirectory embedded in the signed launcher.
      # Transfer both from the sealed source; retaining the old launcher breaks --no-sign.
      run_host_shell "mkdir -p $(shell_quote "$host_payload_app/Contents/MacOS")" >/dev/null
      "${RSYNC_BASE_CMD[@]}" "${rsync_args[@]}" \
        "$SOURCE_APP/Contents/MacOS/Aglit AI" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app/Contents/MacOS")/"
      "${RSYNC_BASE_CMD[@]}" "${rsync_args[@]}" \
        "$SOURCE_APP/Contents/Info.plist" \
        "${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app/Contents")/"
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

ensure_remote_host_disk_headroom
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
            os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
    seed_env = dict(os.environ, AGLIT_MANAGED_RUNTIME_DATA_B64=target['runtimeDataBase64'])
    subprocess.run(['python3', '-', 'Aglit AI'],
                   input=base64.b64decode(target['runtimeDataSeedScriptBase64']),
                   env=seed_env, check=True, timeout=30)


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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
            os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
    seed_env = dict(os.environ, AGLIT_MANAGED_RUNTIME_DATA_B64=target['runtimeDataBase64'])
    subprocess.run(['python3', '-', 'Aglit AI'],
                   input=base64.b64decode(target['runtimeDataSeedScriptBase64']),
                   env=seed_env, check=True, timeout=30)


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
  command="printf %s $(printf '%q' "$MANAGED_MACOS_TCC_SCRIPT_B64") | base64 -D | $(printf '%q' "$runtime_python") - --require-native-codex --grant-system-services --install-native-consent-helper-source $(printf '%q' "$MANAGED_MACOS_TCC_SCRIPT_B64")"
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
  printf 'env PATH=%q PYTHONDONTWRITEBYTECODE=%q HOST_FANOUT_DEPLOY_ROOT=%q HOST_FANOUT_DEPLOY_ID=%q HOST_FANOUT_HOST_IDENTIFIER=%q HOST_FANOUT_HTTP_GATEWAY=%q HOST_FANOUT_PAYLOAD_ROOT=%q HOST_FANOUT_PAYLOAD_NAME=%q HOST_FANOUT_TARGET_APP=%q HOST_FANOUT_SMOKE_WAIT_SECONDS=%q HOST_FANOUT_SIGN_STAGED_APP=%q HOST_FANOUT_SIGN_IDENTITY=%q HOST_FANOUT_DELTA_JS_ONLY=%q HOST_FANOUT_DELTA_UNPACKED_RUNTIME_ONLY=%q HOST_FANOUT_ALLOW_UNPACKED_RUNTIME_DELTA=%q HOST_FANOUT_ALLOW_ACTIVE_WEBRTC_PROMOTION=%q HOST_FANOUT_RECOVER_IDLE_BOOTSTRAP=%q HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE=%q HOST_FANOUT_CAPTURE_DISPLAY=%q HOST_FANOUT_TART_RUN_EXTRA_ARGS=%q HOST_FANOUT_GUEST_LOCK_TTL_SECONDS=%q HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS=%q HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS=%q HOST_FANOUT_MANAGED_CHROME_POLICY_SCRIPT_B64=%q HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64=%q HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64=%q HOST_FANOUT_MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64=%q AGLIT_CLOUDFLARE_TURN_TTL_SECONDS=%q AGLIT_WEBRTC_MEDIA_FANOUT=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL=%q AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL=%q AGLIT_MANAGED_GENERATION_NICE=%q AGLIT_MANAGED_GENERATIONS_KEEP=%q %q -c %q' \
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
    "$RECOVER_IDLE_BOOTSTRAP" \
    "$SKIP_DESKTOP_CAPTURE_READY_GATE" \
    "$CAPTURE_DISPLAY" \
    "${AGLIT_TART_RUN_EXTRA_ARGS:-}" \
    "$GUEST_LOCK_TTL_SECONDS" \
    "$PROMOTE_TIMEOUT_SECONDS" \
    "$GUEST_METADATA_TIMEOUT_SECONDS" \
    "$MANAGED_CHROME_POLICY_SCRIPT_B64" \
    "$MANAGED_MACOS_TCC_SCRIPT_B64" \
    "$MANAGED_MACOS_RETENTION_SCRIPT_B64" \
    "$MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64" \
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
    HOST_FANOUT_RECOVER_IDLE_BOOTSTRAP="$RECOVER_IDLE_BOOTSTRAP" \
    HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE="$SKIP_DESKTOP_CAPTURE_READY_GATE" \
    HOST_FANOUT_CAPTURE_DISPLAY="$CAPTURE_DISPLAY" \
    HOST_FANOUT_TART_RUN_EXTRA_ARGS="${AGLIT_TART_RUN_EXTRA_ARGS:-}" \
    HOST_FANOUT_GUEST_LOCK_TTL_SECONDS="$GUEST_LOCK_TTL_SECONDS" \
    HOST_FANOUT_PROMOTE_TIMEOUT_SECONDS="$PROMOTE_TIMEOUT_SECONDS" \
    HOST_FANOUT_GUEST_METADATA_TIMEOUT_SECONDS="$GUEST_METADATA_TIMEOUT_SECONDS" \
    HOST_FANOUT_MANAGED_CHROME_POLICY_SCRIPT_B64="$MANAGED_CHROME_POLICY_SCRIPT_B64" \
    HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64="$MANAGED_MACOS_TCC_SCRIPT_B64" \
    HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64="$MANAGED_MACOS_RETENTION_SCRIPT_B64" \
    HOST_FANOUT_MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64="$MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64" \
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
        'AGLIT_DISABLE_AUTO_UPDATER',
        'AGLIT_AUTO_INSTALL_UPDATES',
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
recover_idle_bootstrap = os.environ.get('HOST_FANOUT_RECOVER_IDLE_BOOTSTRAP') == '1'
skip_desktop_capture_ready_gate = (
    os.environ.get('HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE') == '1'
)
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1440x900px').strip() or '1440x900px'
managed_chrome_policy_script = base64.b64decode(os.environ['HOST_FANOUT_MANAGED_CHROME_POLICY_SCRIPT_B64'])
managed_macos_tcc_script_b64 = os.environ.get('HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64', '')
managed_macos_retention_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64']
managed_macos_replayd_watchdog_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64']
managed_macos_tcc_script_bytes = base64.b64decode(managed_macos_tcc_script_b64) if managed_macos_tcc_script_b64 else b''
tart_run_extra_args_raw = os.environ.get('HOST_FANOUT_TART_RUN_EXTRA_ARGS', '').strip()
guest_full_bundle_min_free_kib = 25 * 1024 * 1024
# Keep the installation reserve on the guest filesystem in both modes.
# Host transport separately budgets measured staging/backing-image writes.
guest_runtime_delta_min_free_kib = 25 * 1024 * 1024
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
is_demo_computer = (sys.argv[5] if len(sys.argv) > 5 else '0').strip().lower() in {'1', 'true', 'yes'}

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
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['requireAnywhereAccessTwoFactor'] = require_two_factor
if is_demo_computer:
    settings['isDemoComputer'] = True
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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

def build_http_signature_payload():
    if os.path.exists(http_signature_archive_path):
        os.remove(http_signature_archive_path)
    if not delta_unpacked_runtime_only:
        return
    app_path = os.path.join(host_payload_root, host_payload_name)
    entries = ['Contents/_CodeSignature', 'Contents/MacOS/Aglit AI', 'Contents/Info.plist']
    required = ['Contents/_CodeSignature/CodeResources', *entries[1:]]
    if not all(os.path.isfile(os.path.join(app_path, entry)) for entry in required):
        if not sign_staged_app:
            raise RuntimeError('Deployer-sealed runtime delta is missing its signed outer closure')
        return
    run(
        ['tar', '--no-mac-metadata', '-cf', http_signature_archive_path, '-C', app_path, *entries],
        timeout=120,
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
    aglit_types_package = os.path.join(host_runtime_root, 'node_modules', '@aglit-ai', 'types')
    if not os.path.isdir(aglit_types_package):
        raise RuntimeError('Managed host runtime payload is missing its current shared types package')
    runtime_entries.append(os.path.join('node_modules', '@aglit-ai', 'types'))
    if os.path.isdir(os.path.join(host_runtime_root, 'node_modules', 'undici')):
        runtime_entries.append(os.path.join('node_modules', 'undici'))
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
    # Append resource subtrees under the existing guest wire names without copying
    # them into (and then deleting them from) the sealed source application.
    # Dereference only these resource entries to retain copytree's historical
    # behavior; the runtime archive above retains its original symlink semantics.
    resources_root = os.path.join(host_payload_root, host_payload_name, 'Contents', 'Resources')
    for source_name, wire_prefix in (
        ('workspaces', '__aglit_bundled_workspaces'),
        ('action-tools', '__aglit_action_tools'),
        ('chrome-extension', '__aglit_chrome_extension'),
    ):
        if not os.path.isdir(os.path.join(resources_root, source_name)):
            continue
        wire_name = f'{wire_prefix}-{deploy_temp_suffix}'
        run(
            ['tar', '--no-mac-metadata', '-rhf', http_unpack_archive_path,
             '-s', f'|^{source_name}|{wire_name}|',
             '-C', resources_root, source_name],
            timeout=60 * 60,
        )
    build_http_signature_payload()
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

def assert_vm_launcher_loaded(vm_name):
    # A running VM alone can outlive a removed startup service. Do not enable
    # a deliberately stopped service or restart a user's live VM during deploy.
    service = f'gui/{os.getuid()}/ai.aglit.{vm_name}-vm'
    result = subprocess.run(
        ['launchctl', 'print', service], capture_output=True, text=True, timeout=15
    )
    if result.returncode != 0 or not re.search(r'^\s*state = running\s*$', result.stdout, re.MULTILINE):
        raise RuntimeError(
            f'Managed VM startup service "{service}" is missing or not running; '
            'recover the host startup service explicitly before deployment. '
            'Refusing promotion with no persistent VM recovery.'
        )

def ensure_vm_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is not True:
        raise RuntimeError(f'Tart VM "{vm_name}" is not running; refusing to start VM during deploy.')
    assert_vm_launcher_loaded(vm_name)
    try:
        # The deployment's guest commands use SSH. A separate Tart exec probe can
        # consume a metadata timeout on a broken vsock socket even when SSH and
        # the serving generation are healthy. Verify the required transport once.
        tart_shell(vm_name, 'true', timeout=GUEST_METADATA_TIMEOUT_SECONDS)
    except Exception as shell_exc:
        raise RuntimeError(
            f'Tart VM "{vm_name}" is running but guest SSH is unavailable; '
            'refusing to restart or repair a running VM during deploy. '
            'Recover guest SSH out-of-band, then rerun deploy.'
        ) from shell_exc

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
    config_path = os.path.join(os.path.expanduser(os.environ.get('TART_HOME', '~/.tart')), 'vms', vm_name, 'config.json')
    with open(config_path, encoding='utf-8') as handle:
        display_refit = json.load(handle).get('displayRefit')
    if display_refit is not False:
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
  local softnet_bin owner permissions
  for softnet_bin in /usr/local/bin/softnet /opt/homebrew/bin/softnet "${{HOME}}/.local/bin/softnet" "$(command -v softnet 2>/dev/null || true)"; do
    [[ -n "$softnet_bin" && -x "$softnet_bin" ]] || continue
    owner="$(/usr/bin/stat -f '%Su' "$softnet_bin" 2>/dev/null || true)"
    permissions="$(/usr/bin/stat -f '%Sp' "$softnet_bin" 2>/dev/null || true)"
    if [[ "$owner" == "root" && "$permissions" == -rws* ]] || /usr/bin/sudo -n true >/dev/null 2>&1; then
      export PATH="$(dirname "$softnet_bin"):${{PATH}}"
      return 0
    fi
  done
  return 1
}}

vm_state() {{
  "$tart_bin" get "$vm_name" --format json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("State") or "")' 2>/dev/null || true
}}

while true; do
  if [[ "$(vm_state)" == "running" ]]; then
    sleep 15
    continue
  fi

  # Preserve the VM's configured CPU and memory, including operator reductions.
  if [[ -n "$vm_display" ]]; then
    "$tart_bin" set "$vm_name" --display "$vm_display" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  display_refit="$(python3 -c 'import json,os,sys; p=os.path.join(os.path.expanduser(os.environ.get("TART_HOME", "~/.tart")), "vms", sys.argv[1], "config.json"); print("false" if json.load(open(p)).get("displayRefit") is False else "required")' "$vm_name")"
  if [[ "$display_refit" != "false" ]]; then
    "$tart_bin" set "$vm_name" --no-display-refit >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  # Keep managed guests isolated from private LANs while using the host's
  # reliable uplink. Fall back to Tart NAT instead of boot-looping when a
  # host does not have an executable Softnet helper yet.
  # Aglit owns the viewer and input; Tart is only the background VM engine.
  tart_run_args=(--no-graphics)
  if softnet_ready; then
    tart_run_args+=(--net-softnet)
  else
    printf 'Softnet is unavailable; starting %s with Tart NAT. Install Softnet, then restart the VM to enable isolation.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  fi
  if [[ -n "$tart_run_extra_args_raw" ]]; then
    # Split operator-provided Tart run flags such as "--capture-system-keys".
    # Keep this configurable because Tart's supported device flags vary by version.
    read -r -a tart_run_extra_args <<< "$tart_run_extra_args_raw"
    for tart_run_extra_arg in "${{tart_run_extra_args[@]}}"; do
      if [[ "$tart_run_extra_arg" != "--no-graphics" ]]; then
        tart_run_args+=("$tart_run_extra_arg")
      fi
    done
  fi
  "$tart_bin" run ${{tart_run_args[@]+"${{tart_run_args[@]}}"}} "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 &
  tart_pid=$!
  # Deployment admission budgets measured host writes; guest installation
  # reserve is checked in the guest. Do not retain the retired host reserve
  # monitor: its removed helper would make every live VM look unhealthy.
  while kill -0 "$tart_pid" 2>/dev/null; do
    sleep 15
  done
  wait "$tart_pid" || true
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
    if vm_name not in guest_shell_ssh_unavailable:
        # Resolve the originally registered VM on this authenticated physical host.
        # A device DNS name can also identify the host, rather than its guest.
        try:
            ip_result = run([tart, 'ip', vm_name], timeout=8, check=False)
            raw = ip_result.stdout.decode('utf-8', 'replace').strip() if ip_result.stdout else ''
            ip = raw.splitlines()[-1].strip() if raw else ''
            if ip.count('.') == 3 and all(part.isdigit() and 0 <= int(part) <= 255 for part in ip.split('.')):
                ssh_target = f'admin@{ip}'
        except Exception:
            pass  # Preserve an existing registered guest SSH destination.
    if ssh_target:
        try:
            # Keep large retention/repair scripts out of SSH's command argument.
            # Frame the script ahead of the original stdin so binary/secrets input
            # reaches the requested command unchanged and is never shell-quoted.
            command_bytes = shell_command.encode('utf-8')
            framed_input = len(command_bytes).to_bytes(8, 'big') + command_bytes + (input_bytes or b'')
            runner = """import shlex, subprocess, sys, tempfile
stream = sys.stdin.buffer
header = stream.read(8)
if len(header) != 8:
    raise SystemExit(125)
size = int.from_bytes(header, 'big')
if not 0 < size <= 64 * 1024 * 1024:
    raise SystemExit(125)
command = stream.read(size)
if len(command) != size:
    raise SystemExit(125)
# A private temporary script also avoids the OS per-argument exec limit.
with tempfile.NamedTemporaryFile(prefix="aglit-deploy-shell-", mode="w", encoding="utf-8") as script:
    script.write(command.decode("utf-8"))
    script.flush()
    result = subprocess.run(["/bin/sh", "-lc", ". " + shlex.quote(script.name)], input=stream.read(),
                            stdout=sys.stdout.buffer, stderr=sys.stderr.buffer)
raise SystemExit(result.returncode)
"""
            remote_command = shlex.join(['python3', '-c', runner])
            ssh_options = [
                '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                '-o', 'UserKnownHostsFile=/dev/null',
            ]
            if os.path.basename(vm_name) == vm_name and vm_name not in ('.', '..'):
                import stat
                for leaf in (f'aglit-managed-{vm_name}.known_hosts', f'aglit-host-{vm_name}-known_hosts'):
                    known_hosts = os.path.expanduser(os.path.join('~', '.ssh', leaf))
                    if not os.path.lexists(known_hosts):
                        continue
                    pin = os.lstat(known_hosts)
                    if not stat.S_ISREG(pin.st_mode) or pin.st_uid != os.getuid() or pin.st_mode & 0o022 or not 0 < pin.st_size <= 65536:
                        raise RuntimeError('Original guest SSH pin is not a protected regular file')
                    ssh_options = [
                        '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                        '-o', f'HostKeyAlias=aglit-guest-{vm_name}',
                        '-o', f'UserKnownHostsFile={known_hosts}',
                    ]
                    break
            ssh_result = run(
                [
                    'ssh', *ssh_options, '-o', 'LogLevel=ERROR',
                    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                    '-o', 'ServerAliveCountMax=4', ssh_target, remote_command,
                ],
                input_bytes=framed_input,
                timeout=timeout,
                check=check,
            )
            # check=False allows a guest command to report failure, but SSH 255 means
            # the transport itself failed and must use the existing Tart recovery path.
            if ssh_result.returncode != 255:
                return ssh_result
            raise RuntimeError('guest SSH transport unavailable')
        except Exception as exc:
            raise RuntimeError(
                f'guest SSH command failed for {vm_name} via {ssh_target}: {exc}'
            ) from exc
    raise RuntimeError(f'guest SSH address unavailable for {vm_name}')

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

def supervisor_python(vm_name, argv, script_bytes, *, timeout=None, preflight_transport=False):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<supervisor-python>", "exec"))'
    )
    command = shlex.join(['python3', '-c', runner, encoded_script, *argv])
    return tart_shell(vm_name, command, timeout=timeout)


def guest_deploy_lock_dir(slug):
    return os.path.join(deploy_root, f'.guest-deploy-lock-{slug}')

def acquire_guest_deploy_lock(vm_name, slug, device_name):
    lock_dir = guest_deploy_lock_dir(slug)
    result = tart_shell(
        vm_name,
        f'''
set -e
lock_dir={q(lock_dir)}
mkdir -p {q(deploy_root)}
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
    result = tart_shell(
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
test -f "$runtime_root/dist-electron/desktop-app/electron/codex-native-preflight.js"
# Authenticate the complete copied candidate before its first native execution.
if [ {q('1' if sign_staged_app else '0')} != "1" ]; then
  codesign --verify --deep --strict "$stage_app"
fi
# This is a bounded verification process, not an untracked managed app root.
# Name argv[0] explicitly so older live controllers cannot reap it before handoff.
ELECTRON_RUN_AS_NODE=1 /bin/bash -c 'exec -a aglit-codex-native-preflight "$@"' -- \
  "$stage_app/Contents/MacOS/Aglit AI" \
  "$runtime_root/dist-electron/desktop-app/electron/codex-native-preflight.js" "$stage_app"
test -e "$stage_app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper.app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper (Renderer).app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)"
''',
        # Deep signature verification reads the full bundle, not just metadata.
        timeout=GUEST_SIGN_TIMEOUT_SECONDS if not sign_staged_app else 30,
        check=False,
    )
    if result.returncode:
        # This fixed verification command receives no credentials or record values.
        # Preserve its bounded native/signature error instead of losing it in the
        # outer transport exception sanitizer.
        for output in (result.stdout, result.stderr):
            if output:
                print('Staged bundle verification: ' + output.decode('utf-8', 'replace')[-4096:], flush=True)
        raise RuntimeError('Staged bundle verification failed')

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

def record_guest_current_generation(vm_name, slug, app_path, supervisor_port, expected_active_id):
    # Read back the exact serving generation after handoff; the retention helper
    # reconciles a retired current marker only with this complete cleanup receipt.
    status = supervisor_status(vm_name, supervisor_port)
    supervisor = (status or {}).get('supervisor') or {}
    active = (supervisor.get('generations') or {}).get(expected_active_id) or {}
    if (not expected_active_id or supervisor.get('activeGenerationId') != expected_active_id
            or active.get('status') != 'ready' or active.get('appPath') != app_path):
        raise RuntimeError('Cannot record current generation without exact active ownership')
    if (active.get('deployCleanup') or {}).get('status') != 'complete':
        proof = active.get('deployServing') or {}
        if (proof.get('generationId') != expected_active_id or proof.get('appPath') != app_path
                or not proof.get('fingerprint') or not proof.get('gitCommit')
                or active.get('desktopCaptureReady') is not True):
            raise RuntimeError('Cannot defer retention marker without verified serving proof')
        print('serving verified; cleanup pending, preserving existing retention markers and rollback owners')
        return
    encoded_status = base64.b64encode(json.dumps(status).encode()).decode()
    command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    tart_shell(vm_name,
               f"python3 -c {q(command)} --deploy-root {q(deploy_root)} --record-current-app {q(app_path)} --slug {q(slug)} "
               f"--promotion-status-base64 {q(encoded_status)} --expected-active-id {q(expected_active_id)} "
               f"--recover-stale-markers --supervisor-port {q(str(supervisor_port))}",
               timeout=900)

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
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --during-deploy --keep 0 --min-age-seconds 60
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

while :; do
  rm -f "$lock_dir/rerun"
  # Stages and backups use the same fail-closed reference/session/rollback checks as generations.
  # Session-aware retention is off the promotion path. A failed inventory leaves bundles intact.
  python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --keep 0 --include-retired-artifacts || echo "Generation retention deferred; see error above."

  rm -f "$lock_dir/owner-pid"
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
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --install-schedule-source-base64 {q(managed_macos_retention_script_b64)} --keep 0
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
  probe="$(curl --noproxy '*' --connect-timeout 2 --max-time 5 -sI -o /dev/null -w '%{{http_code}}' "http://$host_ip:$http_port/$archive_name" || true)"
  if [ "$probe" = "000" ] || [ -z "$probe" ]; then
    echo "payload HTTP $host_ip:$http_port unreachable (code=${{probe:-empty}})" >&2
    continue
  fi
  for attempt in 1 2 3; do
    rm -f "$archive_tmp"
    if curl --noproxy '*' --connect-timeout 5 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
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

def normalize_guest_staged_bundle(vm_name, guest_stage_dir):
    """Use the canonical candidate name without changing signed bundle bytes."""
    source_app = os.path.join(guest_stage_dir, host_payload_name)
    candidate_app = os.path.join(guest_stage_dir, 'Aglit AI.app')
    if source_app == candidate_app:
        return
    tart_shell(
        vm_name,
        f'''set -e
source_app={q(source_app)}
candidate_app={q(candidate_app)}
test -d "$source_app"
if [ -e "$candidate_app" ] || [ -L "$candidate_app" ]; then
  echo "Canonical staged candidate already exists; refusing to overwrite it" >&2
  exit 1
fi
mv "$source_app" "$candidate_app"
''',
        timeout=30,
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
    if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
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
  if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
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
  fetched_signature=0
  for host_ip in {host_candidates}; do
    if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_signature_archive_name}" >/dev/null 2>&1; then
      curl --noproxy '*' --connect-timeout 3 --max-time 120 -fsL "http://$host_ip:$http_port/{http_signature_archive_name}" -o "$temp_unpack_root/.code-signature.tar"
      # Apply the resource seal and its embedded CodeDirectory together to the isolated stage.
      COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_root/.code-signature.tar" -C "$target_app_path"
      rm -f "$temp_unpack_root/.code-signature.tar"
      fetched_signature=1
      break
    fi
  done
  if [ "$fetched_signature" != "1" ]; then
    if [ {q('1' if sign_staged_app else '0')} != "1" ]; then
      echo "deployer-sealed runtime delta is missing its signed outer closure" >&2
      exit 1
    fi
  fi
  # Preserve native/runtime subtrees that runtime deltas do not own.
  for preserved_path in runtime desktop-app/scripts/vendor; do
    source_path="$target_unpacked_subtree/$preserved_path"
    destination_path="$temp_unpack_root/dist-electron/$preserved_path"
    # The incoming sealed vendor tree owns its bytes; only fill omitted subtrees.
    if [ -e "$source_path" ] && [ ! -e "$destination_path" ]; then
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
      # Obsolete baseline helpers must not become unsealed resources in the candidate.
      if [ "$fetched_signature" = "1" ]; then
        if ! /usr/bin/python3 - "$target_app_path/Contents/_CodeSignature/CodeResources" "Resources/app.asar.unpacked/dist-electron/desktop-app/bin/$(basename "$source_entry")" <<'AGLIT_SEALED_HELPER_PY'
import plistlib, sys
with open(sys.argv[1], 'rb') as source:
    seal = plistlib.load(source)
sys.exit(0 if sys.argv[2] in seal.get('files2', dict()) else 1)
AGLIT_SEALED_HELPER_PY
        then
          continue
        fi
      fi
      if ! /bin/cp -cR "$source_entry" "$destination_entry"; then
        /usr/bin/ditto "$source_entry" "$destination_entry"
      fi
    done
  fi
  # A deployer-sealed candidate must retain its exact build-info bytes. Validate merged native
  # artifacts without changing the signed manifest; only the guest-signing path may rebind it.
  build_info="$temp_unpack_root/dist-electron/desktop-app/build-info.json"
  native_root="$temp_unpack_root/dist-electron/desktop-app"
  python3 - "$build_info" "$native_root" {q('1' if sign_staged_app else '0')} <<'AGLIT_NATIVE_MANIFEST_PY'
import hashlib
import json
import os
import sys

build_info_path, native_root, sign_staged_app = sys.argv[1:4]
required_paths = [
    "bin/screen-capture-helper",
    "bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper",
]
with open(build_info_path, "r", encoding="utf-8") as handle:
    build_info = json.load(handle)
existing_files = build_info.get("files") or []
native_files = []
for relative_path in required_paths:
    artifact_path = os.path.join(native_root, *relative_path.split("/"))
    with open(artifact_path, "rb") as handle:
        artifact_bytes = handle.read()
    native_files.append({{
        "path": relative_path,
        "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "bytes": len(artifact_bytes),
    }})
if sign_staged_app == "0":
    for actual in native_files:
        matches = [entry for entry in existing_files if entry.get("path") == actual["path"]]
        if len(matches) != 1 or any(matches[0].get(key) != actual[key] for key in ("sha256", "bytes")):
            raise RuntimeError("Sealed native artifact manifest mismatch: " + actual["path"])
else:
    files = [entry for entry in existing_files if entry.get("path") not in required_paths]
    build_info["files"] = sorted(files + native_files, key=lambda entry: entry.get("path", ""))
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
if [ -d "$temp_unpack_root/node_modules/undici" ]; then
  mkdir -p "$target_unpacked_parent/node_modules"
  rm -rf "$target_unpacked_parent/node_modules/undici"
  mv "$temp_unpack_root/node_modules/undici" "$target_unpacked_parent/node_modules/undici"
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
webauthn_proxy_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_chrome_extension*; do
  [ -d "$candidate_dir" ] || continue
  webauthn_proxy_delta_dir="$candidate_dir"
  break
done
if [ -n "$webauthn_proxy_delta_dir" ]; then
  rm -rf "$target_resources_dir/chrome-extension"
  mv "$webauthn_proxy_delta_dir" "$target_resources_dir/chrome-extension"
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
  if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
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
# Controller adoption can briefly close the stable listener after handoff.
# Retry only this authenticated read on refusal; never replay promotion or
# retry a denied response.
import errno
import time
import urllib.error
status_deadline = time.monotonic() + 10
while True:
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            body = response.read().decode()
            if response.status != 200:
                raise RuntimeError(f"status={response.status} body={body[:200]!r}")
            print(body)
            break
    except urllib.error.URLError as error:
        if (isinstance(error, urllib.error.HTTPError)
                or getattr(error.reason, "errno", None) != errno.ECONNREFUSED
                or time.monotonic() >= status_deadline):
            raise
        time.sleep(min(0.5, max(0, status_deadline - time.monotonic())))
'''.encode('utf-8')
    try:
        result = supervisor_python(
            vm_name,
            [str(remote_port)],
            script,
            timeout=40,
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
        current = (supervisor_status(vm_name, remote_port) or {}).get('supervisor')
        if (current and not current.get('activeGenerationId')
                and not delta_unpacked_runtime_only and not delta_js_only and not sign_staged_app):
            print(f'managed controller has no serving generation on {vm_name}; staging signed full-bundle recovery')
            return False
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
        ensure_guest_managed_permissions(vm_name, remote_port)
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
    restart_supervisor(vm_name, remote_port)
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    if json.loads(result.stdout.decode('utf-8').strip()).get('matches') is not True:
        raise RuntimeError('Supervisor workspace assignment is still stale after handoff')

def repair_guest_managed_launch_agent_plist_if_needed(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, updater_policy=None, auto_install_policy=None):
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

app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, updater_policy, auto_install_policy = sys.argv[1:9]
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
# Early preflight retains the existing policy until signed candidate admission.
if updater_policy == '-':
    updater_policy = env.get('AGLIT_DISABLE_AUTO_UPDATER', '0')
if auto_install_policy == '-':
    auto_install_policy = env.get('AGLIT_AUTO_INSTALL_UPDATES', '1')
if updater_policy not in ('0', '1') or auto_install_policy not in ('0', '1'):
    raise RuntimeError('Managed updater policies must be 0 or 1')
program_args = payload.get('ProgramArguments') or []
current_executable = str(program_args[0]) if program_args else ''
current_workdir = str(payload.get('WorkingDirectory') or '')
current_resources = str(env.get('AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT') or '')
expected_worker_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
needs_rewrite = (
    current_executable != expected_executable
    or env.get('AGLIT_DISABLE_AUTO_UPDATER') != updater_policy
    or env.get('AGLIT_AUTO_INSTALL_UPDATES') != auto_install_policy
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
    'AGLIT_DISABLE_AUTO_UPDATER': updater_policy,
    'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
    'AGLIT_AUTO_INSTALL_UPDATES': auto_install_policy,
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
        os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
            updater_policy if updater_policy is not None else '-',
            auto_install_policy if auto_install_policy is not None else '-',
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

def ensure_guest_managed_permissions(vm_name, remote_port):
    result = tart_python(
        vm_name,
        ['--app', target_app, '--grant-system-services', '--require-native-codex'],
        managed_macos_tcc_script_bytes,
        timeout=90,
    )
    lines = result.stdout.decode('utf-8', errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'managed macOS permission setup returned no result for {vm_name}')
    status = json.loads(lines[-1])
    if (status.get('success') is not True or not status.get('expectedSystemGrants')
            or status.get('systemGrants') != status.get('expectedSystemGrants')):
        raise RuntimeError(f'managed macOS system grants are incomplete for {vm_name}')
    if status.get('permissionsChanged') or status.get('repairedSupervisorIdentity'):
        tart_shell(
            vm_name,
            'launchctl kickstart -k "gui/$(id -u)/ai.aglit.desktop.managed"',
            timeout=30,
        )
        if not supervisor_available(vm_name, remote_port, wait_seconds=90):
            raise RuntimeError(f'managed supervisor did not recover after permission repair on {vm_name}')
    print(f'managed macOS system permissions verified for {vm_name}: {status["systemGrants"]} grants')

def promotion_failure_classifier_source():
    return r'''def classify_promotion_failure(body, status):
    if not isinstance(body, dict):
        body = {}
    generation = body.get("generation")
    generation = generation if isinstance(generation, dict) else {}
    detail = " ".join(value for value in (body.get("message"), body.get("error"), generation.get("lastError")) if isinstance(value, str))
    gate = "unknown"
    for needles, label in (
        (("MCP verification failed", "Candidate MCP", "Candidate packaged SDK", "Cannot find module"), "mcp"),
        (("desktop capture", "Desktop capture", "capture readiness", "capture became ready", "no verified capture owner", "publisher_scope_required"), "capture"),
        (("extension", "browser bundle identity"), "extension"),
        (("routed verification", "candidate verification", "generation routing", "serving build identity was not verified"), "routing"),
        (("runtime_generation_capacity", "invalid_generation_lifecycle_request", "generation_not_prepared", "generation_already_exists", "generation_promotion_in_progress", "stale_generation_promotion", "prepare_requires_active_generation"), "lifecycle"),
        (("native_artifact_provenance_invalid", "code object is not signed", "invalid resource directory", "a sealed resource is missing or invalid"), "signature"),
        (("immutable generation path", "Generation executable does not exist", "Generation app bundle does not exist", "Generation application archive is missing", "ENOENT:", "ENOSPC:", "EACCES:", "EPERM:", "EEXIST:"), "staging"),
    ):
        if any(needle in detail for needle in needles):
            gate = label
            break
    phase = "unknown"
    if "post-promotion" in detail or body.get("error") == "generation_serving_unverified":
        phase = "post-promotion"
    elif body.get("error") == "runtime_generation_capacity" or "(candidate," in detail or "before promotion" in detail:
        phase = "candidate"
    code = status if type(status) is int and 100 <= status <= 599 else "unknown"
    reason = ""
    for needle, label in (
        ("no verified capture owner", "publisher-not-ready"),
        ("publisher_scope_required", "publisher-scope-required"),
        ("serving build identity was not verified", "serving-build-unverified"),
        ("content changed without a version bump", "extension-version-reused"),
        ("Managed unpacked source does not match", "extension-source-mismatch"),
        ("Live extension identity does not match", "extension-identity-mismatch"),
        ("Live extension version does not match", "extension-version-not-live"),
        ("Extension native messaging is not connected", "extension-disconnected"),
        ("did not pass automatic installation", "extension-install-not-verified"),
        ("Refusing to replace existing immutable generation path", "immutable-generation-exists"),
        ("Generation executable does not exist", "generation-executable-missing"),
        ("Generation app bundle does not exist", "generation-bundle-missing"),
        ("Generation application archive is missing", "generation-archive-missing"),
        ("Cannot find module", "packaged-module-missing"),
        ("runtime_generation_capacity", "runtime-generation-capacity"),
        ("generation_not_prepared", "generation-not-prepared"),
        ("generation_already_exists", "generation-already-exists"),
        ("generation_promotion_in_progress", "promotion-in-progress"),
        ("stale_generation_promotion", "stale-generation"),
        ("prepare_requires_active_generation", "active-generation-required"),
        ("native_artifact_provenance_invalid", "native-provenance-invalid"),
        ("code object is not signed", "signature-missing"),
        ("invalid resource directory", "signature-resource-invalid"),
        ("a sealed resource is missing or invalid", "signature-resource-invalid"),
        ("ENOENT:", "filesystem-path-missing"),
        ("ENOSPC:", "filesystem-disk-full"),
        ("EACCES:", "filesystem-permission-denied"),
        ("EPERM:", "filesystem-permission-denied"),
        ("EEXIST:", "filesystem-path-exists"),
        ("generation_serving_unverified", "serving-unverified"),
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
        ('Packaged Codex native launch failed', 'candidate native Codex launch failed'),
        ('ETIMEDOUT', 'native subprocess timed out'),
        ('Killed: 9', 'candidate native process killed by OS'),
        ('Library not loaded:', 'candidate native library unavailable'),
        ('Permission denied', 'transport authentication denied'),
        ('Connection refused', 'transport connection refused'),
        ('Connection reset', 'transport connection reset'),
        ('Broken pipe', 'transport broken pipe'),
        ('guest SSH command failed', 'guest SSH command failed'),
        ('invalid_generation_lifecycle_request', 'invalid generation lifecycle request'),
        ('timed out', 'operation timed out'),
    ):
        if needle in detail:
            labels.append(label)
    for code in (400, 401, 403, 404, 409, 500, 502, 503, 504):
        if f'status={code}' in detail or f'HTTP Error {code}:' in detail:
            labels.append(f'HTTP {code}')
    for gate in ('mcp', 'capture', 'extension', 'routing', 'lifecycle', 'signature', 'staging', 'unknown'):
        if f'promotion_gate={gate}' in detail:
            labels.append(f'gate={gate}')
    for phase in ('post-promotion', 'candidate', 'unknown'):
        if f'promotion_phase={phase}' in detail:
            labels.append(f'phase={phase}')
    for reason in ('runtime-generation-capacity', 'extension-version-reused', 'extension-source-mismatch', 'extension-identity-mismatch', 'extension-version-not-live', 'extension-disconnected', 'extension-install-not-verified', 'immutable-generation-exists', 'generation-executable-missing', 'generation-bundle-missing', 'generation-archive-missing', 'packaged-module-missing', 'generation-not-prepared', 'generation-already-exists', 'promotion-in-progress', 'stale-generation', 'active-generation-required', 'native-provenance-invalid', 'signature-missing', 'signature-resource-invalid', 'filesystem-path-missing', 'filesystem-disk-full', 'filesystem-permission-denied', 'filesystem-path-exists', 'publisher-not-ready', 'publisher-scope-required', 'serving-build-unverified', 'serving-unverified'):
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
    # Promotion warms an immutable candidate before routing changes. Controller
    # policy is admitted separately and never justifies stopping the serving owner.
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
                "deployCleanup": generation.get("deployCleanup"),
                "deployServing": generation.get("deployServing"),
            }
            for gen_id, generation in generations.items()
        }
        return {
            "activeGenerationId": supervisor.get("activeGenerationId"),
            "generations": compact_generations,
            "capabilities": supervisor.get("capabilities") or {},
            "process": supervisor.get("process") or {},
        }
    except Exception as status_error:
        return {"statusSnapshotError": f"{type(status_error).__name__}: {status_error}"}

# Read expected identity before POST: promotion may consume the staged path.
requested_build = {}
for build_path in (
    os.path.join(payload["appPath"], "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
    os.path.join(payload["appPath"], "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
):
    try:
        with open(build_path, "r", encoding="utf-8") as handle:
            requested_build = json.load(handle)
        if requested_build.get("fingerprint") and requested_build.get("gitCommit"):
            break
    except (FileNotFoundError, json.JSONDecodeError):
        continue
if not requested_build.get("fingerprint") or not requested_build.get("gitCommit"):
    raise RuntimeError("Requested immutable bundle has no committed build identity")
initial_status = read_status_snapshot()
if initial_status.get("statusSnapshotError"):
    raise RuntimeError("Authenticated deployment status unavailable before promotion")
payload["expectedActiveGenerationId"] = initial_status.get("activeGenerationId")
requested_policy = {"checksEnabled": sys.argv[4] == "0", "automaticInstall": sys.argv[5] == "1"}
if sys.argv[4] not in ("0", "1") or sys.argv[5] not in ("0", "1"):
    raise RuntimeError("Requested updater policies must be 0 or 1")
if (initial_status.get("capabilities") or {}).get("warmUpdaterPolicyVersion") == 1:
    payload["updaterPolicy"] = requested_policy
else:
    # Older owners cannot admit a changed policy. Read only their two startup
    # flags; do not send unknown inputs or reload a live native listener.
    import re, subprocess
    owner_pid = (initial_status.get("process") or {}).get("pid")
    if not isinstance(owner_pid, int) or isinstance(owner_pid, bool) or owner_pid <= 0:
        raise RuntimeError("Original controller policy owner unavailable")
    owner_environment = subprocess.check_output(["ps", "eww", "-p", str(owner_pid)], text=True, timeout=10)
    flags = {key: next(iter(re.findall(r"(?:^|\s)" + key + r"=([^\s]*)", owner_environment)), None)
             for key in ("AGLIT_DISABLE_AUTO_UPDATER", "AGLIT_AUTO_INSTALL_UPDATES")}
    current_policy = {"checksEnabled": flags["AGLIT_DISABLE_AUTO_UPDATER"] != "1",
                      "automaticInstall": flags["AGLIT_AUTO_INSTALL_UPDATES"] == "1"}
    if current_policy != requested_policy:
        raise RuntimeError("Updater policy change deferred: warm policy adoption unavailable")
serving_version = (initial_status.get("capabilities") or {}).get("servingDeploymentCompletionVersion")
if isinstance(serving_version, int) and not isinstance(serving_version, bool) and serving_version >= 1:
    payload["completion"] = "serving"
request_started_at_ms = int(time.time() * 1000)

def verified_requested_generation(response_body=None):
    snapshot = read_status_snapshot()
    requested_id = payload["generationId"]
    active = (snapshot.get("generations") or {}).get(requested_id) or {}
    if (snapshot.get("activeGenerationId") != requested_id or active.get("status") != "ready"
            or active.get("desktopCaptureReady") is not True or not active.get("appPath")):
        return None
    proof = active.get("deployServing") or {}
    serving = payload.get("completion") == "serving"
    if serving:
        verified_at = proof.get("verifiedAt")
        if (proof.get("generationId") != requested_id or proof.get("appPath") != active.get("appPath")
                or proof.get("fingerprint") != requested_build["fingerprint"]
                or proof.get("gitCommit") != requested_build["gitCommit"]
                or isinstance(verified_at, bool) or not isinstance(verified_at, (int, float))
                or not request_started_at_ms <= verified_at <= int(time.time() * 1000) + 5000):
            return None
        if response_body is not None and (response_body.get("completion") != "serving"
                or response_body.get("deployServing") != proof):
            return None
    elif (active.get("deployCleanup") or {}).get("status") != "complete":
        return None
    main_port, generation_remote_port = active.get("mainPort"), active.get("remotePort")
    if any(isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535
            for port in (main_port, generation_remote_port)):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{main_port}/health", timeout=10) as response:
            main = json.loads(response.read().decode())
        remote_request = urllib.request.Request(
            f"http://127.0.0.1:{generation_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=10000",
            headers={"x-aglit-sdk-authorization": promotion_sdk_token},
        )
        with urllib.request.urlopen(remote_request, timeout=15) as response:
            remote = json.loads(response.read().decode())
    except Exception:
        return None
    if (main.get("status") != "ok" or remote.get("status") != "ready" or remote.get("success") is not True
            or main.get("generationId") != requested_id or remote.get("generationId") != requested_id
            or (main.get("buildInfo") or {}).get("fingerprint") != requested_build["fingerprint"]
            or (main.get("buildInfo") or {}).get("gitCommit") != requested_build["gitCommit"]):
        return None
    # Endpoint reads yield; a fresh authenticated snapshot must retain the same owner and proof.
    final = read_status_snapshot()
    final_active = (final.get("generations") or {}).get(requested_id) or {}
    if (final.get("activeGenerationId") != requested_id
            or any(final_active.get(key) != active.get(key) for key in
                ("appPath", "pid", "status", "mainPort", "remotePort", "desktopCaptureReady"))
            or (serving and final_active.get("deployServing") != proof)
            or (not serving and (final_active.get("deployCleanup") or {}).get("status") != "complete")):
        return None
    return {"success": True, "requestedGenerationId": requested_id,
            "activeGenerationId": requested_id, "generation": final_active,
            "completion": "serving" if serving else "cleanup",
            "deployServing": final_active.get("deployServing"),
            "deployCleanup": final_active.get("deployCleanup")}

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
            verified = verified_requested_generation(parsed)
            if not verified:
                raise RuntimeError("promotion_gate=routing promotion_phase=post-promotion status=200")
            print(json.dumps(verified))
            success = True
            break
    except Exception as error:
        last_err = error
        response_body = {}
        if isinstance(error, urllib.error.HTTPError):
            try:
                response_body = json.loads(error.read().decode())
            except Exception:
                pass
        if isinstance(error, urllib.error.HTTPError) and isinstance(response_body, dict):
            # Preserve bounded diagnostics privately; arbitrary backend error text is never echoed.
            # Promotion rollback can reap the failed candidate before an operator reads status.
            try:
                import pathlib
                import re
                diagnostic_root = pathlib.Path.home() / ".aglit-ai/deploy/diagnostics"
                diagnostic_root.mkdir(mode=0o700, parents=True, exist_ok=True)
                diagnostic_id = str(payload.get("generationId") or "")
                if diagnostic_root.is_symlink() or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", diagnostic_id):
                    raise ValueError("Invalid private diagnostic destination")
                secrets = [promotion_sdk_token]
                secrets.extend(value for key, value in os.environ.items()
                    if re.search(r"TOKEN|SECRET|PASSWORD|PRIVATE_KEY", key, re.I) and len(value) >= 4)
                def private_detail(value):
                    text = value if isinstance(value, str) else ""
                    for secret in secrets:
                        if secret:
                            text = text.replace(secret, "[redacted]")
                    return text[:2000]
                failed = response_body.get("generation")
                failed = failed if isinstance(failed, dict) else {}
                diagnostic = {"generationId": diagnostic_id, "status": error.code,
                    "error": private_detail(response_body.get("error")),
                    "message": private_detail(response_body.get("message")),
                    "lastError": private_detail(failed.get("lastError"))}
                fd = os.open(diagnostic_root / (diagnostic_id + ".json"),
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as handle:
                    json.dump(diagnostic, handle)
            except Exception:
                pass
        ambiguous_transport = isinstance(error, (TimeoutError, urllib.error.URLError)) and not isinstance(error, urllib.error.HTTPError)
        completed_drain_error = (isinstance(error, urllib.error.HTTPError) and error.code == 409
                and response_body.get("error") == "generation_cleanup_incomplete"
                and payload.get("completion") != "serving")
        if ambiguous_transport or completed_drain_error:
            verified = verified_requested_generation()
            if verified:
                verified["promotionResponseRecovered"] = True
                print(json.dumps(verified))
                success = True
                break
        if isinstance(error, urllib.error.HTTPError):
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
        [str(remote_port), payload, str(promote_timeout), os.environ['AGLIT_DISABLE_AUTO_UPDATER'], os.environ['AGLIT_AUTO_INSTALL_UPDATES']],
        script,
        timeout=promote_timeout + 90,
        # Promotion consumes the staged path. Recover by reading exact generation state,
        # never by resubmitting the mutation through a second transport.
        preflight_transport=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def recovered_canonical_generation_is_ready(vm_name, remote_port, target_app, staged_app, expected_active_id, wait_seconds=180):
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
                active_id == expected_active_id
                and bool(expected_active_id)
                and (active.get('deployCleanup') or {}).get('status') == 'complete'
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
    # Service adoption keeps the original HTTP/WS/publisher/native-child owner.
    # A changed loaded Electron wrapper/storage worker must defer, never reload
    # launchd before a warm replacement has proved serving continuity.
    status = supervisor_status(vm_name, remote_port)
    supervisor = (status or {}).get('supervisor') or {}
    if (supervisor.get('capabilities') or {}).get('controllerServiceAdoptionVersion') != 1:
        raise RuntimeError('managed controller update deferred: preserving service adoption unavailable')
    before_pid = (supervisor.get('process') or {}).get('pid')
    before_active = supervisor.get('activeGenerationId')
    script = r'''
import json, os, sys, urllib.request
port = int(sys.argv[1])
config_path = (os.environ.get('AGLIT_API_SDK_IPC_CONFIG_PATH') or os.environ.get('AGLIT_SDK_IPC_CONFIG_PATH') or os.path.join(os.environ.get('AGLIT_SDK_IPC_DIR') or os.path.expanduser('~/Library/Application Support/Aglit AI/ipc'), 'sdk-ipc.json'))
with open(config_path, 'r', encoding='utf-8') as handle:
    token = str((json.load(handle) or {}).get('token') or '').strip()
if not token:
    raise RuntimeError('SDK credential unavailable; refusing controller adoption')
request = urllib.request.Request(f'http://127.0.0.1:{port}/__aglit/deploy/restart-supervisor', data=b'{}', headers={'content-type': 'application/json', 'x-aglit-sdk-authorization': token}, method='POST')
with urllib.request.urlopen(request, timeout=180) as response:
    result = json.load(response)
if result.get('success') is not True:
    raise RuntimeError('Preserving controller adoption was not acknowledged')
print(json.dumps({'success': True}))
'''.encode('utf-8')
    supervisor_python(vm_name, [str(remote_port)], script, timeout=195)
    observed = (supervisor_status(vm_name, remote_port) or {}).get('supervisor') or {}
    if ((observed.get('process') or {}).get('pid') != before_pid
            or observed.get('activeGenerationId') != before_active):
        raise RuntimeError('Controller adoption changed original listener/runtime ownership; retain for inspection')
    return observed

def prepare_guest_controller_app(vm_name, app_path):
    # The stable Electron owner must never execute from a disposable serving generation.
    result = supervisor_python(vm_name, [
        '--deploy-root', deploy_root, '--prepare-controller-app', app_path,
    ], base64.b64decode(managed_macos_retention_script_b64), timeout=900)
    controller_app = json.loads(result.stdout.decode('utf-8'))['controllerAppPath']
    relative = os.path.relpath(controller_app, os.path.join(deploy_root, 'controllers')).split(os.sep)
    if (len(relative) != 2 or not re.fullmatch(r'[0-9a-f]{64}', relative[0])
            or relative[1] != 'Aglit AI.app' or not os.path.isabs(controller_app)):
        raise RuntimeError('Verified controller helper returned an invalid runtime path')
    return controller_app

def set_managed_supervisor_app_path(vm_name, app_path, updater_policy=None, auto_install_policy=None):
    updater_policy = os.environ['AGLIT_DISABLE_AUTO_UPDATER'] if updater_policy is None else updater_policy
    auto_install_policy = os.environ['AGLIT_AUTO_INSTALL_UPDATES'] if auto_install_policy is None else auto_install_policy
    if updater_policy not in ('0', '1') or auto_install_policy not in ('0', '1'):
        raise RuntimeError('Managed updater policies must be 0 or 1')
    app_path = prepare_guest_controller_app(vm_name, app_path)
    script = r'''
import os
import plistlib
import sys

app_path = os.path.normpath(sys.argv[1])
if sys.argv[2] not in ('0', '1') or sys.argv[3] not in ('0', '1'):
    raise RuntimeError('Managed updater policies must be 0 or 1')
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
environment['AGLIT_DISABLE_AUTO_UPDATER'] = sys.argv[2]
environment['AGLIT_AUTO_INSTALL_UPDATES'] = sys.argv[3]
# Bootstrap precedes controller logging. Use one owned controller trace destination,
# preserving an operator's explicit diagnostic destination across controller updates.
environment.setdefault('AGLIT_BOOTSTRAP_LOG_PATH', os.path.join(
    os.path.expanduser('~/Library/Logs/Aglit AI'),
    'managed-controller-bootstrap.log',
))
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
    supervisor_python(vm_name, [app_path, updater_policy, auto_install_policy], script, timeout=15)

def preserve_guest_private_workspaces(vm_name, guest, expected_active_id):
    data = json.loads(base64.b64decode(guest['runtimeDataBase64'], validate=True))
    own = [entry for entry in data.get('registry', [])
           if entry.get('deviceId') == guest['deviceId']]
    if data.get('version') != 1 or data.get('deviceId') != guest['deviceId'] or len(own) != 1:
        raise RuntimeError('Source-bound workspace authority is unavailable')
    authority = {
        'deviceId': guest['deviceId'],
        'deviceIdentity': own[0]['deviceIdentity'],
        'workspaces': [{key: entry.get(key) for key in
                        ('workspaceId', 'slug', 'primaryAssistantAgentId')}
                       for entry in own[0].get('workspaces', [])],
    }
    source = base64.b64decode(guest['privateWorkspacePreservationScriptBase64'], validate=True)
    if not source or len(source) > 65536:
        raise RuntimeError('Committed workspace preservation helper is unavailable')
    asar_reader = base64.b64decode(guest['privateWorkspaceAsarReaderScriptBase64'], validate=True)
    if not asar_reader or len(asar_reader) > 65536:
        raise RuntimeError('Committed closed ASAR reader is unavailable')
    preamble = ('AUTHORITY = ' + repr(authority) + '\nEXPECTED_ACTIVE_GENERATION_ID = '
                + repr(expected_active_id) + '\nASAR_INVENTORY_SOURCE = '
                + repr(asar_reader) + '\n').encode('utf-8')
    result = supervisor_python(vm_name, [], preamble + source, timeout=120)
    receipt = json.loads(result.stdout.decode('utf-8'))
    if receipt.get('success') is not True:
        raise RuntimeError('Private workspace preservation deferred; original references retained')
    print(json.dumps({'deployWorkspacePreservation': receipt}), flush=True)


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
owner_pid = current_process.get('pid')
if not isinstance(owner_pid, int) or owner_pid <= 0:
    raise RuntimeError('Supervisor has no verifiable process for updater policy')
policy = current_process.get('updaterPolicy')
if (current_supervisor.get('capabilities') or {}).get('warmUpdaterPolicyVersion') == 1:
    if (not isinstance(policy, dict) or set(policy) != {'checksEnabled', 'automaticInstall'}
            or type(policy['checksEnabled']) is not bool or type(policy['automaticInstall']) is not bool):
        raise RuntimeError('Running controller did not provide a closed updater policy')
    current_updater_policy = '0' if policy['checksEnabled'] else '1'
    current_auto_install_policy = '1' if policy['automaticInstall'] else '0'
else:
    owner_environment = subprocess.check_output(['ps', 'eww', '-p', str(owner_pid)], text=True, timeout=10)
    import re
    policy_match = re.search(r'(?:^|\s)AGLIT_DISABLE_AUTO_UPDATER=([^\s]*)', owner_environment)
    current_updater_policy = '1' if policy_match and policy_match.group(1) == '1' else '0'
    install_policy_match = re.search(r'(?:^|\s)AGLIT_AUTO_INSTALL_UPDATES=([^\s]*)', owner_environment)
    current_auto_install_policy = install_policy_match.group(1) if install_policy_match else '0'
    if current_auto_install_policy not in ('0', '1'):
        raise RuntimeError('Observed auto-install policy must be 0 or 1')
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
        'currentUpdaterPolicy': current_updater_policy,
        'currentAutoInstallPolicy': current_auto_install_policy,
        'currentProcessId': owner_pid,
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
    'currentUpdaterPolicy': current_updater_policy,
    'currentAutoInstallPolicy': current_auto_install_policy,
    'currentProcessId': owner_pid,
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
            '1',
        ],
        script,
        timeout=50,
    )
    return json.loads(result.stdout.decode('utf-8'))

def reload_managed_supervisor_launch_agent(vm_name, remote_port=49118, expected_idle_owner=None):
    before = (supervisor_status(vm_name, remote_port) or {}).get('supervisor') or {}
    before_pid = (before.get('process') or {}).get('pid')
    if expected_idle_owner is not None and (before_pid != expected_idle_owner or 'activeGenerationId' not in before or before['activeGenerationId'] is not None or not isinstance(before.get('sessionPins'),dict) or before['sessionPins'] or 'persistentPublisher' not in before or before['persistentPublisher'] is not None):
        raise RuntimeError('Idle bootstrap controller changed before reload; runtime preserved')
    script = r'''
import json
import os
import plistlib
import subprocess
import sys
import time

label = 'ai.aglit.desktop.managed'
domain = f'gui/{os.getuid()}'
plist = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
if not os.path.isfile(plist):
    raise RuntimeError('managed LaunchAgent plist is missing')
with open(plist, 'rb') as handle:
    payload = plistlib.load(handle)
expected_program = (payload.get('ProgramArguments') or [''])[0]
app_path = expected_program.split('/Contents/MacOS/', 1)[0]
build_path = os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked',
                          'dist-electron', 'desktop-app', 'build-info.json')
with open(build_path, 'r', encoding='utf-8') as handle:
    expected_fingerprint = json.load(handle).get('supervisorFingerprint')
if not expected_program or not expected_fingerprint:
    raise RuntimeError('managed LaunchAgent target has no supervisor identity')

loaded_program = lambda: next(
    (line.strip()[len('program = '):] for line in subprocess.run(
        ['launchctl', 'print', f'{domain}/{label}'],
        capture_output=True, text=True, timeout=15,
    ).stdout.splitlines() if line.strip().startswith('program = ')),
    None,
)

# The API may be unavailable during rollback. Capture the actual loaded owner
# before any replacement rather than dereferencing an absent status response.
loaded = subprocess.run(['launchctl', 'print', f'{domain}/{label}'],
                        capture_output=True, text=True, timeout=15)
loaded_pid = next((int(line.strip()[len('pid = '):]) for line in loaded.stdout.splitlines()
                   if line.strip().startswith('pid = ')), None)
api_before_pid = int(sys.argv[1]) or None
if not loaded_pid:
    raise RuntimeError('managed LaunchAgent has no verifiable loaded PID before replacement')
if api_before_pid and loaded_pid != api_before_pid:
    raise RuntimeError('managed API PID differs from the loaded LaunchAgent owner')

subprocess.run(['launchctl', 'bootout', f'{domain}/{label}'], check=False,
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
for _ in range(10):
    if loaded_program() is None:
        break
    time.sleep(1)
if loaded_program() is not None:
    raise RuntimeError('old managed controller remained loaded after bootout')

last_error = ''
for attempt in range(1):
    # Bootstrap in the guest user's GUI domain. A root-first bootstrap can
    # report success while the old per-user executable remains loaded.
    result = subprocess.run(['launchctl', 'bootstrap', domain, plist],
                            capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        result = subprocess.run(['sudo', '-n', 'launchctl', 'bootstrap', domain, plist],
                                capture_output=True, text=True, timeout=20)
    if result.returncode == 0:
        break
    last_error = (result.stderr or '').strip()
    time.sleep(1)
else:
    raise RuntimeError(f'managed LaunchAgent bootstrap failed: {last_error}')
if loaded_program() != expected_program:
    raise RuntimeError('launchd loaded an executable different from the managed plist')
print(json.dumps({'expectedFingerprint': expected_fingerprint, 'beforePid': loaded_pid}))
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(before_pid or 0)], script, timeout=90)
    replacement = json.loads(result.stdout.decode('utf-8'))
    expected_fingerprint = replacement['expectedFingerprint']
    before_pid = replacement['beforePid']
    # Match the existing cold-controller handoff budget; retain the identity gates.
    deadline = time.time() + 180
    while time.time() < deadline:
        try:
            after = supervisor_status(vm_name, remote_port).get('supervisor') or {}
            process = after.get('process') or {}
            after_pid = process.get('pid')
            reported_fingerprint = (process.get('buildInfo') or {}).get('supervisorFingerprint')
            if after_pid and after_pid != before_pid and reported_fingerprint == expected_fingerprint:
                return after
        except Exception:
            pass
        time.sleep(2)
    raise RuntimeError('managed controller did not load the expected signed executable')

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
            allowed_fingerprints = (
                expected_fingerprint
                if isinstance(expected_fingerprint, (list, tuple, set))
                else [expected_fingerprint]
            )
            active_generation_id = supervisor.get('activeGenerationId')
            active = (supervisor.get('generations') or {}).get(active_generation_id) or {}
            health = active.get('lastHealth') or {}
            if (
                (active_generation_id == expected_active_id or (allow_generation_recovery and bool(active_generation_id)))
                and reported_fingerprint in allowed_fingerprints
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
        and int(capabilities.get('nativeControlPreparationVersion') or 0) >= 1
        and int(capabilities.get('retiredGenerationProfileRetentionVersion') or 0) >= 1
        and int(capabilities.get('verifiedGenerationRetirementVersion') or 0) >= 1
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

def assert_guest_idle_bootstrap(vm_name, remote_port, device_id, original):
    # Explicit single-guest maintenance only. Inspect ownership using native
    # non-forced reaping; retain the existing signed install/controller reload.
    script = r'''
import json, os, pathlib, re, sqlite3, stat, subprocess, sys, time, urllib.request
original, port, device_id = json.loads(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
base = pathlib.Path.home() / 'Library/Application Support/Aglit AI'
owner = original.get('process') or {}
owner_pid, owner_app = owner.get('pid'), owner.get('appPath')
if not isinstance(owner_pid, int) or isinstance(owner_pid, bool) or not isinstance(owner_app, str) or not re.fullmatch(r'/Applications/\.aglit-deploys/controllers/[a-f0-9]{64}/Aglit AI\.app', owner_app):
    raise RuntimeError('Immutable registered controller ownership required for bootstrap recovery')
if 'persistentPublisher' not in original or original['persistentPublisher'] is not None:
    raise RuntimeError('Persistent publisher ownership requires a warm handoff')
def read_owned(file, maximum=65536, private=False):
    file = pathlib.Path(file); before = file.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_uid != os.getuid() or before.st_mode & (0o077 if private else 0o022) or not 0 < before.st_size <= maximum or str(file.resolve()) != str(file):
        raise RuntimeError('Original bounded operator file custody required')
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        raw = os.read(fd, maximum+1); after = file.lstat(); held = os.fstat(fd)
        keys = ('st_dev','st_ino','st_size','st_mtime_ns','st_ctime_ns')
        if len(raw) != before.st_size or any(getattr(before,k) != getattr(after,k) or getattr(before,k) != getattr(held,k) for k in keys):
            raise RuntimeError('Original operator evidence changed')
        return raw
    finally: os.close(fd)
sdk = json.loads(read_owned(base / 'ipc/sdk-ipc.json', private=True))
def request(route, main_port=None, post=False):
    url = 'http://127.0.0.1:' + str(main_port or port) + route
    req = urllib.request.Request(url, headers={'x-aglit-sdk-authorization':sdk['token'],'content-type':'application/json'}, data=b'{}' if post else None)
    with urllib.request.urlopen(req, timeout=8) as response:
        raw=response.read(2097153)
        if len(raw)>2097152: raise RuntimeError('Native ownership response exceeds bound')
        return json.loads(raw)
def processes():
    raw=subprocess.check_output(['/bin/ps','-axo','pid=,ppid=,lstart=,comm='], timeout=5, env={**os.environ,'LC_ALL':'C'}).decode()
    rows={}
    for line in raw.splitlines():
        match=re.fullmatch(r'\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+)',line)
        if not match: raise RuntimeError('Native process identity unavailable')
        rows[int(match[1])] = (int(match[2]),match[3],match[4])
    if not rows or len(rows)>8192: raise RuntimeError('Native process inspection exceeds bound')
    return rows
def check_work(owner_ids):
    # This one-time bridge must not bypass generic pipeline parent custody,
    # including detached commands that are absent from the native child tree.
    if os.path.lexists(pathlib.Path.home()/'.aglit-ai/pipelines/device'):
        raise RuntimeError('Existing pipeline custody requires its ordinary guarded handoff')
    registry=base/'runtime/active-provider-invocations'
    records=list(registry.glob('*.json')) if registry.exists() else []
    if len(records)>512: raise RuntimeError('Provider ownership exceeds bound')
    for file in records:
        record=json.loads(read_owned(file))
        if record.get('status') in ('released','stopped','ended'): continue
        pid=record.get('pid')
        if not isinstance(pid,int) or isinstance(pid,bool) or pid<=0: raise RuntimeError('Provider ownership is unknown')
        try: os.kill(pid,0)
        except ProcessLookupError: continue
        raise RuntimeError('A provider retains native custody')
    database=base/'storage-v2.sqlite'; before=database.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_mode&0o022 or before.st_nlink!=1 or database.resolve()!=database:
        raise RuntimeError('Original task database custody required')
    connection=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True,timeout=1)
    try:
        connection.execute('PRAGMA query_only=ON'); started=time.monotonic()
        connection.set_progress_handler(lambda:int(time.monotonic()-started>3),10000)
        for owner_id in owner_ids:
            row=connection.execute("SELECT 1 FROM task_runtime_runs WHERE owner_id=? AND state IN ('starting','running') AND (lease_expires_at IS NULL OR lease_expires_at>?) LIMIT 1",(owner_id,int(time.time()*1000))).fetchone()
            if row: raise RuntimeError('A task retains native execution ownership')
        after=database.lstat()
        if (before.st_dev,before.st_ino)!=(after.st_dev,after.st_ino): raise RuntimeError('Task database ownership changed')
    finally: connection.close()
def proof(inventory, state):
    observed=inventory.get('generations')
    if not isinstance(observed,list) or len(observed)>100 or any(not isinstance(row,dict) or not isinstance(row.get('live'),bool) for row in observed) or inventory.get('liveRuntimeCount')!=sum(row['live'] for row in observed):
        raise RuntimeError('Complete bounded native inventory required')
    if not isinstance(state.get('generations'),dict) or len(state['generations'])>100:
        raise RuntimeError('Complete native ownership state required')
    if inventory.get('untrackedRuntimeCount')!=0: raise RuntimeError('Untracked native runtime retains custody')
    rows=processes(); roots={owner_pid:owner_app}; generations=[]
    for observed in inventory.get('generations',[]):
        if not observed.get('live'): continue
        generation=(state.get('generations') or {}).get(observed['id'])
        if not generation or generation.get('pid')!=observed.get('pid') or generation.get('promotedAt') or not re.fullmatch(r'gen-[a-z0-9]+-recovery',generation['id']) or generation.get('status') not in ('starting','ready'):
            raise RuntimeError('Only an unpromoted recovery bootstrap may use this maintenance path')
        app=generation.get('appPath','')
        if not re.fullmatch(r'/Applications/\.aglit-deploys/generations/[A-Za-z0-9_-]+/Aglit AI\.app',app) or str(pathlib.Path(app).resolve())!=app:
            raise RuntimeError('Immutable original bootstrap bundle required')
        roots[generation['pid']]=app; generations.append(generation)
    if len(generations)>2: raise RuntimeError('Bootstrap ownership exceeds native capacity')
    tree=set(roots)
    for _ in range(64):
        added={pid for pid,row in rows.items() if row[0] in tree}-tree
        if not added: break
        tree.update(added)
    if len(tree)>256: raise RuntimeError('Native controller child scope exceeds bound')
    for pid in tree:
        if pid not in rows: raise RuntimeError('Native process changed')
        executable=rows[pid][2]
        if pid in roots:
            if executable != roots[pid]+'/Contents/MacOS/Aglit AI': raise RuntimeError('Original native root changed')
            continue
        leaf=pathlib.Path(executable).name.lower()
        if executable=='/usr/bin/caffeinate': continue
        if not re.fullmatch(r'aglit ai helper(?: \([^)]*\))?|chrome_crashpad_handler|screen-capture-helper',leaf) or not any(executable.startswith(app+'/') for app in roots.values()):
            raise RuntimeError('Unknown native child retains custody (pid '+str(pid)+')')
    owner_ids=[g['id']+':'+str(g['pid']) for g in generations]
    check_work(owner_ids)
    for generation in generations:
        main=generation.get('mainPort')
        if not isinstance(main,int) or not 1024<=main<=65535: raise RuntimeError('Bootstrap work endpoint is unknown')
        drain=request('/system/deploy/drain-status',main_port=main)
        if drain.get('success') is not True or drain.get('generationId')!=generation['id'] or drain.get('activeProviderInvocations')!=0 or drain.get('unknownProviderLinkages')!=0 or drain.get('activeWebRtcSessions')!=0 or any(drain.get(key)!=[] for key in ('activeTaskRuns','providerTaskLinkages','activeProviderSessionIds','activeWebRtcSessionIds')):
            raise RuntimeError('Bootstrap retains work, connections or unknown linkages')
    after=processes()
    if any(after.get(pid)!=rows[pid] for pid in tree) or any(pid not in tree and row[0] in tree for pid,row in after.items()):
        raise RuntimeError('Native process scope changed during idle proof')
    check_work(owner_ids)
    return [g['id'] for g in generations]
deadline=time.monotonic()+600; last_report=0
while time.monotonic()<deadline:
    inventory=request('/__aglit/deploy/inventory')
    if inventory.get('deviceId')!=device_id or inventory.get('supervisorPid')!=owner_pid:
        raise RuntimeError('Original native device/controller changed; runtime preserved')
    if 'activeGenerationId' not in inventory or inventory['activeGenerationId'] is not None or inventory.get('untrackedRuntimeCount')!=0:
        raise RuntimeError('Serving or unknown native ownership requires the ordinary warm handoff')
    observed=request('/__aglit/deploy/reap',post=True)
    state=observed.get('supervisor') or {}
    if observed.get('success') is not True or 'activeGenerationId' not in inventory or 'activeGenerationId' not in state or not isinstance(state.get('sessionPins'),dict):
        raise RuntimeError('Authenticated native ownership snapshot is incomplete')
    if inventory['activeGenerationId'] is not None or state['activeGenerationId'] is not None or state['sessionPins']:
        raise RuntimeError('Serving or pinned work appeared; use the ordinary warm handoff')
    try:
        generations=proof(inventory,state)
        final=request('/__aglit/deploy/inventory')
        before=[(g['id'],g.get('pid')) for g in inventory.get('generations',[]) if g.get('live')]
        after=[(g['id'],g.get('pid')) for g in final.get('generations',[]) if g.get('live')]
        if 'activeGenerationId' not in final or final['activeGenerationId'] is not None or final.get('supervisorPid')!=owner_pid or final.get('untrackedRuntimeCount')!=0 or final.get('liveRuntimeCount')!=len(after) or before!=after:
            raise RuntimeError('Native owner changed before maintenance')
        if time.monotonic()>=deadline: raise RuntimeError('Bootstrap proof deadline elapsed')
        print(json.dumps({'idleBootstrapVerified':True,'controllerPid':owner_pid,'unpromotedGenerations':generations}),flush=True)
        break
    except (RuntimeError, OSError, ValueError, sqlite3.Error) as error:
        if time.monotonic()-last_report>=30:
            reason=str(error) if type(error) is RuntimeError else type(error).__name__
            print('Waiting for authenticated bootstrap idle-work proof: '+reason,flush=True);last_report=time.monotonic()
        time.sleep(3)
else: raise RuntimeError('Bootstrap idle-work proof unavailable; existing runtime preserved')
'''
    result = tart_python(vm_name, [json.dumps(original), str(remote_port), device_id], script.encode('utf-8'), timeout=660)
    return json.loads(result.stdout.decode('utf-8').strip().splitlines()[-1])


def assert_guest_cold_recovery_idle(vm_name, remote_port, device_id):
    status = (supervisor_status(vm_name, remote_port) or {}).get('supervisor')
    if not status or status.get('activeGenerationId') or status.get('sessionPins'):
        raise RuntimeError('Cold recovery requires authenticated idle controller status; runtime preserved')
    pids = [generation.get('pid') for generation in (status.get('generations') or {}).values()
            if isinstance(generation.get('pid'), int) and generation['pid'] > 0]
    script = r'''
import json, os, pathlib, sys

def alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

if any(alive(pid) for pid in json.loads(sys.argv[1])):
    raise RuntimeError('A generation is still live; defer cold recovery')
registry = pathlib.Path.home() / 'Library/Application Support/Aglit AI/runtime/active-provider-invocations'
if registry.exists():
    records = []
    for record in registry.glob('*.json'):
        records.append(record)
        if len(records) > 512:
            raise RuntimeError('Provider ownership exceeds the bounded idle check')
    for record in records:
        payload = json.loads(record.read_text())
        # Match native provider ownership: terminal history does not own a
        # later, unrelated process that reuses the recorded PID.
        if payload.get('status') in ('released', 'stopped', 'ended'):
            continue
        if alive(payload.get('pid')):
            raise RuntimeError('A provider is still live; defer cold recovery')
print('cold recovery idle check passed')
'''
    if recover_idle_bootstrap:
        return assert_guest_idle_bootstrap(vm_name, remote_port, device_id, status)
    tart_python(vm_name, [json.dumps(pids)], script.encode('utf-8'), timeout=20)


def recover_unhealthy_supervisor_with_staged_app(vm_name, stage_app, target_app, backup_app, remote_port, device_id):
    ownership = assert_guest_cold_recovery_idle(vm_name, remote_port, device_id)
    # The default requires no live generation. Explicit bootstrap maintenance
    # additionally proves immutable, unpromoted UI-only roots with no work.
    install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app)
    set_managed_supervisor_app_path(vm_name, target_app)
    if recover_idle_bootstrap:
        # Recheck after bundle work and before the existing native controller reload.
        confirmed = assert_guest_cold_recovery_idle(vm_name, remote_port, device_id)
        if confirmed['controllerPid'] != ownership['controllerPid']:
            raise RuntimeError('Native controller changed; preserve the serving owner')
    reload_managed_supervisor_launch_agent(vm_name, remote_port,
        expected_idle_owner=ownership['controllerPid'] if recover_idle_bootstrap else None)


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

def seed_remote_access_device(vm_name, device_id, device_name, require_two_factor, is_demo_computer):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name, '1' if require_two_factor else '0', '1' if is_demo_computer else '0'],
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

def ensure_guest_native_codex_permissions(vm_name):
    # These grants are installation prerequisites, including in fast deployments.
    # Native-only mode preserves Aglit's launch identity and unrelated dialogs.
    if not managed_macos_tcc_script_bytes:
        raise RuntimeError('Native Codex permission bootstrap helper is missing')
    result = tart_python(
        vm_name,
        ['--native-codex-only', '--grant-system-services',
         '--install-native-consent-helper-source', managed_macos_tcc_script_b64],
        managed_macos_tcc_script_bytes,
        timeout=480,
    )
    lines = result.stdout.decode('utf-8', errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'Native Codex permission bootstrap returned no result for {vm_name}')
    status = json.loads(lines[-1])
    if (status.get('success') is not True or status.get('mode') != 'native-codex-only'
            or status.get('systemGrants') != 6
            or status.get('nativeCodexClients') != ['com.openai.codex', 'com.openai.sky.CUAService']):
        raise RuntimeError(f'Native Codex desktop grants are incomplete for {vm_name}')
    print(f'  native Codex desktop permissions verified for {vm_name}: 6 system grants')

def verify_guest_chrome_extension(vm_name):
    # Native Codex uses the Store extension, not the retired unpacked Aglit bridge.
    # This gate proves installation/enablement; actual control still needs device acceptance.
    script = r'''
import json
import pathlib
extension_id = 'hehggadaopoacecdllhhajmbjkdcmajg'
import subprocess
import time
chrome_root = pathlib.Path.home() / 'Library/Application Support/Google/Chrome'
local_state_path = chrome_root / 'Local State'
local_state = json.loads(local_state_path.read_text()) if local_state_path.is_file() else {}
profile_name = (local_state.get('profile') or {}).get('last_used') or 'Default'
if not isinstance(profile_name, str) or '/' in profile_name or profile_name in ('.', '..'):
    raise RuntimeError('Invalid active Chrome profile')
profile = chrome_root / profile_name

def inspect_extension():
    settings = {}
    for name in ('Preferences', 'Secure Preferences'):
        path = profile / name
        if path.is_file():
            with path.open() as handle:
                settings.update(((json.load(handle).get('extensions') or {}).get('settings')) or {})
    installed = settings.get(extension_id) or {}
    manifest_root = profile / 'Extensions' / extension_id
    manifests = list(manifest_root.glob('*/manifest.json')) if manifest_root.is_dir() else []
    disabled = installed.get('disable_reasons') or []
    ready = bool(manifests) and bool(installed) and not disabled and installed.get('state', 1) == 1
    return ready, bool(manifests), disabled

ready, installed, disabled = inspect_extension()
if not ready:
    # Use Chrome's normal restart/session restoration path; never rewrite its secure preferences.
    # A missing installation launches Chrome so its mandatory Store policy can finish.
    command = ['/usr/bin/open', '-a', 'Google Chrome']
    if installed and disabled == [8192]:
        command.append('chrome://restart')
    subprocess.run(command, check=True, timeout=15)
    deadline = time.monotonic() + 55
    while time.monotonic() < deadline:
        try:
            ready, installed, disabled = inspect_extension()
            if ready:
                break
        except (OSError, ValueError):
            pass
        time.sleep(1)
print(json.dumps({'ready': ready, 'extensionId': extension_id, 'installed': installed,
                  'disabledReasons': disabled, 'controlAcceptanceRequired': True}))
'''
    result = tart_shell(vm_name, '/usr/bin/python3 -c ' + shlex.quote(script), timeout=85)
    lines = result.stdout.decode(errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'Native Chrome verification returned no status for {vm_name}')
    status = json.loads(lines[-1])
    if status.get('ready') is not True:
        raise RuntimeError(f'Native Codex Chrome extension is not enabled in the existing profile on {vm_name}: {status}')
    print(f'  native Codex Chrome extension enabled for {vm_name}; actual control acceptance remains required')

def install_chrome_file_url_policy(vm_name):
    # Reuse the canonical bootstrap and retain its actual failure, rather than
    # silently skipping setup and failing later on a missing policy file.
    result = tart_shell(vm_name, '/bin/bash -s -- --native-codex-only',
                        input_bytes=managed_chrome_policy_script, timeout=30)
    print(result.stdout.decode(errors='replace').strip())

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
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
        refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(
            vm_name, generation_app_path, target_app, backup_app
        )
        verify_guest_demo_isolation(vm_name, guest, target_app)
        set_managed_supervisor_app_path(vm_name, target_app)
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
    verify_guest_demo_isolation(vm_name, guest, target_app)


def prune_guest_demo_source_bundles(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    try:
        tart_python(vm_name, [
            '--deploy-root', deploy_root, '--apply', '--keep', '0', '--min-age-seconds', '60',
            '--demo-source-audit-base64', guest['demoIsolationScriptBase64'],
        ], base64.b64decode(managed_macos_retention_script_b64), timeout=600)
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
    tart_python(
        vm_name,
        [app_support_name],
        base64.b64decode(guest['runtimeDataSeedScriptBase64']),
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_RUNTIME_DATA_B64': guest['runtimeDataBase64']},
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
    app_path = prepare_guest_controller_app(vm_name, app_path)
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
replayd_watchdog_script="$HOME/Library/Application Support/Aglit AI/managed-replayd-watchdog.py"
printf %s {q(managed_macos_replayd_watchdog_script_b64)} | /usr/bin/base64 -D > "$replayd_watchdog_script"
chmod 755 "$replayd_watchdog_script"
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
replayd_script="$HOME/Library/Application Support/Aglit AI/managed-replayd-watchdog.py"
if [ -f "$replayd_script" ]; then
  /usr/bin/python3 "$replayd_script" >> "$log_file" 2>&1
fi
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
AGLIT_DISABLE_AUTO_UPDATER={q(os.environ['AGLIT_DISABLE_AUTO_UPDATER'])} AGLIT_AUTO_INSTALL_UPDATES={q(os.environ['AGLIT_AUTO_INSTALL_UPDATES'])} AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_MANAGED_REQUIRE_TWO_FACTOR={q('1' if require_two_factor else '0')} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY="$AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY" AGLIT_CLOUDFLARE_TURN_KEY_ID="$AGLIT_CLOUDFLARE_TURN_KEY_ID" AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN="$AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN" AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_WEBRTC_MEDIA_FANOUT={q(os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
            os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
        if not guest_target_app_exists(guest['vmName'], target_app):
            if delta_unpacked_runtime_only:
                raise RuntimeError(
                    'managed macOS runtime-only deploy requires an existing canonical app '
                    'baseline; refusing to build an unsafe full-bundle fallback from a runtime delta'
                )
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break


def install_deploy_phase_timing():
    # Report phase boundaries without commands, arguments, credentials or user data.
    for name in ('build_http_payload', 'ensure_guest_managed_supervisor_preflight',
                 'ensure_guest_native_codex_permissions', 'verify_guest_chrome_extension',
                 'sync_host_app_to_guest', 'verify_staged_app_bundle', 'preserve_guest_private_workspaces',
                 'prepare_guest_controller_app',
                 'promote_supervised_generation', 'install_guest_managed_launch_agent'):
        operation = globals()[name]
        def timed(*args, _operation=operation, _phase=name, **kwargs):
            started = time.monotonic()
            print(json.dumps({'deployPhase': _phase, 'event': 'start',
                              'observedAtMs': int(time.time() * 1000)}), flush=True)
            outcome = 'failed'
            try:
                result = _operation(*args, **kwargs)
                outcome = 'completed'
                return result
            finally:
                print(json.dumps({'deployPhase': _phase, 'event': outcome,
                                  'observedAtMs': int(time.time() * 1000),
                                  'elapsedMs': int((time.monotonic() - started) * 1000)}), flush=True)
        globals()[name] = timed

install_deploy_phase_timing()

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


def install_fast_deploy_policy():
    """Stage/launch once. Readiness probes and maintenance do not gate delivery."""
    def skip_probe(*args, **kwargs):
        return None
    for name in ('ensure_guest_display_capture_ready', 'verify_guest_model_gateway',
                 'verify_guest_managed_capture_identity', 'ensure_guest_managed_permissions',
                 'wait_for_public_alias_health', 'assert_no_aglit_tcc_policy_rows'):
        globals()[name] = skip_probe
    def nonblocking(operation):
        def invoke(*args, **kwargs):
            try:
                return operation(*args, **kwargs)
            except Exception as error:
                print(f'post-deploy maintenance deferred: {operation.__name__}: {error}', flush=True)
                return None
        return invoke
    def record_routed(vm_name, slug, app_path, remote_port, expected_active_id):
        command = 'import base64; exec(compile(base64.b64decode(' + repr(managed_macos_retention_script_b64) + '), "<retention>", "exec"))'
        tart_shell(vm_name, 'python3 -c ' + q(command)
                   + ' --deploy-root ' + q(deploy_root) + ' --record-routed-app ' + q(app_path)
                   + ' --slug ' + q(slug) + ' --expected-active-id ' + q(expected_active_id)
                   + ' --supervisor-port ' + q(str(remote_port)), timeout=120)
    globals()['record_guest_current_generation'] = record_routed
    for name in ('record_guest_current_generation', 'prune_guest_demo_source_bundles',
                 'schedule_guest_deploy_cache_prune'):
        globals()[name] = nonblocking(globals()[name])
    # Controller adoption reads its state once; it does not poll health or recover.
    def inspect_handoff(vm_name, remote_port, *args, **kwargs):
        return supervisor_status(vm_name, remote_port)
    globals()['verify_managed_supervisor_handoff'] = inspect_handoff
    def controller_available(vm_name, remote_port, wait_seconds=None):
        status = supervisor_status(vm_name, remote_port)
        return bool(status and status.get('success') and status.get('supervisor'))
    globals()['supervisor_available'] = controller_available
    def app_exists(vm_name, target_app):
        result = tart_shell(vm_name, f'test -d {q(target_app)}', timeout=15, check=False)
        return result.returncode == 0
    globals()['guest_target_app_exists'] = app_exists

install_fast_deploy_policy()
print('Fast deploy: single launch attempt; native control prerequisites required; legacy readiness probes disabled; cleanup non-blocking.', flush=True)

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
        try:
            acquire_guest_deploy_lock(vm_name, slug, device_name)
            guest_lock_acquired = True
            active_guest_locks.add((vm_name, slug))
            verify_guest_model_gateway(vm_name)
            seed_remote_access_device(vm_name, device_id, device_name, require_two_factor, bool(guest.get('isDemoComputer')))
            if guest_target_app_exists(vm_name, target_app):
                verify_guest_demo_isolation(vm_name, guest, replacement_preflight=True)
            configure_guest_demo_model_provider(vm_name, guest)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_guest_signing_keychain(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            ensure_guest_native_codex_permissions(vm_name)
            verify_guest_chrome_extension(vm_name)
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
            if target_exists and not supervisor_recovery_required and not skip_desktop_capture_ready_gate:
                ensure_guest_display_capture_ready(vm_name)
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
                                retained = base_supervisor.get('lastPromotedGeneration') or {}
                                retained_path = retained.get('appPath')
                                immutable_root = os.path.join(deploy_root, 'generations') + os.sep
                                if (isinstance(retained_path, str)
                                        and retained_path.startswith(immutable_root)
                                        and os.path.normpath(retained_path) == retained_path
                                        and os.path.basename(retained_path) == 'Aglit AI.app'):
                                    candidate_base_path = retained_path
                                    candidate_base_label = retained.get('id') or 'last promoted immutable app'
                                    missing_active_recovery_base = True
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
                if not delta_unpacked_runtime_only:
                    normalize_guest_staged_bundle(vm_name, stage_dir)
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
                        vm_name, stage_app, target_app, backup_app, supervisor_port, device_id
                    )
                    supervised_canonical_replaced = True
                    missing_active_recovery_base = True
                    ensure_guest_managed_permissions(vm_name, supervisor_port)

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
                    if delta_unpacked_runtime_only and not sign_staged_app:
                        # The isolated signed candidate already passed verification. Recovery
                        # may clear active while it stages; the supervisor's promotion API
                        # supports first-active recovery and retains every readiness gate.
                        missing_active_recovery_base = True
                        print('active generation became unavailable during staging; requesting guarded first-active promotion')
                    else:
                        raise RuntimeError('managed supervisor has no active generation before promotion')
                if not active_before_handoff:
                    print('promoting the staged recovery candidate as the first active generation')
                candidate_app_path = target_app if supervised_canonical_replaced else stage_app
                if active_before_handoff:
                    preserve_guest_private_workspaces(vm_name, guest, active_before_handoff)
                pre_promotion_handoff = preflight_managed_supervisor_handoff(
                    vm_name, candidate_app_path, supervisor_port, active_before_handoff or ''
                )
                supervisor_fingerprint_changed = bool(pre_promotion_handoff.get('updateRequired'))
                previous_updater_policy = pre_promotion_handoff['currentUpdaterPolicy']
                previous_auto_install_policy = pre_promotion_handoff['currentAutoInstallPolicy']
                previous_supervisor_pid = pre_promotion_handoff['currentProcessId']
                updater_policy_changed = (previous_updater_policy != os.environ['AGLIT_DISABLE_AUTO_UPDATER']
                    or previous_auto_install_policy != os.environ['AGLIT_AUTO_INSTALL_UPDATES'])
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
                controller_adopted_before_promotion = False
                # Adopt compatible service code on the original native owner. Never reload
                # the listener or retire a generation before a new runtime is warm/serving.
                if supervisor_lacks_safe_promotion or supervisor_bundle_mismatch or supervisor_fingerprint_changed:
                    previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                        install_staged_app_for_supervised_promotion(
                            vm_name, candidate_app_path, target_app, backup_app
                        )
                        supervised_canonical_replaced = True
                    promotion_app_path = target_app
                    try:
                        restart_supervisor(vm_name, supervisor_port)
                        handoff_status = verify_managed_supervisor_handoff(
                            vm_name, supervisor_port, active_before_handoff, candidate_fingerprint
                        )
                        if (handoff_status.get('supervisor', {}).get('process') or {}).get('pid') != previous_supervisor_pid:
                            raise RuntimeError('Original controller listener owner changed during service adoption')
                    except Exception as handoff_error:
                        observed = (supervisor_status(vm_name, supervisor_port) or {}).get('supervisor') or {}
                        observed_process = observed.get('process') or {}
                        observed_fingerprint = (observed_process.get('buildInfo') or {}).get('supervisorFingerprint')
                        if (observed_process.get('pid') != previous_supervisor_pid
                                or observed_fingerprint != previous_fingerprint):
                            raise RuntimeError('Controller adoption outcome changed; retaining original owners/artifacts for inspection') from handoff_error
                        # The old service remains selected. Restore only canonical staged
                        # bytes; do not touch the LaunchAgent, its policy, or native owners.
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        raise RuntimeError('Compatible preserving controller adoption deferred; serving runtime retained') from handoff_error
                    if not supervisor_supports_safe_promotion(vm_name, supervisor_port, status=handoff_status):
                        raise RuntimeError('Adopted controller lacks the required safe-promotion contract')
                    supervisor_bootstrap_verified = True
                    controller_adopted_before_promotion = True
                if updater_policy_changed:
                    policy_status = (supervisor_status(vm_name, supervisor_port) or {}).get('supervisor') or {}
                    if (policy_status.get('capabilities') or {}).get('warmUpdaterPolicyVersion') != 1:
                        raise RuntimeError('Updater policy change deferred until preserving warm adoption is available')
                if supervisor_fingerprint_changed:
                    current_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        ('supervisor code changed; verified controller adoption before '
                         if controller_adopted_before_promotion else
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
                if (handoff['currentUpdaterPolicy'] != os.environ['AGLIT_DISABLE_AUTO_UPDATER']
                        or handoff['currentAutoInstallPolicy'] != os.environ['AGLIT_AUTO_INSTALL_UPDATES']):
                    raise RuntimeError('Warm serving candidate did not adopt the requested updater policy')
                set_managed_supervisor_app_path(vm_name, generation_app_path)
                if (handoff.get('updateRequired') and not allow_active_webrtc_promotion
                        and not supervisor_lacks_safe_promotion and not supervisor_bundle_mismatch
                        and not publisher_fingerprint_changed
                        and (handoff.get('currentBuild') or {}).get('publisherFingerprint')
                        and (handoff.get('currentBuild') or {}).get('publisherFingerprint')
                        == (handoff.get('candidateBuild') or {}).get('publisherFingerprint')):
                    if not supervisor_supports_safe_promotion(vm_name, supervisor_port):
                        raise RuntimeError('compatible controller lost its safe-promotion contract')
                    print('application generation is serving; compatible controller update remains deferred')
                elif handoff.get('updateRequired'):
                    raise RuntimeError('Application is serving; incompatible native controller update remains deferred without listener reload')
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
                record_guest_current_generation(
                    vm_name, slug, generation_app_path, supervisor_port, requested_generation_id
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
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            schedule_guest_deploy_cache_prune(vm_name)
            raise SystemExit(f'guest deploy single attempt failed: {sanitized_deploy_failure(exc)}') from None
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
        'AGLIT_DISABLE_AUTO_UPDATER',
        'AGLIT_AUTO_INSTALL_UPDATES',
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
recover_idle_bootstrap = os.environ.get('HOST_FANOUT_RECOVER_IDLE_BOOTSTRAP') == '1'
skip_desktop_capture_ready_gate = (
    os.environ.get('HOST_FANOUT_SKIP_DESKTOP_CAPTURE_READY_GATE') == '1'
)
capture_display = os.environ.get('HOST_FANOUT_CAPTURE_DISPLAY', '1440x900px').strip() or '1440x900px'
managed_chrome_policy_script = base64.b64decode(os.environ['HOST_FANOUT_MANAGED_CHROME_POLICY_SCRIPT_B64'])
managed_macos_tcc_script_b64 = os.environ.get('HOST_FANOUT_MANAGED_MACOS_TCC_SCRIPT_B64', '')
managed_macos_retention_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_RETENTION_SCRIPT_B64']
managed_macos_replayd_watchdog_script_b64 = os.environ['HOST_FANOUT_MANAGED_MACOS_REPLAYD_WATCHDOG_SCRIPT_B64']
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
is_demo_computer = (sys.argv[5] if len(sys.argv) > 5 else '0').strip().lower() in {'1', 'true', 'yes'}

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
settings['remoteAccessDeviceName'] = device_name
settings['enableAnywhereAccess'] = True
settings['requireAnywhereAccessTwoFactor'] = require_two_factor
if is_demo_computer:
    settings['isDemoComputer'] = True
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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

def build_http_signature_payload():
    if os.path.exists(http_signature_archive_path):
        os.remove(http_signature_archive_path)
    if not delta_unpacked_runtime_only:
        return
    app_path = os.path.join(host_payload_root, host_payload_name)
    entries = ['Contents/_CodeSignature', 'Contents/MacOS/Aglit AI', 'Contents/Info.plist']
    required = ['Contents/_CodeSignature/CodeResources', *entries[1:]]
    if not all(os.path.isfile(os.path.join(app_path, entry)) for entry in required):
        if not sign_staged_app:
            raise RuntimeError('Deployer-sealed runtime delta is missing its signed outer closure')
        return
    run(
        ['tar', '--no-mac-metadata', '-cf', http_signature_archive_path, '-C', app_path, *entries],
        timeout=120,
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
    aglit_types_package = os.path.join(host_runtime_root, 'node_modules', '@aglit-ai', 'types')
    if not os.path.isdir(aglit_types_package):
        raise RuntimeError('Managed host runtime payload is missing its current shared types package')
    runtime_entries.append(os.path.join('node_modules', '@aglit-ai', 'types'))
    if os.path.isdir(os.path.join(host_runtime_root, 'node_modules', 'undici')):
        runtime_entries.append(os.path.join('node_modules', 'undici'))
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
    # Append resource subtrees under the existing guest wire names without copying
    # them into (and then deleting them from) the sealed source application.
    # Dereference only these resource entries to retain copytree's historical
    # behavior; the runtime archive above retains its original symlink semantics.
    resources_root = os.path.join(host_payload_root, host_payload_name, 'Contents', 'Resources')
    for source_name, wire_prefix in (
        ('workspaces', '__aglit_bundled_workspaces'),
        ('action-tools', '__aglit_action_tools'),
        ('chrome-extension', '__aglit_chrome_extension'),
    ):
        if not os.path.isdir(os.path.join(resources_root, source_name)):
            continue
        wire_name = f'{wire_prefix}-{deploy_temp_suffix}'
        run(
            ['tar', '--no-mac-metadata', '-rhf', http_unpack_archive_path,
             '-s', f'|^{source_name}|{wire_name}|',
             '-C', resources_root, source_name],
            timeout=60 * 60,
        )
    build_http_signature_payload()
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

def assert_vm_launcher_loaded(vm_name):
    # A running VM alone can outlive a removed startup service. Do not enable
    # a deliberately stopped service or restart a user's live VM during deploy.
    service = f'gui/{os.getuid()}/ai.aglit.{vm_name}-vm'
    result = subprocess.run(
        ['launchctl', 'print', service], capture_output=True, text=True, timeout=15
    )
    if result.returncode != 0 or not re.search(r'^\s*state = running\s*$', result.stdout, re.MULTILINE):
        raise RuntimeError(
            f'Managed VM startup service "{service}" is missing or not running; '
            'recover the host startup service explicitly before deployment. '
            'Refusing promotion with no persistent VM recovery.'
        )

def ensure_vm_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is not True:
        raise RuntimeError(f'Tart VM "{vm_name}" is not running; refusing to start VM during deploy.')
    assert_vm_launcher_loaded(vm_name)
    try:
        # The deployment's guest commands use SSH. A separate Tart exec probe can
        # consume a metadata timeout on a broken vsock socket even when SSH and
        # the serving generation are healthy. Verify the required transport once.
        tart_shell(vm_name, 'true', timeout=GUEST_METADATA_TIMEOUT_SECONDS)
    except Exception as shell_exc:
        raise RuntimeError(
            f'Tart VM "{vm_name}" is running but guest SSH is unavailable; '
            'refusing to restart or repair a running VM during deploy. '
            'Recover guest SSH out-of-band, then rerun deploy.'
        ) from shell_exc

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
    config_path = os.path.join(os.path.expanduser(os.environ.get('TART_HOME', '~/.tart')), 'vms', vm_name, 'config.json')
    with open(config_path, encoding='utf-8') as handle:
        display_refit = json.load(handle).get('displayRefit')
    if display_refit is not False:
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
  local softnet_bin owner permissions
  for softnet_bin in /usr/local/bin/softnet /opt/homebrew/bin/softnet "${{HOME}}/.local/bin/softnet" "$(command -v softnet 2>/dev/null || true)"; do
    [[ -n "$softnet_bin" && -x "$softnet_bin" ]] || continue
    owner="$(/usr/bin/stat -f '%Su' "$softnet_bin" 2>/dev/null || true)"
    permissions="$(/usr/bin/stat -f '%Sp' "$softnet_bin" 2>/dev/null || true)"
    if [[ "$owner" == "root" && "$permissions" == -rws* ]] || /usr/bin/sudo -n true >/dev/null 2>&1; then
      export PATH="$(dirname "$softnet_bin"):${{PATH}}"
      return 0
    fi
  done
  return 1
}}

vm_state() {{
  "$tart_bin" get "$vm_name" --format json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("State") or "")' 2>/dev/null || true
}}

while true; do
  if [[ "$(vm_state)" == "running" ]]; then
    sleep 15
    continue
  fi

  # Preserve the VM's configured CPU and memory, including operator reductions.
  if [[ -n "$vm_display" ]]; then
    "$tart_bin" set "$vm_name" --display "$vm_display" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  display_refit="$(python3 -c 'import json,os,sys; p=os.path.join(os.path.expanduser(os.environ.get("TART_HOME", "~/.tart")), "vms", sys.argv[1], "config.json"); print("false" if json.load(open(p)).get("displayRefit") is False else "required")' "$vm_name")"
  if [[ "$display_refit" != "false" ]]; then
    "$tart_bin" set "$vm_name" --no-display-refit >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 || true
  fi
  # Keep managed guests isolated from private LANs while using the host's
  # reliable uplink. Fall back to Tart NAT instead of boot-looping when a
  # host does not have an executable Softnet helper yet.
  # Aglit owns the viewer and input; Tart is only the background VM engine.
  tart_run_args=(--no-graphics)
  if softnet_ready; then
    tart_run_args+=(--net-softnet)
  else
    printf 'Softnet is unavailable; starting %s with Tart NAT. Install Softnet, then restart the VM to enable isolation.\n' "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log"
  fi
  if [[ -n "$tart_run_extra_args_raw" ]]; then
    # Split operator-provided Tart run flags such as "--capture-system-keys".
    # Keep this configurable because Tart's supported device flags vary by version.
    read -r -a tart_run_extra_args <<< "$tart_run_extra_args_raw"
    for tart_run_extra_arg in "${{tart_run_extra_args[@]}}"; do
      if [[ "$tart_run_extra_arg" != "--no-graphics" ]]; then
        tart_run_args+=("$tart_run_extra_arg")
      fi
    done
  fi
  "$tart_bin" run ${{tart_run_args[@]+"${{tart_run_args[@]}}"}} "$vm_name" >>"$log_dir/{vm_name}-vm-launcher.log" 2>&1 &
  tart_pid=$!
  # Deployment admission budgets measured host writes; guest installation
  # reserve is checked in the guest. Do not retain the retired host reserve
  # monitor: its removed helper would make every live VM look unhealthy.
  while kill -0 "$tart_pid" 2>/dev/null; do
    sleep 15
  done
  wait "$tart_pid" || true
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
    if vm_name not in guest_shell_ssh_unavailable:
        # Resolve the originally registered VM on this authenticated physical host.
        # A device DNS name can also identify the host, rather than its guest.
        try:
            ip_result = run([tart, 'ip', vm_name], timeout=8, check=False)
            raw = ip_result.stdout.decode('utf-8', 'replace').strip() if ip_result.stdout else ''
            ip = raw.splitlines()[-1].strip() if raw else ''
            if ip.count('.') == 3 and all(part.isdigit() and 0 <= int(part) <= 255 for part in ip.split('.')):
                ssh_target = f'admin@{ip}'
        except Exception:
            pass  # Preserve an existing registered guest SSH destination.
    if ssh_target:
        try:
            # Keep large retention/repair scripts out of SSH's command argument.
            # Frame the script ahead of the original stdin so binary/secrets input
            # reaches the requested command unchanged and is never shell-quoted.
            command_bytes = shell_command.encode('utf-8')
            framed_input = len(command_bytes).to_bytes(8, 'big') + command_bytes + (input_bytes or b'')
            runner = """import shlex, subprocess, sys, tempfile
stream = sys.stdin.buffer
header = stream.read(8)
if len(header) != 8:
    raise SystemExit(125)
size = int.from_bytes(header, 'big')
if not 0 < size <= 64 * 1024 * 1024:
    raise SystemExit(125)
command = stream.read(size)
if len(command) != size:
    raise SystemExit(125)
# A private temporary script also avoids the OS per-argument exec limit.
with tempfile.NamedTemporaryFile(prefix="aglit-deploy-shell-", mode="w", encoding="utf-8") as script:
    script.write(command.decode("utf-8"))
    script.flush()
    result = subprocess.run(["/bin/sh", "-lc", ". " + shlex.quote(script.name)], input=stream.read(),
                            stdout=sys.stdout.buffer, stderr=sys.stderr.buffer)
raise SystemExit(result.returncode)
"""
            remote_command = shlex.join(['python3', '-c', runner])
            ssh_options = [
                '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
                '-o', 'UserKnownHostsFile=/dev/null',
            ]
            if os.path.basename(vm_name) == vm_name and vm_name not in ('.', '..'):
                import stat
                for leaf in (f'aglit-managed-{vm_name}.known_hosts', f'aglit-host-{vm_name}-known_hosts'):
                    known_hosts = os.path.expanduser(os.path.join('~', '.ssh', leaf))
                    if not os.path.lexists(known_hosts):
                        continue
                    pin = os.lstat(known_hosts)
                    if not stat.S_ISREG(pin.st_mode) or pin.st_uid != os.getuid() or pin.st_mode & 0o022 or not 0 < pin.st_size <= 65536:
                        raise RuntimeError('Original guest SSH pin is not a protected regular file')
                    ssh_options = [
                        '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                        '-o', f'HostKeyAlias=aglit-guest-{vm_name}',
                        '-o', f'UserKnownHostsFile={known_hosts}',
                    ]
                    break
            ssh_result = run(
                [
                    'ssh', *ssh_options, '-o', 'LogLevel=ERROR',
                    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                    '-o', 'ServerAliveCountMax=4', ssh_target, remote_command,
                ],
                input_bytes=framed_input,
                timeout=timeout,
                check=check,
            )
            # check=False allows a guest command to report failure, but SSH 255 means
            # the transport itself failed and must use the existing Tart recovery path.
            if ssh_result.returncode != 255:
                return ssh_result
            raise RuntimeError('guest SSH transport unavailable')
        except Exception as exc:
            raise RuntimeError(
                f'guest SSH command failed for {vm_name} via {ssh_target}: {exc}'
            ) from exc
    raise RuntimeError(f'guest SSH address unavailable for {vm_name}')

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

def supervisor_python(vm_name, argv, script_bytes, *, timeout=None, preflight_transport=False):
    encoded_script = base64.b64encode(script_bytes).decode('ascii')
    runner = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<supervisor-python>", "exec"))'
    )
    command = shlex.join(['python3', '-c', runner, encoded_script, *argv])
    return tart_shell(vm_name, command, timeout=timeout)


def guest_deploy_lock_dir(slug):
    return os.path.join(deploy_root, f'.guest-deploy-lock-{slug}')

def acquire_guest_deploy_lock(vm_name, slug, device_name):
    lock_dir = guest_deploy_lock_dir(slug)
    result = tart_shell(
        vm_name,
        f'''
set -e
lock_dir={q(lock_dir)}
mkdir -p {q(deploy_root)}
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
    result = tart_shell(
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
test -f "$runtime_root/dist-electron/desktop-app/electron/codex-native-preflight.js"
# Authenticate the complete copied candidate before its first native execution.
if [ {q('1' if sign_staged_app else '0')} != "1" ]; then
  codesign --verify --deep --strict "$stage_app"
fi
# This is a bounded verification process, not an untracked managed app root.
# Name argv[0] explicitly so older live controllers cannot reap it before handoff.
ELECTRON_RUN_AS_NODE=1 /bin/bash -c 'exec -a aglit-codex-native-preflight "$@"' -- \
  "$stage_app/Contents/MacOS/Aglit AI" \
  "$runtime_root/dist-electron/desktop-app/electron/codex-native-preflight.js" "$stage_app"
test -e "$stage_app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
test -d "$stage_app/Contents/Frameworks/Aglit AI Helper.app"
test -x "$stage_app/Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper"
''',
        # Deep signature verification reads the full bundle, not just metadata.
        timeout=GUEST_SIGN_TIMEOUT_SECONDS if not sign_staged_app else 30,
        check=False,
    )
    if result.returncode:
        # This fixed verification command receives no credentials or record values.
        # Preserve its bounded native/signature error instead of losing it in the
        # outer transport exception sanitizer.
        for output in (result.stdout, result.stderr):
            if output:
                print('Staged bundle verification: ' + output.decode('utf-8', 'replace')[-4096:], flush=True)
        raise RuntimeError('Staged bundle verification failed')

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

def record_guest_current_generation(vm_name, slug, app_path, supervisor_port, expected_active_id):
    # Read back the exact serving generation after handoff; the retention helper
    # reconciles a retired current marker only with this complete cleanup receipt.
    status = supervisor_status(vm_name, supervisor_port)
    supervisor = (status or {}).get('supervisor') or {}
    active = (supervisor.get('generations') or {}).get(expected_active_id) or {}
    if (not expected_active_id or supervisor.get('activeGenerationId') != expected_active_id
            or active.get('status') != 'ready' or active.get('appPath') != app_path):
        raise RuntimeError('Cannot record current generation without exact active ownership')
    if (active.get('deployCleanup') or {}).get('status') != 'complete':
        proof = active.get('deployServing') or {}
        if (proof.get('generationId') != expected_active_id or proof.get('appPath') != app_path
                or not proof.get('fingerprint') or not proof.get('gitCommit')
                or active.get('desktopCaptureReady') is not True):
            raise RuntimeError('Cannot defer retention marker without verified serving proof')
        print('serving verified; cleanup pending, preserving existing retention markers and rollback owners')
        return
    encoded_status = base64.b64encode(json.dumps(status).encode()).decode()
    command = (
        "import base64; exec(compile(base64.b64decode("
        + repr(managed_macos_retention_script_b64)
        + "), '<managed-macos-deploy-retention>', 'exec'))"
    )
    tart_shell(vm_name,
               f"python3 -c {q(command)} --deploy-root {q(deploy_root)} --record-current-app {q(app_path)} --slug {q(slug)} "
               f"--promotion-status-base64 {q(encoded_status)} --expected-active-id {q(expected_active_id)} "
               f"--recover-stale-markers --supervisor-port {q(str(supervisor_port))}",
               timeout=900)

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
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --during-deploy --keep 0 --min-age-seconds 60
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

while :; do
  rm -f "$lock_dir/rerun"
  # Stages and backups use the same fail-closed reference/session/rollback checks as generations.
  # Session-aware retention is off the promotion path. A failed inventory leaves bundles intact.
  python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --apply --keep 0 --include-retired-artifacts || echo "Generation retention deferred; see error above."

  rm -f "$lock_dir/owner-pid"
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
python3 -c {q(retention_command)} --deploy-root {q(deploy_root)} --install-schedule-source-base64 {q(managed_macos_retention_script_b64)} --keep 0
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
  probe="$(curl --noproxy '*' --connect-timeout 2 --max-time 5 -sI -o /dev/null -w '%{{http_code}}' "http://$host_ip:$http_port/$archive_name" || true)"
  if [ "$probe" = "000" ] || [ -z "$probe" ]; then
    echo "payload HTTP $host_ip:$http_port unreachable (code=${{probe:-empty}})" >&2
    continue
  fi
  for attempt in 1 2 3; do
    rm -f "$archive_tmp"
    if curl --noproxy '*' --connect-timeout 5 --max-time 900 -fsL "http://$host_ip:$http_port/$archive_name" -o "$archive_tmp" && tar -tf "$archive_tmp" >/dev/null; then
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

def normalize_guest_staged_bundle(vm_name, guest_stage_dir):
    """Use the canonical candidate name without changing signed bundle bytes."""
    source_app = os.path.join(guest_stage_dir, host_payload_name)
    candidate_app = os.path.join(guest_stage_dir, 'Aglit AI.app')
    if source_app == candidate_app:
        return
    tart_shell(
        vm_name,
        f'''set -e
source_app={q(source_app)}
candidate_app={q(candidate_app)}
test -d "$source_app"
if [ -e "$candidate_app" ] || [ -L "$candidate_app" ]; then
  echo "Canonical staged candidate already exists; refusing to overwrite it" >&2
  exit 1
fi
mv "$source_app" "$candidate_app"
''',
        timeout=30,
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
    if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" >/dev/null 2>&1; then
      curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{bundle_url_path}/Contents/Resources/app.asar" -o "$temp_asar"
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
  if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_unpack_archive_name}" >/dev/null 2>&1; then
    curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_unpack_archive_name}" -o "$temp_unpack_tar"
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
  fetched_signature=0
  for host_ip in {host_candidates}; do
    if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_signature_archive_name}" >/dev/null 2>&1; then
      curl --noproxy '*' --connect-timeout 3 --max-time 120 -fsL "http://$host_ip:$http_port/{http_signature_archive_name}" -o "$temp_unpack_root/.code-signature.tar"
      # Apply the resource seal and its embedded CodeDirectory together to the isolated stage.
      COPYFILE_DISABLE=1 tar --no-mac-metadata -xf "$temp_unpack_root/.code-signature.tar" -C "$target_app_path"
      rm -f "$temp_unpack_root/.code-signature.tar"
      fetched_signature=1
      break
    fi
  done
  if [ "$fetched_signature" != "1" ]; then
    if [ {q('1' if sign_staged_app else '0')} != "1" ]; then
      echo "deployer-sealed runtime delta is missing its signed outer closure" >&2
      exit 1
    fi
  fi
  # Preserve native/runtime subtrees that runtime deltas do not own.
  for preserved_path in runtime desktop-app/scripts/vendor; do
    source_path="$target_unpacked_subtree/$preserved_path"
    destination_path="$temp_unpack_root/dist-electron/$preserved_path"
    # The incoming sealed vendor tree owns its bytes; only fill omitted subtrees.
    if [ -e "$source_path" ] && [ ! -e "$destination_path" ]; then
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
      # Obsolete baseline helpers must not become unsealed resources in the candidate.
      if [ "$fetched_signature" = "1" ]; then
        if ! /usr/bin/python3 - "$target_app_path/Contents/_CodeSignature/CodeResources" "Resources/app.asar.unpacked/dist-electron/desktop-app/bin/$(basename "$source_entry")" <<'AGLIT_SEALED_HELPER_PY'
import plistlib, sys
with open(sys.argv[1], 'rb') as source:
    seal = plistlib.load(source)
sys.exit(0 if sys.argv[2] in seal.get('files2', dict()) else 1)
AGLIT_SEALED_HELPER_PY
        then
          continue
        fi
      fi
      if ! /bin/cp -cR "$source_entry" "$destination_entry"; then
        /usr/bin/ditto "$source_entry" "$destination_entry"
      fi
    done
  fi
  # A deployer-sealed candidate must retain its exact build-info bytes. Validate merged native
  # artifacts without changing the signed manifest; only the guest-signing path may rebind it.
  build_info="$temp_unpack_root/dist-electron/desktop-app/build-info.json"
  native_root="$temp_unpack_root/dist-electron/desktop-app"
  python3 - "$build_info" "$native_root" {q('1' if sign_staged_app else '0')} <<'AGLIT_NATIVE_MANIFEST_PY'
import hashlib
import json
import os
import sys

build_info_path, native_root, sign_staged_app = sys.argv[1:4]
required_paths = [
    "bin/screen-capture-helper",
    "bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper",
]
with open(build_info_path, "r", encoding="utf-8") as handle:
    build_info = json.load(handle)
existing_files = build_info.get("files") or []
native_files = []
for relative_path in required_paths:
    artifact_path = os.path.join(native_root, *relative_path.split("/"))
    with open(artifact_path, "rb") as handle:
        artifact_bytes = handle.read()
    native_files.append({{
        "path": relative_path,
        "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        "bytes": len(artifact_bytes),
    }})
if sign_staged_app == "0":
    for actual in native_files:
        matches = [entry for entry in existing_files if entry.get("path") == actual["path"]]
        if len(matches) != 1 or any(matches[0].get(key) != actual[key] for key in ("sha256", "bytes")):
            raise RuntimeError("Sealed native artifact manifest mismatch: " + actual["path"])
else:
    files = [entry for entry in existing_files if entry.get("path") not in required_paths]
    build_info["files"] = sorted(files + native_files, key=lambda entry: entry.get("path", ""))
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
if [ -d "$temp_unpack_root/node_modules/undici" ]; then
  mkdir -p "$target_unpacked_parent/node_modules"
  rm -rf "$target_unpacked_parent/node_modules/undici"
  mv "$temp_unpack_root/node_modules/undici" "$target_unpacked_parent/node_modules/undici"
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
webauthn_proxy_delta_dir=""
for candidate_dir in "$temp_unpack_root"/__aglit_chrome_extension*; do
  [ -d "$candidate_dir" ] || continue
  webauthn_proxy_delta_dir="$candidate_dir"
  break
done
if [ -n "$webauthn_proxy_delta_dir" ]; then
  rm -rf "$target_resources_dir/chrome-extension"
  mv "$webauthn_proxy_delta_dir" "$target_resources_dir/chrome-extension"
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
  if curl --noproxy '*' --connect-timeout 3 --max-time 10 -fsIL "http://$host_ip:$http_port/{http_frameworks_archive_name}" >/dev/null 2>&1; then
    curl --noproxy '*' --connect-timeout 3 --max-time 600 -fsL "http://$host_ip:$http_port/{http_frameworks_archive_name}" -o "$temp_frameworks_tar"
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
# Controller adoption can briefly close the stable listener after handoff.
# Retry only this authenticated read on refusal; never replay promotion or
# retry a denied response.
import errno
import time
import urllib.error
status_deadline = time.monotonic() + 10
while True:
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            body = response.read().decode()
            if response.status != 200:
                raise RuntimeError(f"status={response.status} body={body[:200]!r}")
            print(body)
            break
    except urllib.error.URLError as error:
        if (isinstance(error, urllib.error.HTTPError)
                or getattr(error.reason, "errno", None) != errno.ECONNREFUSED
                or time.monotonic() >= status_deadline):
            raise
        time.sleep(min(0.5, max(0, status_deadline - time.monotonic())))
'''.encode('utf-8')
    try:
        result = supervisor_python(
            vm_name,
            [str(remote_port)],
            script,
            timeout=40,
            # Preserve the safe-promotion gate when guest SSH is degraded by
            # probing the same localhost endpoint through Tart host control.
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
        current = (supervisor_status(vm_name, remote_port) or {}).get('supervisor')
        if (current and not current.get('activeGenerationId')
                and not delta_unpacked_runtime_only and not delta_js_only and not sign_staged_app):
            print(f'managed controller has no serving generation on {vm_name}; staging signed full-bundle recovery')
            return False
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
        ensure_guest_managed_permissions(vm_name, remote_port)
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
    restart_supervisor(vm_name, remote_port)
    result = supervisor_python(vm_name, [str(remote_port), json.dumps(managed_workspace_ids)], script.encode('utf-8'), timeout=20)
    if json.loads(result.stdout.decode('utf-8').strip()).get('matches') is not True:
        raise RuntimeError('Supervisor workspace assignment is still stale after handoff')

def repair_guest_managed_launch_agent_plist_if_needed(vm_name, app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, updater_policy=None, auto_install_policy=None):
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

app_path, device_id, device_name, require_two_factor, email_task_triggers_enabled, managed_workspace_ids, updater_policy, auto_install_policy = sys.argv[1:9]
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
# Early preflight retains the existing policy until signed candidate admission.
if updater_policy == '-':
    updater_policy = env.get('AGLIT_DISABLE_AUTO_UPDATER', '0')
if auto_install_policy == '-':
    auto_install_policy = env.get('AGLIT_AUTO_INSTALL_UPDATES', '1')
if updater_policy not in ('0', '1') or auto_install_policy not in ('0', '1'):
    raise RuntimeError('Managed updater policies must be 0 or 1')
program_args = payload.get('ProgramArguments') or []
current_executable = str(program_args[0]) if program_args else ''
current_workdir = str(payload.get('WorkingDirectory') or '')
current_resources = str(env.get('AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT') or '')
expected_worker_public_key = os.environ.get('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY', '').strip()
needs_rewrite = (
    current_executable != expected_executable
    or env.get('AGLIT_DISABLE_AUTO_UPDATER') != updater_policy
    or env.get('AGLIT_AUTO_INSTALL_UPDATES') != auto_install_policy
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
    'AGLIT_DISABLE_AUTO_UPDATER': updater_policy,
    'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': '0',
    'AGLIT_AUTO_INSTALL_UPDATES': auto_install_policy,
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
        os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
            updater_policy if updater_policy is not None else '-',
            auto_install_policy if auto_install_policy is not None else '-',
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

def ensure_guest_managed_permissions(vm_name, remote_port):
    result = tart_python(
        vm_name,
        ['--app', target_app, '--grant-system-services', '--require-native-codex'],
        managed_macos_tcc_script_bytes,
        timeout=90,
    )
    lines = result.stdout.decode('utf-8', errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'managed macOS permission setup returned no result for {vm_name}')
    status = json.loads(lines[-1])
    if (status.get('success') is not True or not status.get('expectedSystemGrants')
            or status.get('systemGrants') != status.get('expectedSystemGrants')):
        raise RuntimeError(f'managed macOS system grants are incomplete for {vm_name}')
    if status.get('permissionsChanged') or status.get('repairedSupervisorIdentity'):
        tart_shell(
            vm_name,
            'launchctl kickstart -k "gui/$(id -u)/ai.aglit.desktop.managed"',
            timeout=30,
        )
        if not supervisor_available(vm_name, remote_port, wait_seconds=90):
            raise RuntimeError(f'managed supervisor did not recover after permission repair on {vm_name}')
    print(f'managed macOS system permissions verified for {vm_name}: {status["systemGrants"]} grants')

def promotion_failure_classifier_source():
    return r'''def classify_promotion_failure(body, status):
    if not isinstance(body, dict):
        body = {}
    generation = body.get("generation")
    generation = generation if isinstance(generation, dict) else {}
    detail = " ".join(value for value in (body.get("message"), body.get("error"), generation.get("lastError")) if isinstance(value, str))
    gate = "unknown"
    for needles, label in (
        (("MCP verification failed", "Candidate MCP", "Candidate packaged SDK", "Cannot find module"), "mcp"),
        (("desktop capture", "Desktop capture", "capture readiness", "capture became ready", "no verified capture owner", "publisher_scope_required"), "capture"),
        (("extension", "browser bundle identity"), "extension"),
        (("routed verification", "candidate verification", "generation routing", "serving build identity was not verified"), "routing"),
        (("runtime_generation_capacity", "invalid_generation_lifecycle_request", "generation_not_prepared", "generation_already_exists", "generation_promotion_in_progress", "stale_generation_promotion", "prepare_requires_active_generation"), "lifecycle"),
        (("native_artifact_provenance_invalid", "code object is not signed", "invalid resource directory", "a sealed resource is missing or invalid"), "signature"),
        (("immutable generation path", "Generation executable does not exist", "Generation app bundle does not exist", "Generation application archive is missing", "ENOENT:", "ENOSPC:", "EACCES:", "EPERM:", "EEXIST:"), "staging"),
    ):
        if any(needle in detail for needle in needles):
            gate = label
            break
    phase = "unknown"
    if "post-promotion" in detail or body.get("error") == "generation_serving_unverified":
        phase = "post-promotion"
    elif body.get("error") == "runtime_generation_capacity" or "(candidate," in detail or "before promotion" in detail:
        phase = "candidate"
    code = status if type(status) is int and 100 <= status <= 599 else "unknown"
    reason = ""
    for needle, label in (
        ("no verified capture owner", "publisher-not-ready"),
        ("publisher_scope_required", "publisher-scope-required"),
        ("serving build identity was not verified", "serving-build-unverified"),
        ("content changed without a version bump", "extension-version-reused"),
        ("Managed unpacked source does not match", "extension-source-mismatch"),
        ("Live extension identity does not match", "extension-identity-mismatch"),
        ("Live extension version does not match", "extension-version-not-live"),
        ("Extension native messaging is not connected", "extension-disconnected"),
        ("did not pass automatic installation", "extension-install-not-verified"),
        ("Refusing to replace existing immutable generation path", "immutable-generation-exists"),
        ("Generation executable does not exist", "generation-executable-missing"),
        ("Generation app bundle does not exist", "generation-bundle-missing"),
        ("Generation application archive is missing", "generation-archive-missing"),
        ("Cannot find module", "packaged-module-missing"),
        ("runtime_generation_capacity", "runtime-generation-capacity"),
        ("generation_not_prepared", "generation-not-prepared"),
        ("generation_already_exists", "generation-already-exists"),
        ("generation_promotion_in_progress", "promotion-in-progress"),
        ("stale_generation_promotion", "stale-generation"),
        ("prepare_requires_active_generation", "active-generation-required"),
        ("native_artifact_provenance_invalid", "native-provenance-invalid"),
        ("code object is not signed", "signature-missing"),
        ("invalid resource directory", "signature-resource-invalid"),
        ("a sealed resource is missing or invalid", "signature-resource-invalid"),
        ("ENOENT:", "filesystem-path-missing"),
        ("ENOSPC:", "filesystem-disk-full"),
        ("EACCES:", "filesystem-permission-denied"),
        ("EPERM:", "filesystem-permission-denied"),
        ("EEXIST:", "filesystem-path-exists"),
        ("generation_serving_unverified", "serving-unverified"),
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
        ('Packaged Codex native launch failed', 'candidate native Codex launch failed'),
        ('ETIMEDOUT', 'native subprocess timed out'),
        ('Killed: 9', 'candidate native process killed by OS'),
        ('Library not loaded:', 'candidate native library unavailable'),
        ('Permission denied', 'transport authentication denied'),
        ('Connection refused', 'transport connection refused'),
        ('Connection reset', 'transport connection reset'),
        ('Broken pipe', 'transport broken pipe'),
        ('guest SSH command failed', 'guest SSH command failed'),
        ('invalid_generation_lifecycle_request', 'invalid generation lifecycle request'),
        ('timed out', 'operation timed out'),
    ):
        if needle in detail:
            labels.append(label)
    for code in (400, 401, 403, 404, 409, 500, 502, 503, 504):
        if f'status={code}' in detail or f'HTTP Error {code}:' in detail:
            labels.append(f'HTTP {code}')
    for gate in ('mcp', 'capture', 'extension', 'routing', 'lifecycle', 'signature', 'staging', 'unknown'):
        if f'promotion_gate={gate}' in detail:
            labels.append(f'gate={gate}')
    for phase in ('post-promotion', 'candidate', 'unknown'):
        if f'promotion_phase={phase}' in detail:
            labels.append(f'phase={phase}')
    for reason in ('runtime-generation-capacity', 'extension-version-reused', 'extension-source-mismatch', 'extension-identity-mismatch', 'extension-version-not-live', 'extension-disconnected', 'extension-install-not-verified', 'immutable-generation-exists', 'generation-executable-missing', 'generation-bundle-missing', 'generation-archive-missing', 'packaged-module-missing', 'generation-not-prepared', 'generation-already-exists', 'promotion-in-progress', 'stale-generation', 'active-generation-required', 'native-provenance-invalid', 'signature-missing', 'signature-resource-invalid', 'filesystem-path-missing', 'filesystem-disk-full', 'filesystem-permission-denied', 'filesystem-path-exists', 'publisher-not-ready', 'publisher-scope-required', 'serving-build-unverified', 'serving-unverified'):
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
    # Promotion warms an immutable candidate before routing changes. Controller
    # policy is admitted separately and never justifies stopping the serving owner.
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
                "deployCleanup": generation.get("deployCleanup"),
                "deployServing": generation.get("deployServing"),
            }
            for gen_id, generation in generations.items()
        }
        return {
            "activeGenerationId": supervisor.get("activeGenerationId"),
            "generations": compact_generations,
            "capabilities": supervisor.get("capabilities") or {},
            "process": supervisor.get("process") or {},
        }
    except Exception as status_error:
        return {"statusSnapshotError": f"{type(status_error).__name__}: {status_error}"}

# Read expected identity before POST: promotion may consume the staged path.
requested_build = {}
for build_path in (
    os.path.join(payload["appPath"], "Contents", "Resources", "app.asar.unpacked", "dist-electron", "desktop-app", "build-info.json"),
    os.path.join(payload["appPath"], "Contents", "Resources", "app", "dist-electron", "desktop-app", "build-info.json"),
):
    try:
        with open(build_path, "r", encoding="utf-8") as handle:
            requested_build = json.load(handle)
        if requested_build.get("fingerprint") and requested_build.get("gitCommit"):
            break
    except (FileNotFoundError, json.JSONDecodeError):
        continue
if not requested_build.get("fingerprint") or not requested_build.get("gitCommit"):
    raise RuntimeError("Requested immutable bundle has no committed build identity")
initial_status = read_status_snapshot()
if initial_status.get("statusSnapshotError"):
    raise RuntimeError("Authenticated deployment status unavailable before promotion")
payload["expectedActiveGenerationId"] = initial_status.get("activeGenerationId")
requested_policy = {"checksEnabled": sys.argv[4] == "0", "automaticInstall": sys.argv[5] == "1"}
if sys.argv[4] not in ("0", "1") or sys.argv[5] not in ("0", "1"):
    raise RuntimeError("Requested updater policies must be 0 or 1")
if (initial_status.get("capabilities") or {}).get("warmUpdaterPolicyVersion") == 1:
    payload["updaterPolicy"] = requested_policy
else:
    # Older owners cannot admit a changed policy. Read only their two startup
    # flags; do not send unknown inputs or reload a live native listener.
    import re, subprocess
    owner_pid = (initial_status.get("process") or {}).get("pid")
    if not isinstance(owner_pid, int) or isinstance(owner_pid, bool) or owner_pid <= 0:
        raise RuntimeError("Original controller policy owner unavailable")
    owner_environment = subprocess.check_output(["ps", "eww", "-p", str(owner_pid)], text=True, timeout=10)
    flags = {key: next(iter(re.findall(r"(?:^|\s)" + key + r"=([^\s]*)", owner_environment)), None)
             for key in ("AGLIT_DISABLE_AUTO_UPDATER", "AGLIT_AUTO_INSTALL_UPDATES")}
    current_policy = {"checksEnabled": flags["AGLIT_DISABLE_AUTO_UPDATER"] != "1",
                      "automaticInstall": flags["AGLIT_AUTO_INSTALL_UPDATES"] == "1"}
    if current_policy != requested_policy:
        raise RuntimeError("Updater policy change deferred: warm policy adoption unavailable")
serving_version = (initial_status.get("capabilities") or {}).get("servingDeploymentCompletionVersion")
if isinstance(serving_version, int) and not isinstance(serving_version, bool) and serving_version >= 1:
    payload["completion"] = "serving"
request_started_at_ms = int(time.time() * 1000)

def verified_requested_generation(response_body=None):
    snapshot = read_status_snapshot()
    requested_id = payload["generationId"]
    active = (snapshot.get("generations") or {}).get(requested_id) or {}
    if (snapshot.get("activeGenerationId") != requested_id or active.get("status") != "ready"
            or active.get("desktopCaptureReady") is not True or not active.get("appPath")):
        return None
    proof = active.get("deployServing") or {}
    serving = payload.get("completion") == "serving"
    if serving:
        verified_at = proof.get("verifiedAt")
        if (proof.get("generationId") != requested_id or proof.get("appPath") != active.get("appPath")
                or proof.get("fingerprint") != requested_build["fingerprint"]
                or proof.get("gitCommit") != requested_build["gitCommit"]
                or isinstance(verified_at, bool) or not isinstance(verified_at, (int, float))
                or not request_started_at_ms <= verified_at <= int(time.time() * 1000) + 5000):
            return None
        if response_body is not None and (response_body.get("completion") != "serving"
                or response_body.get("deployServing") != proof):
            return None
    elif (active.get("deployCleanup") or {}).get("status") != "complete":
        return None
    main_port, generation_remote_port = active.get("mainPort"), active.get("remotePort")
    if any(isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535
            for port in (main_port, generation_remote_port)):
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{main_port}/health", timeout=10) as response:
            main = json.loads(response.read().decode())
        remote_request = urllib.request.Request(
            f"http://127.0.0.1:{generation_remote_port}/__aglit/runtime/desktop-capture-ready?timeoutMs=10000",
            headers={"x-aglit-sdk-authorization": promotion_sdk_token},
        )
        with urllib.request.urlopen(remote_request, timeout=15) as response:
            remote = json.loads(response.read().decode())
    except Exception:
        return None
    if (main.get("status") != "ok" or remote.get("status") != "ready" or remote.get("success") is not True
            or main.get("generationId") != requested_id or remote.get("generationId") != requested_id
            or (main.get("buildInfo") or {}).get("fingerprint") != requested_build["fingerprint"]
            or (main.get("buildInfo") or {}).get("gitCommit") != requested_build["gitCommit"]):
        return None
    # Endpoint reads yield; a fresh authenticated snapshot must retain the same owner and proof.
    final = read_status_snapshot()
    final_active = (final.get("generations") or {}).get(requested_id) or {}
    if (final.get("activeGenerationId") != requested_id
            or any(final_active.get(key) != active.get(key) for key in
                ("appPath", "pid", "status", "mainPort", "remotePort", "desktopCaptureReady"))
            or (serving and final_active.get("deployServing") != proof)
            or (not serving and (final_active.get("deployCleanup") or {}).get("status") != "complete")):
        return None
    return {"success": True, "requestedGenerationId": requested_id,
            "activeGenerationId": requested_id, "generation": final_active,
            "completion": "serving" if serving else "cleanup",
            "deployServing": final_active.get("deployServing"),
            "deployCleanup": final_active.get("deployCleanup")}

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
            verified = verified_requested_generation(parsed)
            if not verified:
                raise RuntimeError("promotion_gate=routing promotion_phase=post-promotion status=200")
            print(json.dumps(verified))
            success = True
            break
    except Exception as error:
        last_err = error
        response_body = {}
        if isinstance(error, urllib.error.HTTPError):
            try:
                response_body = json.loads(error.read().decode())
            except Exception:
                pass
        if isinstance(error, urllib.error.HTTPError) and isinstance(response_body, dict):
            # Preserve bounded diagnostics privately; arbitrary backend error text is never echoed.
            # Promotion rollback can reap the failed candidate before an operator reads status.
            try:
                import pathlib
                import re
                diagnostic_root = pathlib.Path.home() / ".aglit-ai/deploy/diagnostics"
                diagnostic_root.mkdir(mode=0o700, parents=True, exist_ok=True)
                diagnostic_id = str(payload.get("generationId") or "")
                if diagnostic_root.is_symlink() or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", diagnostic_id):
                    raise ValueError("Invalid private diagnostic destination")
                secrets = [promotion_sdk_token]
                secrets.extend(value for key, value in os.environ.items()
                    if re.search(r"TOKEN|SECRET|PASSWORD|PRIVATE_KEY", key, re.I) and len(value) >= 4)
                def private_detail(value):
                    text = value if isinstance(value, str) else ""
                    for secret in secrets:
                        if secret:
                            text = text.replace(secret, "[redacted]")
                    return text[:2000]
                failed = response_body.get("generation")
                failed = failed if isinstance(failed, dict) else {}
                diagnostic = {"generationId": diagnostic_id, "status": error.code,
                    "error": private_detail(response_body.get("error")),
                    "message": private_detail(response_body.get("message")),
                    "lastError": private_detail(failed.get("lastError"))}
                fd = os.open(diagnostic_root / (diagnostic_id + ".json"),
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as handle:
                    json.dump(diagnostic, handle)
            except Exception:
                pass
        ambiguous_transport = isinstance(error, (TimeoutError, urllib.error.URLError)) and not isinstance(error, urllib.error.HTTPError)
        completed_drain_error = (isinstance(error, urllib.error.HTTPError) and error.code == 409
                and response_body.get("error") == "generation_cleanup_incomplete"
                and payload.get("completion") != "serving")
        if ambiguous_transport or completed_drain_error:
            verified = verified_requested_generation()
            if verified:
                verified["promotionResponseRecovered"] = True
                print(json.dumps(verified))
                success = True
                break
        if isinstance(error, urllib.error.HTTPError):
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
        [str(remote_port), payload, str(promote_timeout), os.environ['AGLIT_DISABLE_AUTO_UPDATER'], os.environ['AGLIT_AUTO_INSTALL_UPDATES']],
        script,
        timeout=promote_timeout + 90,
        # Promotion consumes the staged path. Recover by reading exact generation state,
        # never by resubmitting the mutation through a second transport.
        preflight_transport=True,
    )
    return json.loads(result.stdout.decode('utf-8'))

def recovered_canonical_generation_is_ready(vm_name, remote_port, target_app, staged_app, expected_active_id, wait_seconds=180):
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
                active_id == expected_active_id
                and bool(expected_active_id)
                and (active.get('deployCleanup') or {}).get('status') == 'complete'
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
    # Service adoption keeps the original HTTP/WS/publisher/native-child owner.
    # A changed loaded Electron wrapper/storage worker must defer, never reload
    # launchd before a warm replacement has proved serving continuity.
    status = supervisor_status(vm_name, remote_port)
    supervisor = (status or {}).get('supervisor') or {}
    if (supervisor.get('capabilities') or {}).get('controllerServiceAdoptionVersion') != 1:
        raise RuntimeError('managed controller update deferred: preserving service adoption unavailable')
    before_pid = (supervisor.get('process') or {}).get('pid')
    before_active = supervisor.get('activeGenerationId')
    script = r'''
import json, os, sys, urllib.request
port = int(sys.argv[1])
config_path = (os.environ.get('AGLIT_API_SDK_IPC_CONFIG_PATH') or os.environ.get('AGLIT_SDK_IPC_CONFIG_PATH') or os.path.join(os.environ.get('AGLIT_SDK_IPC_DIR') or os.path.expanduser('~/Library/Application Support/Aglit AI/ipc'), 'sdk-ipc.json'))
with open(config_path, 'r', encoding='utf-8') as handle:
    token = str((json.load(handle) or {}).get('token') or '').strip()
if not token:
    raise RuntimeError('SDK credential unavailable; refusing controller adoption')
request = urllib.request.Request(f'http://127.0.0.1:{port}/__aglit/deploy/restart-supervisor', data=b'{}', headers={'content-type': 'application/json', 'x-aglit-sdk-authorization': token}, method='POST')
with urllib.request.urlopen(request, timeout=180) as response:
    result = json.load(response)
if result.get('success') is not True:
    raise RuntimeError('Preserving controller adoption was not acknowledged')
print(json.dumps({'success': True}))
'''.encode('utf-8')
    supervisor_python(vm_name, [str(remote_port)], script, timeout=195)
    observed = (supervisor_status(vm_name, remote_port) or {}).get('supervisor') or {}
    if ((observed.get('process') or {}).get('pid') != before_pid
            or observed.get('activeGenerationId') != before_active):
        raise RuntimeError('Controller adoption changed original listener/runtime ownership; retain for inspection')
    return observed

def prepare_guest_controller_app(vm_name, app_path):
    # The stable Electron owner must never execute from a disposable serving generation.
    result = supervisor_python(vm_name, [
        '--deploy-root', deploy_root, '--prepare-controller-app', app_path,
    ], base64.b64decode(managed_macos_retention_script_b64), timeout=900)
    controller_app = json.loads(result.stdout.decode('utf-8'))['controllerAppPath']
    relative = os.path.relpath(controller_app, os.path.join(deploy_root, 'controllers')).split(os.sep)
    if (len(relative) != 2 or not re.fullmatch(r'[0-9a-f]{64}', relative[0])
            or relative[1] != 'Aglit AI.app' or not os.path.isabs(controller_app)):
        raise RuntimeError('Verified controller helper returned an invalid runtime path')
    return controller_app

def set_managed_supervisor_app_path(vm_name, app_path, updater_policy=None, auto_install_policy=None):
    updater_policy = os.environ['AGLIT_DISABLE_AUTO_UPDATER'] if updater_policy is None else updater_policy
    auto_install_policy = os.environ['AGLIT_AUTO_INSTALL_UPDATES'] if auto_install_policy is None else auto_install_policy
    if updater_policy not in ('0', '1') or auto_install_policy not in ('0', '1'):
        raise RuntimeError('Managed updater policies must be 0 or 1')
    app_path = prepare_guest_controller_app(vm_name, app_path)
    script = r'''
import os
import plistlib
import sys

app_path = os.path.normpath(sys.argv[1])
if sys.argv[2] not in ('0', '1') or sys.argv[3] not in ('0', '1'):
    raise RuntimeError('Managed updater policies must be 0 or 1')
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
environment['AGLIT_DISABLE_AUTO_UPDATER'] = sys.argv[2]
environment['AGLIT_AUTO_INSTALL_UPDATES'] = sys.argv[3]
# Bootstrap precedes controller logging. Use one owned controller trace destination,
# preserving an operator's explicit diagnostic destination across controller updates.
environment.setdefault('AGLIT_BOOTSTRAP_LOG_PATH', os.path.join(
    os.path.expanduser('~/Library/Logs/Aglit AI'),
    'managed-controller-bootstrap.log',
))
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
    supervisor_python(vm_name, [app_path, updater_policy, auto_install_policy], script, timeout=15)

def preserve_guest_private_workspaces(vm_name, guest, expected_active_id):
    data = json.loads(base64.b64decode(guest['runtimeDataBase64'], validate=True))
    own = [entry for entry in data.get('registry', [])
           if entry.get('deviceId') == guest['deviceId']]
    if data.get('version') != 1 or data.get('deviceId') != guest['deviceId'] or len(own) != 1:
        raise RuntimeError('Source-bound workspace authority is unavailable')
    authority = {
        'deviceId': guest['deviceId'],
        'deviceIdentity': own[0]['deviceIdentity'],
        'workspaces': [{key: entry.get(key) for key in
                        ('workspaceId', 'slug', 'primaryAssistantAgentId')}
                       for entry in own[0].get('workspaces', [])],
    }
    source = base64.b64decode(guest['privateWorkspacePreservationScriptBase64'], validate=True)
    if not source or len(source) > 65536:
        raise RuntimeError('Committed workspace preservation helper is unavailable')
    asar_reader = base64.b64decode(guest['privateWorkspaceAsarReaderScriptBase64'], validate=True)
    if not asar_reader or len(asar_reader) > 65536:
        raise RuntimeError('Committed closed ASAR reader is unavailable')
    preamble = ('AUTHORITY = ' + repr(authority) + '\nEXPECTED_ACTIVE_GENERATION_ID = '
                + repr(expected_active_id) + '\nASAR_INVENTORY_SOURCE = '
                + repr(asar_reader) + '\n').encode('utf-8')
    result = supervisor_python(vm_name, [], preamble + source, timeout=120)
    receipt = json.loads(result.stdout.decode('utf-8'))
    if receipt.get('success') is not True:
        raise RuntimeError('Private workspace preservation deferred; original references retained')
    print(json.dumps({'deployWorkspacePreservation': receipt}), flush=True)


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
owner_pid = current_process.get('pid')
if not isinstance(owner_pid, int) or owner_pid <= 0:
    raise RuntimeError('Supervisor has no verifiable process for updater policy')
policy = current_process.get('updaterPolicy')
if (current_supervisor.get('capabilities') or {}).get('warmUpdaterPolicyVersion') == 1:
    if (not isinstance(policy, dict) or set(policy) != {'checksEnabled', 'automaticInstall'}
            or type(policy['checksEnabled']) is not bool or type(policy['automaticInstall']) is not bool):
        raise RuntimeError('Running controller did not provide a closed updater policy')
    current_updater_policy = '0' if policy['checksEnabled'] else '1'
    current_auto_install_policy = '1' if policy['automaticInstall'] else '0'
else:
    owner_environment = subprocess.check_output(['ps', 'eww', '-p', str(owner_pid)], text=True, timeout=10)
    import re
    policy_match = re.search(r'(?:^|\s)AGLIT_DISABLE_AUTO_UPDATER=([^\s]*)', owner_environment)
    current_updater_policy = '1' if policy_match and policy_match.group(1) == '1' else '0'
    install_policy_match = re.search(r'(?:^|\s)AGLIT_AUTO_INSTALL_UPDATES=([^\s]*)', owner_environment)
    current_auto_install_policy = install_policy_match.group(1) if install_policy_match else '0'
    if current_auto_install_policy not in ('0', '1'):
        raise RuntimeError('Observed auto-install policy must be 0 or 1')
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
        'currentUpdaterPolicy': current_updater_policy,
        'currentAutoInstallPolicy': current_auto_install_policy,
        'currentProcessId': owner_pid,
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
    'currentUpdaterPolicy': current_updater_policy,
    'currentAutoInstallPolicy': current_auto_install_policy,
    'currentProcessId': owner_pid,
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
            '1',
        ],
        script,
        timeout=50,
    )
    return json.loads(result.stdout.decode('utf-8'))

def reload_managed_supervisor_launch_agent(vm_name, remote_port=49118, expected_idle_owner=None):
    before = (supervisor_status(vm_name, remote_port) or {}).get('supervisor') or {}
    before_pid = (before.get('process') or {}).get('pid')
    if expected_idle_owner is not None and (before_pid != expected_idle_owner or 'activeGenerationId' not in before or before['activeGenerationId'] is not None or not isinstance(before.get('sessionPins'),dict) or before['sessionPins'] or 'persistentPublisher' not in before or before['persistentPublisher'] is not None):
        raise RuntimeError('Idle bootstrap controller changed before reload; runtime preserved')
    script = r'''
import json
import os
import plistlib
import subprocess
import sys
import time

label = 'ai.aglit.desktop.managed'
domain = f'gui/{os.getuid()}'
plist = os.path.expanduser(f'~/Library/LaunchAgents/{label}.plist')
if not os.path.isfile(plist):
    raise RuntimeError('managed LaunchAgent plist is missing')
with open(plist, 'rb') as handle:
    payload = plistlib.load(handle)
expected_program = (payload.get('ProgramArguments') or [''])[0]
app_path = expected_program.split('/Contents/MacOS/', 1)[0]
build_path = os.path.join(app_path, 'Contents', 'Resources', 'app.asar.unpacked',
                          'dist-electron', 'desktop-app', 'build-info.json')
with open(build_path, 'r', encoding='utf-8') as handle:
    expected_fingerprint = json.load(handle).get('supervisorFingerprint')
if not expected_program or not expected_fingerprint:
    raise RuntimeError('managed LaunchAgent target has no supervisor identity')

loaded_program = lambda: next(
    (line.strip()[len('program = '):] for line in subprocess.run(
        ['launchctl', 'print', f'{domain}/{label}'],
        capture_output=True, text=True, timeout=15,
    ).stdout.splitlines() if line.strip().startswith('program = ')),
    None,
)

# The API may be unavailable during rollback. Capture the actual loaded owner
# before any replacement rather than dereferencing an absent status response.
loaded = subprocess.run(['launchctl', 'print', f'{domain}/{label}'],
                        capture_output=True, text=True, timeout=15)
loaded_pid = next((int(line.strip()[len('pid = '):]) for line in loaded.stdout.splitlines()
                   if line.strip().startswith('pid = ')), None)
api_before_pid = int(sys.argv[1]) or None
if not loaded_pid:
    raise RuntimeError('managed LaunchAgent has no verifiable loaded PID before replacement')
if api_before_pid and loaded_pid != api_before_pid:
    raise RuntimeError('managed API PID differs from the loaded LaunchAgent owner')

subprocess.run(['launchctl', 'bootout', f'{domain}/{label}'], check=False,
               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
for _ in range(10):
    if loaded_program() is None:
        break
    time.sleep(1)
if loaded_program() is not None:
    raise RuntimeError('old managed controller remained loaded after bootout')

last_error = ''
for attempt in range(1):
    # Bootstrap in the guest user's GUI domain. A root-first bootstrap can
    # report success while the old per-user executable remains loaded.
    result = subprocess.run(['launchctl', 'bootstrap', domain, plist],
                            capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        result = subprocess.run(['sudo', '-n', 'launchctl', 'bootstrap', domain, plist],
                                capture_output=True, text=True, timeout=20)
    if result.returncode == 0:
        break
    last_error = (result.stderr or '').strip()
    time.sleep(1)
else:
    raise RuntimeError(f'managed LaunchAgent bootstrap failed: {last_error}')
if loaded_program() != expected_program:
    raise RuntimeError('launchd loaded an executable different from the managed plist')
print(json.dumps({'expectedFingerprint': expected_fingerprint, 'beforePid': loaded_pid}))
'''.encode('utf-8')
    result = supervisor_python(vm_name, [str(before_pid or 0)], script, timeout=90)
    replacement = json.loads(result.stdout.decode('utf-8'))
    expected_fingerprint = replacement['expectedFingerprint']
    before_pid = replacement['beforePid']
    # Match the existing cold-controller handoff budget; retain the identity gates.
    deadline = time.time() + 180
    while time.time() < deadline:
        try:
            after = supervisor_status(vm_name, remote_port).get('supervisor') or {}
            process = after.get('process') or {}
            after_pid = process.get('pid')
            reported_fingerprint = (process.get('buildInfo') or {}).get('supervisorFingerprint')
            if after_pid and after_pid != before_pid and reported_fingerprint == expected_fingerprint:
                return after
        except Exception:
            pass
        time.sleep(2)
    raise RuntimeError('managed controller did not load the expected signed executable')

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
            allowed_fingerprints = (
                expected_fingerprint
                if isinstance(expected_fingerprint, (list, tuple, set))
                else [expected_fingerprint]
            )
            active_generation_id = supervisor.get('activeGenerationId')
            active = (supervisor.get('generations') or {}).get(active_generation_id) or {}
            health = active.get('lastHealth') or {}
            if (
                (active_generation_id == expected_active_id or (allow_generation_recovery and bool(active_generation_id)))
                and reported_fingerprint in allowed_fingerprints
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
        and int(capabilities.get('nativeControlPreparationVersion') or 0) >= 1
        and int(capabilities.get('retiredGenerationProfileRetentionVersion') or 0) >= 1
        and int(capabilities.get('verifiedGenerationRetirementVersion') or 0) >= 1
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

def assert_guest_idle_bootstrap(vm_name, remote_port, device_id, original):
    # Explicit single-guest maintenance only. Inspect ownership using native
    # non-forced reaping; retain the existing signed install/controller reload.
    script = r'''
import json, os, pathlib, re, sqlite3, stat, subprocess, sys, time, urllib.request
original, port, device_id = json.loads(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
base = pathlib.Path.home() / 'Library/Application Support/Aglit AI'
owner = original.get('process') or {}
owner_pid, owner_app = owner.get('pid'), owner.get('appPath')
if not isinstance(owner_pid, int) or isinstance(owner_pid, bool) or not isinstance(owner_app, str) or not re.fullmatch(r'/Applications/\.aglit-deploys/controllers/[a-f0-9]{64}/Aglit AI\.app', owner_app):
    raise RuntimeError('Immutable registered controller ownership required for bootstrap recovery')
if 'persistentPublisher' not in original or original['persistentPublisher'] is not None:
    raise RuntimeError('Persistent publisher ownership requires a warm handoff')
def read_owned(file, maximum=65536, private=False):
    file = pathlib.Path(file); before = file.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_uid != os.getuid() or before.st_mode & (0o077 if private else 0o022) or not 0 < before.st_size <= maximum or str(file.resolve()) != str(file):
        raise RuntimeError('Original bounded operator file custody required')
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        raw = os.read(fd, maximum+1); after = file.lstat(); held = os.fstat(fd)
        keys = ('st_dev','st_ino','st_size','st_mtime_ns','st_ctime_ns')
        if len(raw) != before.st_size or any(getattr(before,k) != getattr(after,k) or getattr(before,k) != getattr(held,k) for k in keys):
            raise RuntimeError('Original operator evidence changed')
        return raw
    finally: os.close(fd)
sdk = json.loads(read_owned(base / 'ipc/sdk-ipc.json', private=True))
def request(route, main_port=None, post=False):
    url = 'http://127.0.0.1:' + str(main_port or port) + route
    req = urllib.request.Request(url, headers={'x-aglit-sdk-authorization':sdk['token'],'content-type':'application/json'}, data=b'{}' if post else None)
    with urllib.request.urlopen(req, timeout=8) as response:
        raw=response.read(2097153)
        if len(raw)>2097152: raise RuntimeError('Native ownership response exceeds bound')
        return json.loads(raw)
def processes():
    raw=subprocess.check_output(['/bin/ps','-axo','pid=,ppid=,lstart=,comm='], timeout=5, env={**os.environ,'LC_ALL':'C'}).decode()
    rows={}
    for line in raw.splitlines():
        match=re.fullmatch(r'\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+)',line)
        if not match: raise RuntimeError('Native process identity unavailable')
        rows[int(match[1])] = (int(match[2]),match[3],match[4])
    if not rows or len(rows)>8192: raise RuntimeError('Native process inspection exceeds bound')
    return rows
def check_work(owner_ids):
    # This one-time bridge must not bypass generic pipeline parent custody,
    # including detached commands that are absent from the native child tree.
    if os.path.lexists(pathlib.Path.home()/'.aglit-ai/pipelines/device'):
        raise RuntimeError('Existing pipeline custody requires its ordinary guarded handoff')
    registry=base/'runtime/active-provider-invocations'
    records=list(registry.glob('*.json')) if registry.exists() else []
    if len(records)>512: raise RuntimeError('Provider ownership exceeds bound')
    for file in records:
        record=json.loads(read_owned(file))
        if record.get('status') in ('released','stopped','ended'): continue
        pid=record.get('pid')
        if not isinstance(pid,int) or isinstance(pid,bool) or pid<=0: raise RuntimeError('Provider ownership is unknown')
        try: os.kill(pid,0)
        except ProcessLookupError: continue
        raise RuntimeError('A provider retains native custody')
    database=base/'storage-v2.sqlite'; before=database.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_mode&0o022 or before.st_nlink!=1 or database.resolve()!=database:
        raise RuntimeError('Original task database custody required')
    connection=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True,timeout=1)
    try:
        connection.execute('PRAGMA query_only=ON'); started=time.monotonic()
        connection.set_progress_handler(lambda:int(time.monotonic()-started>3),10000)
        for owner_id in owner_ids:
            row=connection.execute("SELECT 1 FROM task_runtime_runs WHERE owner_id=? AND state IN ('starting','running') AND (lease_expires_at IS NULL OR lease_expires_at>?) LIMIT 1",(owner_id,int(time.time()*1000))).fetchone()
            if row: raise RuntimeError('A task retains native execution ownership')
        after=database.lstat()
        if (before.st_dev,before.st_ino)!=(after.st_dev,after.st_ino): raise RuntimeError('Task database ownership changed')
    finally: connection.close()
def proof(inventory, state):
    observed=inventory.get('generations')
    if not isinstance(observed,list) or len(observed)>100 or any(not isinstance(row,dict) or not isinstance(row.get('live'),bool) for row in observed) or inventory.get('liveRuntimeCount')!=sum(row['live'] for row in observed):
        raise RuntimeError('Complete bounded native inventory required')
    if not isinstance(state.get('generations'),dict) or len(state['generations'])>100:
        raise RuntimeError('Complete native ownership state required')
    if inventory.get('untrackedRuntimeCount')!=0: raise RuntimeError('Untracked native runtime retains custody')
    rows=processes(); roots={owner_pid:owner_app}; generations=[]
    for observed in inventory.get('generations',[]):
        if not observed.get('live'): continue
        generation=(state.get('generations') or {}).get(observed['id'])
        if not generation or generation.get('pid')!=observed.get('pid') or generation.get('promotedAt') or not re.fullmatch(r'gen-[a-z0-9]+-recovery',generation['id']) or generation.get('status') not in ('starting','ready'):
            raise RuntimeError('Only an unpromoted recovery bootstrap may use this maintenance path')
        app=generation.get('appPath','')
        if not re.fullmatch(r'/Applications/\.aglit-deploys/generations/[A-Za-z0-9_-]+/Aglit AI\.app',app) or str(pathlib.Path(app).resolve())!=app:
            raise RuntimeError('Immutable original bootstrap bundle required')
        roots[generation['pid']]=app; generations.append(generation)
    if len(generations)>2: raise RuntimeError('Bootstrap ownership exceeds native capacity')
    tree=set(roots)
    for _ in range(64):
        added={pid for pid,row in rows.items() if row[0] in tree}-tree
        if not added: break
        tree.update(added)
    if len(tree)>256: raise RuntimeError('Native controller child scope exceeds bound')
    for pid in tree:
        if pid not in rows: raise RuntimeError('Native process changed')
        executable=rows[pid][2]
        if pid in roots:
            if executable != roots[pid]+'/Contents/MacOS/Aglit AI': raise RuntimeError('Original native root changed')
            continue
        leaf=pathlib.Path(executable).name.lower()
        if executable=='/usr/bin/caffeinate': continue
        if not re.fullmatch(r'aglit ai helper(?: \([^)]*\))?|chrome_crashpad_handler|screen-capture-helper',leaf) or not any(executable.startswith(app+'/') for app in roots.values()):
            raise RuntimeError('Unknown native child retains custody (pid '+str(pid)+')')
    owner_ids=[g['id']+':'+str(g['pid']) for g in generations]
    check_work(owner_ids)
    for generation in generations:
        main=generation.get('mainPort')
        if not isinstance(main,int) or not 1024<=main<=65535: raise RuntimeError('Bootstrap work endpoint is unknown')
        drain=request('/system/deploy/drain-status',main_port=main)
        if drain.get('success') is not True or drain.get('generationId')!=generation['id'] or drain.get('activeProviderInvocations')!=0 or drain.get('unknownProviderLinkages')!=0 or drain.get('activeWebRtcSessions')!=0 or any(drain.get(key)!=[] for key in ('activeTaskRuns','providerTaskLinkages','activeProviderSessionIds','activeWebRtcSessionIds')):
            raise RuntimeError('Bootstrap retains work, connections or unknown linkages')
    after=processes()
    if any(after.get(pid)!=rows[pid] for pid in tree) or any(pid not in tree and row[0] in tree for pid,row in after.items()):
        raise RuntimeError('Native process scope changed during idle proof')
    check_work(owner_ids)
    return [g['id'] for g in generations]
deadline=time.monotonic()+600; last_report=0
while time.monotonic()<deadline:
    inventory=request('/__aglit/deploy/inventory')
    if inventory.get('deviceId')!=device_id or inventory.get('supervisorPid')!=owner_pid:
        raise RuntimeError('Original native device/controller changed; runtime preserved')
    if 'activeGenerationId' not in inventory or inventory['activeGenerationId'] is not None or inventory.get('untrackedRuntimeCount')!=0:
        raise RuntimeError('Serving or unknown native ownership requires the ordinary warm handoff')
    observed=request('/__aglit/deploy/reap',post=True)
    state=observed.get('supervisor') or {}
    if observed.get('success') is not True or 'activeGenerationId' not in inventory or 'activeGenerationId' not in state or not isinstance(state.get('sessionPins'),dict):
        raise RuntimeError('Authenticated native ownership snapshot is incomplete')
    if inventory['activeGenerationId'] is not None or state['activeGenerationId'] is not None or state['sessionPins']:
        raise RuntimeError('Serving or pinned work appeared; use the ordinary warm handoff')
    try:
        generations=proof(inventory,state)
        final=request('/__aglit/deploy/inventory')
        before=[(g['id'],g.get('pid')) for g in inventory.get('generations',[]) if g.get('live')]
        after=[(g['id'],g.get('pid')) for g in final.get('generations',[]) if g.get('live')]
        if 'activeGenerationId' not in final or final['activeGenerationId'] is not None or final.get('supervisorPid')!=owner_pid or final.get('untrackedRuntimeCount')!=0 or final.get('liveRuntimeCount')!=len(after) or before!=after:
            raise RuntimeError('Native owner changed before maintenance')
        if time.monotonic()>=deadline: raise RuntimeError('Bootstrap proof deadline elapsed')
        print(json.dumps({'idleBootstrapVerified':True,'controllerPid':owner_pid,'unpromotedGenerations':generations}),flush=True)
        break
    except (RuntimeError, OSError, ValueError, sqlite3.Error) as error:
        if time.monotonic()-last_report>=30:
            reason=str(error) if type(error) is RuntimeError else type(error).__name__
            print('Waiting for authenticated bootstrap idle-work proof: '+reason,flush=True);last_report=time.monotonic()
        time.sleep(3)
else: raise RuntimeError('Bootstrap idle-work proof unavailable; existing runtime preserved')
'''
    result = tart_python(vm_name, [json.dumps(original), str(remote_port), device_id], script.encode('utf-8'), timeout=660)
    return json.loads(result.stdout.decode('utf-8').strip().splitlines()[-1])


def assert_guest_cold_recovery_idle(vm_name, remote_port, device_id):
    status = (supervisor_status(vm_name, remote_port) or {}).get('supervisor')
    if not status or status.get('activeGenerationId') or status.get('sessionPins'):
        raise RuntimeError('Cold recovery requires authenticated idle controller status; runtime preserved')
    pids = [generation.get('pid') for generation in (status.get('generations') or {}).values()
            if isinstance(generation.get('pid'), int) and generation['pid'] > 0]
    script = r'''
import json, os, pathlib, sys

def alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

if any(alive(pid) for pid in json.loads(sys.argv[1])):
    raise RuntimeError('A generation is still live; defer cold recovery')
registry = pathlib.Path.home() / 'Library/Application Support/Aglit AI/runtime/active-provider-invocations'
if registry.exists():
    records = []
    for record in registry.glob('*.json'):
        records.append(record)
        if len(records) > 512:
            raise RuntimeError('Provider ownership exceeds the bounded idle check')
    for record in records:
        payload = json.loads(record.read_text())
        # Match native provider ownership: terminal history does not own a
        # later, unrelated process that reuses the recorded PID.
        if payload.get('status') in ('released', 'stopped', 'ended'):
            continue
        if alive(payload.get('pid')):
            raise RuntimeError('A provider is still live; defer cold recovery')
print('cold recovery idle check passed')
'''
    if recover_idle_bootstrap:
        return assert_guest_idle_bootstrap(vm_name, remote_port, device_id, status)
    tart_python(vm_name, [json.dumps(pids)], script.encode('utf-8'), timeout=20)


def recover_unhealthy_supervisor_with_staged_app(vm_name, stage_app, target_app, backup_app, remote_port, device_id):
    ownership = assert_guest_cold_recovery_idle(vm_name, remote_port, device_id)
    # The default requires no live generation. Explicit bootstrap maintenance
    # additionally proves immutable, unpromoted UI-only roots with no work.
    install_staged_app_for_supervised_promotion(vm_name, stage_app, target_app, backup_app)
    set_managed_supervisor_app_path(vm_name, target_app)
    if recover_idle_bootstrap:
        # Recheck after bundle work and before the existing native controller reload.
        confirmed = assert_guest_cold_recovery_idle(vm_name, remote_port, device_id)
        if confirmed['controllerPid'] != ownership['controllerPid']:
            raise RuntimeError('Native controller changed; preserve the serving owner')
    reload_managed_supervisor_launch_agent(vm_name, remote_port,
        expected_idle_owner=ownership['controllerPid'] if recover_idle_bootstrap else None)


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

def seed_remote_access_device(vm_name, device_id, device_name, require_two_factor, is_demo_computer):
    app_support_name = os.path.splitext(os.path.basename(target_app.rstrip('/')))[0]
    tart_python(
        vm_name,
        [app_support_name, device_id, device_name, '1' if require_two_factor else '0', '1' if is_demo_computer else '0'],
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

def ensure_guest_native_codex_permissions(vm_name):
    # These grants are installation prerequisites, including in fast deployments.
    # Native-only mode preserves Aglit's launch identity and unrelated dialogs.
    if not managed_macos_tcc_script_bytes:
        raise RuntimeError('Native Codex permission bootstrap helper is missing')
    result = tart_python(
        vm_name,
        ['--native-codex-only', '--grant-system-services',
         '--install-native-consent-helper-source', managed_macos_tcc_script_b64],
        managed_macos_tcc_script_bytes,
        timeout=480,
    )
    lines = result.stdout.decode('utf-8', errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'Native Codex permission bootstrap returned no result for {vm_name}')
    status = json.loads(lines[-1])
    if (status.get('success') is not True or status.get('mode') != 'native-codex-only'
            or status.get('systemGrants') != 6
            or status.get('nativeCodexClients') != ['com.openai.codex', 'com.openai.sky.CUAService']):
        raise RuntimeError(f'Native Codex desktop grants are incomplete for {vm_name}')
    print(f'  native Codex desktop permissions verified for {vm_name}: 6 system grants')

def verify_guest_chrome_extension(vm_name):
    # Native Codex uses the Store extension, not the retired unpacked Aglit bridge.
    # This gate proves installation/enablement; actual control still needs device acceptance.
    script = r'''
import json
import pathlib
extension_id = 'hehggadaopoacecdllhhajmbjkdcmajg'
import subprocess
import time
chrome_root = pathlib.Path.home() / 'Library/Application Support/Google/Chrome'
local_state_path = chrome_root / 'Local State'
local_state = json.loads(local_state_path.read_text()) if local_state_path.is_file() else {}
profile_name = (local_state.get('profile') or {}).get('last_used') or 'Default'
if not isinstance(profile_name, str) or '/' in profile_name or profile_name in ('.', '..'):
    raise RuntimeError('Invalid active Chrome profile')
profile = chrome_root / profile_name

def inspect_extension():
    settings = {}
    for name in ('Preferences', 'Secure Preferences'):
        path = profile / name
        if path.is_file():
            with path.open() as handle:
                settings.update(((json.load(handle).get('extensions') or {}).get('settings')) or {})
    installed = settings.get(extension_id) or {}
    manifest_root = profile / 'Extensions' / extension_id
    manifests = list(manifest_root.glob('*/manifest.json')) if manifest_root.is_dir() else []
    disabled = installed.get('disable_reasons') or []
    ready = bool(manifests) and bool(installed) and not disabled and installed.get('state', 1) == 1
    return ready, bool(manifests), disabled

ready, installed, disabled = inspect_extension()
if not ready:
    # Use Chrome's normal restart/session restoration path; never rewrite its secure preferences.
    # A missing installation launches Chrome so its mandatory Store policy can finish.
    command = ['/usr/bin/open', '-a', 'Google Chrome']
    if installed and disabled == [8192]:
        command.append('chrome://restart')
    subprocess.run(command, check=True, timeout=15)
    deadline = time.monotonic() + 55
    while time.monotonic() < deadline:
        try:
            ready, installed, disabled = inspect_extension()
            if ready:
                break
        except (OSError, ValueError):
            pass
        time.sleep(1)
print(json.dumps({'ready': ready, 'extensionId': extension_id, 'installed': installed,
                  'disabledReasons': disabled, 'controlAcceptanceRequired': True}))
'''
    result = tart_shell(vm_name, '/usr/bin/python3 -c ' + shlex.quote(script), timeout=85)
    lines = result.stdout.decode(errors='replace').strip().splitlines()
    if not lines:
        raise RuntimeError(f'Native Chrome verification returned no status for {vm_name}')
    status = json.loads(lines[-1])
    if status.get('ready') is not True:
        raise RuntimeError(f'Native Codex Chrome extension is not enabled in the existing profile on {vm_name}: {status}')
    print(f'  native Codex Chrome extension enabled for {vm_name}; actual control acceptance remains required')

def install_chrome_file_url_policy(vm_name):
    # Reuse the canonical bootstrap and retain its actual failure, rather than
    # silently skipping setup and failing later on a missing policy file.
    result = tart_shell(vm_name, '/bin/bash -s -- --native-codex-only',
                        input_bytes=managed_chrome_policy_script, timeout=30)
    print(result.stdout.decode(errors='replace').strip())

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
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
        refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical(
            vm_name, generation_app_path, target_app, backup_app
        )
        verify_guest_demo_isolation(vm_name, guest, target_app)
        set_managed_supervisor_app_path(vm_name, target_app)
        restart_supervisor(vm_name, port)
        verify_managed_supervisor_handoff(vm_name, port, generation_id, fingerprint)
    verify_guest_demo_isolation(vm_name, guest, target_app)


def prune_guest_demo_source_bundles(vm_name, guest):
    if guest.get('sourceAccess') != 'demo-only':
        return
    try:
        tart_python(vm_name, [
            '--deploy-root', deploy_root, '--apply', '--keep', '0', '--min-age-seconds', '60',
            '--demo-source-audit-base64', guest['demoIsolationScriptBase64'],
        ], base64.b64decode(managed_macos_retention_script_b64), timeout=600)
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
    tart_python(
        vm_name,
        [app_support_name],
        base64.b64decode(guest['runtimeDataSeedScriptBase64']),
        timeout=GUEST_METADATA_TIMEOUT_SECONDS,
        secret_env={'AGLIT_MANAGED_RUNTIME_DATA_B64': guest['runtimeDataBase64']},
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
    app_path = prepare_guest_controller_app(vm_name, app_path)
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
replayd_watchdog_script="$HOME/Library/Application Support/Aglit AI/managed-replayd-watchdog.py"
printf %s {q(managed_macos_replayd_watchdog_script_b64)} | /usr/bin/base64 -D > "$replayd_watchdog_script"
chmod 755 "$replayd_watchdog_script"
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
replayd_script="$HOME/Library/Application Support/Aglit AI/managed-replayd-watchdog.py"
if [ -f "$replayd_script" ]; then
  /usr/bin/python3 "$replayd_script" >> "$log_file" 2>&1
fi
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
AGLIT_DISABLE_AUTO_UPDATER={q(os.environ['AGLIT_DISABLE_AUTO_UPDATER'])} AGLIT_AUTO_INSTALL_UPDATES={q(os.environ['AGLIT_AUTO_INSTALL_UPDATES'])} AGLIT_MANAGED_APP_PATH={q(app_path)} AGLIT_MANAGED_DEVICE_ID={q(device_id)} AGLIT_MANAGED_DEVICE_NAME={q(device_name)} AGLIT_MANAGED_REQUIRE_TWO_FACTOR={q('1' if require_two_factor else '0')} AGLIT_EMAIL_TASK_TRIGGERS_ENABLED={q('1' if email_task_triggers_enabled else '0')} AGLIT_MANAGED_WORKSPACE_IDS={q(managed_workspace_ids_csv)} AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY="$AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY" AGLIT_CLOUDFLARE_TURN_KEY_ID="$AGLIT_CLOUDFLARE_TURN_KEY_ID" AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN="$AGLIT_CLOUDFLARE_TURN_KEY_API_TOKEN" AGLIT_CLOUDFLARE_TURN_TTL_SECONDS={q(os.environ.get('AGLIT_CLOUDFLARE_TURN_TTL_SECONDS', ''))} AGLIT_WEBRTC_MEDIA_FANOUT={q(os.environ.get('AGLIT_WEBRTC_MEDIA_FANOUT', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL', ''))} AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL={q(os.environ.get('AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL', ''))} AGLIT_PROXY_DUMMY_TOKEN={q(guest_model_proxy_env(vm_name)['AGLIT_PROXY_DUMMY_TOKEN'])} AGLIT_LOCAL_MODEL_PROXY_BASE_URL={q(guest_model_proxy_env(vm_name)['AGLIT_LOCAL_MODEL_PROXY_BASE_URL'])} AGLIT_MANAGED_PLIST_PATH="$plist_path" python3 - <<'AGLIT_MANAGED_PLIST_PY'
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
            os.path.expanduser('~/Projects/aglit-ai/packages/pipeline-app/data/managed-device-registry.json'),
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
        'AGLIT_DISABLE_AUTO_UPDATER': os.environ.get('AGLIT_DISABLE_AUTO_UPDATER', '0'),
        'AGLIT_AUTO_UPDATE_ON_FRESH_OPEN': os.environ.get('AGLIT_AUTO_UPDATE_ON_FRESH_OPEN', '0'),
        'AGLIT_AUTO_INSTALL_UPDATES': os.environ.get('AGLIT_AUTO_INSTALL_UPDATES', '1'),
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
        if not guest_target_app_exists(guest['vmName'], target_app):
            if delta_unpacked_runtime_only:
                raise RuntimeError(
                    'managed macOS runtime-only deploy requires an existing canonical app '
                    'baseline; refusing to build an unsafe full-bundle fallback from a runtime delta'
                )
            print('canonical app is missing before payload build; preparing full bundle fallback')
            delta_js_only = False
            break


def install_deploy_phase_timing():
    # Report phase boundaries without commands, arguments, credentials or user data.
    for name in ('build_http_payload', 'ensure_guest_managed_supervisor_preflight',
                 'ensure_guest_native_codex_permissions', 'verify_guest_chrome_extension',
                 'sync_host_app_to_guest', 'verify_staged_app_bundle', 'preserve_guest_private_workspaces',
                 'prepare_guest_controller_app',
                 'promote_supervised_generation', 'install_guest_managed_launch_agent'):
        operation = globals()[name]
        def timed(*args, _operation=operation, _phase=name, **kwargs):
            started = time.monotonic()
            print(json.dumps({'deployPhase': _phase, 'event': 'start',
                              'observedAtMs': int(time.time() * 1000)}), flush=True)
            outcome = 'failed'
            try:
                result = _operation(*args, **kwargs)
                outcome = 'completed'
                return result
            finally:
                print(json.dumps({'deployPhase': _phase, 'event': outcome,
                                  'observedAtMs': int(time.time() * 1000),
                                  'elapsedMs': int((time.monotonic() - started) * 1000)}), flush=True)
        globals()[name] = timed

install_deploy_phase_timing()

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


def install_fast_deploy_policy():
    """Stage/launch once. Readiness probes and maintenance do not gate delivery."""
    def skip_probe(*args, **kwargs):
        return None
    for name in ('ensure_guest_display_capture_ready', 'verify_guest_model_gateway',
                 'verify_guest_managed_capture_identity', 'ensure_guest_managed_permissions',
                 'wait_for_public_alias_health', 'assert_no_aglit_tcc_policy_rows'):
        globals()[name] = skip_probe
    def nonblocking(operation):
        def invoke(*args, **kwargs):
            try:
                return operation(*args, **kwargs)
            except Exception as error:
                print(f'post-deploy maintenance deferred: {operation.__name__}: {error}', flush=True)
                return None
        return invoke
    def record_routed(vm_name, slug, app_path, remote_port, expected_active_id):
        command = 'import base64; exec(compile(base64.b64decode(' + repr(managed_macos_retention_script_b64) + '), "<retention>", "exec"))'
        tart_shell(vm_name, 'python3 -c ' + q(command)
                   + ' --deploy-root ' + q(deploy_root) + ' --record-routed-app ' + q(app_path)
                   + ' --slug ' + q(slug) + ' --expected-active-id ' + q(expected_active_id)
                   + ' --supervisor-port ' + q(str(remote_port)), timeout=120)
    globals()['record_guest_current_generation'] = record_routed
    for name in ('record_guest_current_generation', 'prune_guest_demo_source_bundles',
                 'schedule_guest_deploy_cache_prune'):
        globals()[name] = nonblocking(globals()[name])
    # Controller adoption reads its state once; it does not poll health or recover.
    def inspect_handoff(vm_name, remote_port, *args, **kwargs):
        return supervisor_status(vm_name, remote_port)
    globals()['verify_managed_supervisor_handoff'] = inspect_handoff
    def controller_available(vm_name, remote_port, wait_seconds=None):
        status = supervisor_status(vm_name, remote_port)
        return bool(status and status.get('success') and status.get('supervisor'))
    globals()['supervisor_available'] = controller_available
    def app_exists(vm_name, target_app):
        result = tart_shell(vm_name, f'test -d {q(target_app)}', timeout=15, check=False)
        return result.returncode == 0
    globals()['guest_target_app_exists'] = app_exists

install_fast_deploy_policy()
print('Fast deploy: single launch attempt; native control prerequisites required; legacy readiness probes disabled; cleanup non-blocking.', flush=True)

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
        try:
            acquire_guest_deploy_lock(vm_name, slug, device_name)
            guest_lock_acquired = True
            active_guest_locks.add((vm_name, slug))
            verify_guest_model_gateway(vm_name)
            seed_remote_access_device(vm_name, device_id, device_name, require_two_factor, bool(guest.get('isDemoComputer')))
            if guest_target_app_exists(vm_name, target_app):
                verify_guest_demo_isolation(vm_name, guest, replacement_preflight=True)
            configure_guest_demo_model_provider(vm_name, guest)
            seed_guest_device_identity(vm_name, guest)
            seed_guest_managed_accounts(vm_name, guest)
            seed_guest_signing_keychain(vm_name, guest)
            seed_managed_trusted_apps(vm_name)
            install_chrome_file_url_policy(vm_name)
            ensure_guest_native_codex_permissions(vm_name)
            verify_guest_chrome_extension(vm_name)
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
            if target_exists and not supervisor_recovery_required and not skip_desktop_capture_ready_gate:
                ensure_guest_display_capture_ready(vm_name)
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
                                retained = base_supervisor.get('lastPromotedGeneration') or {}
                                retained_path = retained.get('appPath')
                                immutable_root = os.path.join(deploy_root, 'generations') + os.sep
                                if (isinstance(retained_path, str)
                                        and retained_path.startswith(immutable_root)
                                        and os.path.normpath(retained_path) == retained_path
                                        and os.path.basename(retained_path) == 'Aglit AI.app'):
                                    candidate_base_path = retained_path
                                    candidate_base_label = retained.get('id') or 'last promoted immutable app'
                                    missing_active_recovery_base = True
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
                if not delta_unpacked_runtime_only:
                    normalize_guest_staged_bundle(vm_name, stage_dir)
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
# Candidate file work must retain normal I/O; background throttling can exhaust staging deadlines.
/usr/sbin/taskpolicy -B -p $$ >/dev/null 2>&1 || true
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
                        vm_name, stage_app, target_app, backup_app, supervisor_port, device_id
                    )
                    supervised_canonical_replaced = True
                    missing_active_recovery_base = True
                    ensure_guest_managed_permissions(vm_name, supervisor_port)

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
                    if delta_unpacked_runtime_only and not sign_staged_app:
                        # The isolated signed candidate already passed verification. Recovery
                        # may clear active while it stages; the supervisor's promotion API
                        # supports first-active recovery and retains every readiness gate.
                        missing_active_recovery_base = True
                        print('active generation became unavailable during staging; requesting guarded first-active promotion')
                    else:
                        raise RuntimeError('managed supervisor has no active generation before promotion')
                if not active_before_handoff:
                    print('promoting the staged recovery candidate as the first active generation')
                candidate_app_path = target_app if supervised_canonical_replaced else stage_app
                if active_before_handoff:
                    preserve_guest_private_workspaces(vm_name, guest, active_before_handoff)
                pre_promotion_handoff = preflight_managed_supervisor_handoff(
                    vm_name, candidate_app_path, supervisor_port, active_before_handoff or ''
                )
                supervisor_fingerprint_changed = bool(pre_promotion_handoff.get('updateRequired'))
                previous_updater_policy = pre_promotion_handoff['currentUpdaterPolicy']
                previous_auto_install_policy = pre_promotion_handoff['currentAutoInstallPolicy']
                previous_supervisor_pid = pre_promotion_handoff['currentProcessId']
                updater_policy_changed = (previous_updater_policy != os.environ['AGLIT_DISABLE_AUTO_UPDATER']
                    or previous_auto_install_policy != os.environ['AGLIT_AUTO_INSTALL_UPDATES'])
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
                controller_adopted_before_promotion = False
                # Adopt compatible service code on the original native owner. Never reload
                # the listener or retire a generation before a new runtime is warm/serving.
                if supervisor_lacks_safe_promotion or supervisor_bundle_mismatch or supervisor_fingerprint_changed:
                    previous_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    if os.path.normpath(candidate_app_path) != os.path.normpath(target_app):
                        install_staged_app_for_supervised_promotion(
                            vm_name, candidate_app_path, target_app, backup_app
                        )
                        supervised_canonical_replaced = True
                    promotion_app_path = target_app
                    try:
                        restart_supervisor(vm_name, supervisor_port)
                        handoff_status = verify_managed_supervisor_handoff(
                            vm_name, supervisor_port, active_before_handoff, candidate_fingerprint
                        )
                        if (handoff_status.get('supervisor', {}).get('process') or {}).get('pid') != previous_supervisor_pid:
                            raise RuntimeError('Original controller listener owner changed during service adoption')
                    except Exception as handoff_error:
                        observed = (supervisor_status(vm_name, supervisor_port) or {}).get('supervisor') or {}
                        observed_process = observed.get('process') or {}
                        observed_fingerprint = (observed_process.get('buildInfo') or {}).get('supervisorFingerprint')
                        if (observed_process.get('pid') != previous_supervisor_pid
                                or observed_fingerprint != previous_fingerprint):
                            raise RuntimeError('Controller adoption outcome changed; retaining original owners/artifacts for inspection') from handoff_error
                        # The old service remains selected. Restore only canonical staged
                        # bytes; do not touch the LaunchAgent, its policy, or native owners.
                        restore_supervised_canonical_app(vm_name, target_app, backup_app)
                        raise RuntimeError('Compatible preserving controller adoption deferred; serving runtime retained') from handoff_error
                    if not supervisor_supports_safe_promotion(vm_name, supervisor_port, status=handoff_status):
                        raise RuntimeError('Adopted controller lacks the required safe-promotion contract')
                    supervisor_bootstrap_verified = True
                    controller_adopted_before_promotion = True
                if updater_policy_changed:
                    policy_status = (supervisor_status(vm_name, supervisor_port) or {}).get('supervisor') or {}
                    if (policy_status.get('capabilities') or {}).get('warmUpdaterPolicyVersion') != 1:
                        raise RuntimeError('Updater policy change deferred until preserving warm adoption is available')
                if supervisor_fingerprint_changed:
                    current_fingerprint = (pre_promotion_handoff.get('currentBuild') or {}).get('supervisorFingerprint')
                    candidate_fingerprint = (pre_promotion_handoff.get('candidateBuild') or {}).get('supervisorFingerprint')
                    print(
                        ('supervisor code changed; verified controller adoption before '
                         if controller_adopted_before_promotion else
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
                if (handoff['currentUpdaterPolicy'] != os.environ['AGLIT_DISABLE_AUTO_UPDATER']
                        or handoff['currentAutoInstallPolicy'] != os.environ['AGLIT_AUTO_INSTALL_UPDATES']):
                    raise RuntimeError('Warm serving candidate did not adopt the requested updater policy')
                set_managed_supervisor_app_path(vm_name, generation_app_path)
                if (handoff.get('updateRequired') and not allow_active_webrtc_promotion
                        and not supervisor_lacks_safe_promotion and not supervisor_bundle_mismatch
                        and not publisher_fingerprint_changed
                        and (handoff.get('currentBuild') or {}).get('publisherFingerprint')
                        and (handoff.get('currentBuild') or {}).get('publisherFingerprint')
                        == (handoff.get('candidateBuild') or {}).get('publisherFingerprint')):
                    if not supervisor_supports_safe_promotion(vm_name, supervisor_port):
                        raise RuntimeError('compatible controller lost its safe-promotion contract')
                    print('application generation is serving; compatible controller update remains deferred')
                elif handoff.get('updateRequired'):
                    raise RuntimeError('Application is serving; incompatible native controller update remains deferred without listener reload')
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
                record_guest_current_generation(
                    vm_name, slug, generation_app_path, supervisor_port, requested_generation_id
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
            if guest_lock_acquired:
                release_guest_deploy_lock(vm_name, slug)
                guest_lock_acquired = False
            schedule_guest_deploy_cache_prune(vm_name)
            raise SystemExit(f'guest deploy single attempt failed: {sanitized_deploy_failure(exc)}') from None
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

if [[ "$GUEST_TARGET_COUNT" != "0" ]]; then
  recovery_provision_code="$(cat "$ROOT_DIR/scripts/deploy/provision-managed-vm-recovery.py")"
  # Runtime promotion has already succeeded. Recovery scheduling is ancillary:
  # retain a visible warning without turning a serving release into a failure.
  if ! printf '%s' "$GUEST_TARGETS_B64" | node "$ROOT_DIR/scripts/deploy/vm-recovery-install-payload.cjs" \
    | run_host_shell "python3 -c $(shell_quote "$recovery_provision_code") $(shell_quote "$host_payload_app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node")"; then
    echo "Post-deploy host recovery provisioning deferred; serving release remains promoted." >&2
  fi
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
