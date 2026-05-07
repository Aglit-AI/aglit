#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/deploy-remote-windows-app.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

Deploy a packaged Windows Aglit AI build artifact to a managed Tailscale Windows host,
which then installs/restarts the app inside the rollout-enabled Hyper-V guest VM under that host.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --source-app <path>             Local packaged Windows resources dir, app.asar artifact, or runtime tar
                                  Default: release/win-unpacked/resources
  --host-staging-path <path>      Host-local staging path on the Windows host
                                  Default: C:\Users\<host-user>\app.asar.new
  --help                          Show this help

Environment:
  AGLIT_MANAGED_WINDOWS_PASSWORD  Optional Windows host SSH password for ssh/scp
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
REMOTE_INSTALL_SCRIPT="$ROOT_DIR/scripts/deploy/install-managed-windows-app.ps1"
REMOTE_HOST_RUNNER_SCRIPT="$ROOT_DIR/scripts/deploy/run-managed-windows-install-host.ps1"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="$ROOT_DIR/release/win-unpacked/resources"
HOST_STAGING_PATH=""
HOST_INSTALL_SCRIPT_PATH=""
HOST_RUNNER_SCRIPT_PATH=""
GUEST_USER="${AGLIT_MANAGED_WINDOWS_GUEST_USER:-aglit}"
GUEST_PASSWORD="${AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-REDACTED_GUEST_PASSWORD}"
UNPACKED_RUNTIME_ONLY=0
INSTALL_TIMEOUT_SECONDS="${AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS:-180}"
POLL_INTERVAL_SECONDS="${AGLIT_MANAGED_WINDOWS_INSTALL_POLL_SECONDS:-2}"
SSH_RETRY_COUNT="${AGLIT_MANAGED_WINDOWS_SSH_RETRY_COUNT:-5}"
SSH_RETRY_DELAY_SECONDS="${AGLIT_MANAGED_WINDOWS_SSH_RETRY_DELAY_SECONDS:-2}"
SKIP_ARTIFACT_UPLOAD="${AGLIT_MANAGED_WINDOWS_SKIP_ARTIFACT_UPLOAD:-0}"

to_scp_remote_path() {
  local windows_path="$1"
  if [[ "$windows_path" =~ ^([A-Za-z]):\\(.*)$ ]]; then
    local drive="${BASH_REMATCH[1]}"
    local rest="${BASH_REMATCH[2]}"
    rest="${rest//\\//}"
    printf '/%s:/%s' "$drive" "$rest"
    return 0
  fi
  printf '%s' "$windows_path"
}

powershell_single_quote() {
  local value="$1"
  local single_quote_replacement="''"
  value="${value//$'\r'/}"
  value="${value//$'\n'/}"
  value="${value//\'/$single_quote_replacement}"
  printf "'%s'" "$value"
}

run_with_retries() {
  local attempt=1
  local max_attempts="$SSH_RETRY_COUNT"
  local delay_seconds="$SSH_RETRY_DELAY_SECONDS"
  local status=0

  while true; do
    if "$@"; then
      return 0
    else
      status=$?
    fi
    if (( attempt >= max_attempts )); then
      return "$status"
    fi
    echo "Retrying command after failure (attempt ${attempt}/${max_attempts})..." >&2
    sleep "$delay_seconds"
    attempt=$((attempt + 1))
  done
}

run_ssh() {
  run_with_retries "${SSH_CMD[@]}" "$@"
}

run_scp() {
  run_with_retries "${SCP_CMD[@]}" "$@"
}

capture_ssh() {
  local tmp attempt max_attempts delay_seconds status
  tmp="$(mktemp)"
  attempt=1
  max_attempts="$SSH_RETRY_COUNT"
  delay_seconds="$SSH_RETRY_DELAY_SECONDS"
  while true; do
    if "${SSH_CMD[@]}" "$@" >"$tmp"; then
      cat "$tmp"
      rm -f "$tmp"
      return 0
    fi
    status=$?
    if (( attempt >= max_attempts )); then
      rm -f "$tmp"
      return "$status"
    fi
    echo "Retrying SSH capture after failure (attempt ${attempt}/${max_attempts})..." >&2
    sleep "$delay_seconds"
    attempt=$((attempt + 1))
  done
  rm -f "$tmp"
  return "$status"
}

windows_basename() {
  local windows_path="$1"
  local normalized="${windows_path//\\//}"
  basename "$normalized"
}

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
    --host-staging-path)
      HOST_STAGING_PATH="${2:-}"
      shift 2
      ;;
    --unpacked-runtime-only)
      UNPACKED_RUNTIME_ONLY=1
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
  exit 1
fi

if [[ -n "$HOST_ID" && -n "$TARGET_DEVICE_ID" ]]; then
  echo "Use either --host-id or --device-id, not both" >&2
  exit 1
fi

if [[ ! -f "$SOURCE_APP" && ! -d "$SOURCE_APP" ]]; then
  echo "Source app artifact or patch directory not found: $SOURCE_APP" >&2
  exit 1
fi

if [[ ! -f "$MANAGED_DEVICE_REGISTRY_PATH" ]]; then
  echo "Managed device registry not found: $MANAGED_DEVICE_REGISTRY_PATH" >&2
  exit 1
fi

if [[ ! -f "$REMOTE_INSTALL_SCRIPT" ]]; then
  echo "Managed Windows install helper not found: $REMOTE_INSTALL_SCRIPT" >&2
  exit 1
fi
if [[ ! -f "$REMOTE_HOST_RUNNER_SCRIPT" ]]; then
  echo "Managed Windows host runner not found: $REMOTE_HOST_RUNNER_SCRIPT" >&2
  exit 1
fi

resolved_host_json="$(
  node -e '
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const registryPath = process.argv[1];
const hostId = process.argv[2];
const deviceId = process.argv[3];
const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));

const normalizeString = value =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : "";
const derivePublicKeyFingerprint = publicKeyPem => {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(der).digest("hex");
};
const normalizePublicKeyPem = publicKeyPem =>
  crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "pem" }).toString();
const managedIdentityRoot = process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT?.trim()
  ? path.resolve(process.env.AGLIT_MANAGED_DEVICE_IDENTITY_ROOT.trim())
  : path.join(os.homedir(), ".aglit-ai", "managed-device-identities");

const host = hostId
  ? registry.find(entry => normalizeString(entry?.hostId) === hostId)
  : registry.find(entry =>
      Array.isArray(entry?.devices) &&
      entry.devices.some(device => normalizeString(device?.deviceId) === deviceId)
    );

if (!host) {
  console.error(hostId ? `Managed host not found: ${hostId}` : `Managed device not found: ${deviceId}`);
  process.exit(2);
}
if (host.platform !== "win") {
  console.error(`Managed host ${normalizeString(host.hostId) || normalizeString(host.deviceName)} is not a Windows host.`);
  process.exit(3);
}
if (host.desktopRollout?.enabled !== true) {
  console.error(`Managed host ${normalizeString(host.hostId) || normalizeString(host.deviceName)} is not enabled for desktop rollout.`);
  process.exit(4);
}
if (!/\.ts\.net$/i.test(normalizeString(host.endpoint))) {
  console.error(`Managed host must use a Tailscale endpoint. Received "${host.endpoint}".`);
  process.exit(5);
}

const device = (Array.isArray(host.devices) ? host.devices : []).find(entry => {
  if (!entry || entry.platform !== "win") return false;
  const rollout = entry.desktopRollout || {};
  return rollout.enabled === true && normalizeString(rollout.vmName).length > 0;
});
if (!device) {
  console.error(`Managed host ${normalizeString(host.hostId) || normalizeString(host.deviceName)} has no rollout-enabled Windows device.`);
  process.exit(6);
}

const identity = device?.deviceIdentity && typeof device.deviceIdentity === "object"
  ? device.deviceIdentity
  : null;
const publicKey = normalizeString(identity?.publicKey);
const publicKeyFingerprint = normalizeString(identity?.publicKeyFingerprint);
const privateKeyPath = normalizeString(device?.deviceId)
  ? path.join(managedIdentityRoot, normalizeString(device.deviceId), "app-rsa-key.pem")
  : "";
let privateKeyBase64 = "";
if (privateKeyPath && fs.existsSync(privateKeyPath)) {
  const privateKeyPem = fs.readFileSync(privateKeyPath, "utf8");
  const derivedPublicKey = crypto
    .createPublicKey(privateKeyPem)
    .export({ type: "spki", format: "pem" })
    .toString();
  const derivedFingerprint = derivePublicKeyFingerprint(derivedPublicKey);
  const registryPublicKeyFingerprint = publicKey
    ? derivePublicKeyFingerprint(publicKey)
    : "";
  const expectedFingerprint = publicKeyFingerprint || registryPublicKeyFingerprint;
  if (
    publicKeyFingerprint &&
    registryPublicKeyFingerprint &&
    publicKeyFingerprint !== registryPublicKeyFingerprint
  ) {
    console.error(
      `Managed device identity registry metadata mismatch for "${normalizeString(device.deviceId)}". ` +
        `Regenerate with scripts/deploy/seed-managed-device-identities.mjs.`
    );
    process.exit(7);
  }
  if (expectedFingerprint && expectedFingerprint !== derivedFingerprint) {
    console.error(
      `Managed device identity fingerprint mismatch for "${normalizeString(device.deviceId)}". ` +
        `Regenerate with scripts/deploy/seed-managed-device-identities.mjs.`
    );
    process.exit(8);
  }
  privateKeyBase64 = Buffer.from(privateKeyPem, "utf8").toString("base64");
} else if (publicKey || publicKeyFingerprint) {
  console.error(
    `Managed device "${normalizeString(device.deviceId)}" has registry deviceIdentity metadata ` +
      `but no local private key at ${privateKeyPath}.`
  );
  process.exit(9);
}

process.stdout.write(JSON.stringify({
  sshHost: `${host.user}@${host.endpoint}`,
  hostUser: normalizeString(host.user),
  hostId: normalizeString(host.hostId),
  hostName: normalizeString(host.deviceName),
  vmName: normalizeString(device.desktopRollout?.vmName),
  managedDeviceId: normalizeString(device.deviceId),
  managedDeviceName: normalizeString(device.deviceName),
  managedDevicePrivateKeyBase64: privateKeyBase64,
}));
' "$MANAGED_DEVICE_REGISTRY_PATH" "$HOST_ID" "$TARGET_DEVICE_ID"
)"

SSH_HOST="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.sshHost);'
)"
HOST_USER="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.hostUser);'
)"
VM_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.vmName);'
)"
MANAGED_DEVICE_ID="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDeviceId || "");'
)"
MANAGED_DEVICE_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDeviceName || "");'
)"
MANAGED_DEVICE_PRIVATE_KEY_BASE64="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDevicePrivateKeyBase64 || "");'
)"

if [[ -z "$HOST_STAGING_PATH" ]]; then
  if [[ "$UNPACKED_RUNTIME_ONLY" -eq 1 && -f "$SOURCE_APP" ]]; then
    HOST_STAGING_PATH="__REMOTE_HOME__\\managed-fast-runtime.tar"
  elif [[ -d "$SOURCE_APP" ]]; then
    HOST_STAGING_PATH="__REMOTE_HOME__\\managed-fast-resources"
  else
    HOST_STAGING_PATH="__REMOTE_HOME__\\app.asar.new"
  fi
fi

if [[ -z "$HOST_INSTALL_SCRIPT_PATH" ]]; then
  HOST_INSTALL_SCRIPT_PATH="__REMOTE_HOME__\\install-managed-windows-app.ps1"
fi
if [[ -z "$HOST_RUNNER_SCRIPT_PATH" ]]; then
  HOST_RUNNER_SCRIPT_PATH="__REMOTE_HOME__\\run-managed-windows-install-host.ps1"
fi

PASSWORD="${AGLIT_MANAGED_WINDOWS_PASSWORD:-${IRIS_PASSWORD:-}}"
SSH_ARGS=(-o StrictHostKeyChecking=no -o ConnectTimeout=8 -o NumberOfPasswordPrompts=1)
SSH_HOSTNAME="${SSH_HOST#*@}"
if ssh -G "$SSH_HOSTNAME" 2>/dev/null | grep -qi '^warnweakcrypto '; then
  SSH_ARGS+=(-o WarnWeakCrypto=no)
fi
if [[ -n "$PASSWORD" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required when AGLIT_MANAGED_WINDOWS_PASSWORD or IRIS_PASSWORD is set" >&2
    exit 1
  fi
  SSH_CMD=(sshpass -p "$PASSWORD" ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no -o KbdInteractiveAuthentication=no "${SSH_ARGS[@]}" "$SSH_HOST")
  SCP_CMD=(sshpass -p "$PASSWORD" scp -o PreferredAuthentications=password -o PubkeyAuthentication=no -o KbdInteractiveAuthentication=no "${SSH_ARGS[@]}")
else
  SSH_CMD=(ssh "${SSH_ARGS[@]}" "$SSH_HOST")
  SCP_CMD=(scp "${SSH_ARGS[@]}")
fi

REMOTE_HOME_WINDOWS="C:\\Users\\${HOST_USER}"
REMOTE_HOME_WINDOWS="${REMOTE_HOME_WINDOWS//$'\r'/}"
REMOTE_HOME_WINDOWS="${REMOTE_HOME_WINDOWS//$'\n'/}"
if [[ -z "$REMOTE_HOME_WINDOWS" ]]; then
  echo "Failed to resolve remote Windows home directory for ${SSH_HOST}" >&2
  exit 1
fi

HOST_STAGING_PATH="${HOST_STAGING_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_INSTALL_SCRIPT_PATH="${HOST_INSTALL_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_RUNNER_SCRIPT_PATH="${HOST_RUNNER_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"

HOST_STAGING_BASENAME="$(windows_basename "$HOST_STAGING_PATH")"
HOST_INSTALL_SCRIPT_BASENAME="$(windows_basename "$HOST_INSTALL_SCRIPT_PATH")"
HOST_RUNNER_SCRIPT_BASENAME="$(windows_basename "$HOST_RUNNER_SCRIPT_PATH")"
HOST_STAGING_SCP_PATH="$(to_scp_remote_path "$HOST_STAGING_PATH")"
HOST_INSTALL_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_INSTALL_SCRIPT_PATH")"
HOST_RUNNER_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_RUNNER_SCRIPT_PATH")"
HOST_CONFIG_PATH="${REMOTE_HOME_WINDOWS}\\managed-install-config.json"
HOST_CONFIG_SCP_PATH="$(to_scp_remote_path "$HOST_CONFIG_PATH")"
HOST_INSTALL_STDOUT_PATH="${REMOTE_HOME_WINDOWS}\\managed-install.stdout.log"
HOST_INSTALL_STDERR_PATH="${REMOTE_HOME_WINDOWS}\\managed-install.stderr.log"
HOST_INSTALL_EXIT_PATH="${REMOTE_HOME_WINDOWS}\\managed-install.exitcode"
LOCAL_CONFIG_PATH="$(mktemp)"
trap 'rm -f "$LOCAL_CONFIG_PATH"' EXIT
node -e '
const fs = require("fs");
const [
  outputPath,
  installScriptPath,
  vmName,
  hostSource,
  guestUser,
  guestPassword,
  managedDeviceId,
  managedDeviceName,
  managedDevicePrivateKeyBase64,
  stdoutPath,
  stderrPath,
  exitCodePath,
  unpackedRuntimeOnly,
] = process.argv.slice(1);
fs.writeFileSync(outputPath, JSON.stringify({
  installScriptPath,
  vmName,
  hostSource,
  guestUser,
  guestPassword,
  managedDeviceId,
  managedDeviceName,
  managedDevicePrivateKeyBase64,
  stdoutPath,
  stderrPath,
  exitCodePath,
  unpackedRuntimeOnly: unpackedRuntimeOnly === "1",
}, null, 2));
' "$LOCAL_CONFIG_PATH" "$HOST_INSTALL_SCRIPT_PATH" "$VM_NAME" "$HOST_STAGING_PATH" "$GUEST_USER" "$GUEST_PASSWORD" "$MANAGED_DEVICE_ID" "$MANAGED_DEVICE_NAME" "$MANAGED_DEVICE_PRIVATE_KEY_BASE64" "$HOST_INSTALL_STDOUT_PATH" "$HOST_INSTALL_STDERR_PATH" "$HOST_INSTALL_EXIT_PATH" "$UNPACKED_RUNTIME_ONLY"

echo "Resetting host staging paths on ${SSH_HOST}"
if [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
  run_ssh "powershell -NoProfile -Command \"\$paths = @('${HOST_INSTALL_SCRIPT_PATH//\\/\\\\}', '${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}', '${HOST_CONFIG_PATH//\\/\\\\}', '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}', '${HOST_INSTALL_STDERR_PATH//\\/\\\\}', '${HOST_INSTALL_EXIT_PATH//\\/\\\\}'); foreach (\$path in \$paths) { if (Test-Path -LiteralPath \$path) { Remove-Item -LiteralPath \$path -Recurse -Force } }\""
else
  run_ssh "powershell -NoProfile -Command \"\$paths = @('${HOST_STAGING_PATH//\\/\\\\}', '${HOST_INSTALL_SCRIPT_PATH//\\/\\\\}', '${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}', '${HOST_CONFIG_PATH//\\/\\\\}', '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}', '${HOST_INSTALL_STDERR_PATH//\\/\\\\}', '${HOST_INSTALL_EXIT_PATH//\\/\\\\}'); foreach (\$path in \$paths) { if (Test-Path -LiteralPath \$path) { Remove-Item -LiteralPath \$path -Recurse -Force } }\""
fi

echo "Ensuring host staging directories exist on ${SSH_HOST}"
run_ssh "powershell -NoProfile -Command \"\$dirs = @([System.IO.Path]::GetDirectoryName('${HOST_STAGING_PATH//\\/\\\\}'), [System.IO.Path]::GetDirectoryName('${HOST_INSTALL_SCRIPT_PATH//\\/\\\\}'), [System.IO.Path]::GetDirectoryName('${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}'), [System.IO.Path]::GetDirectoryName('${HOST_CONFIG_PATH//\\/\\\\}')); foreach (\$dir in \$dirs | Select-Object -Unique) { if (-not [string]::IsNullOrWhiteSpace(\$dir) -and -not (Test-Path -LiteralPath \$dir)) { New-Item -ItemType Directory -Path \$dir -Force | Out-Null } }\""

echo "Uploading Windows managed artifact to ${SSH_HOST}:${HOST_STAGING_PATH}"
if [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
  echo "Skipping Windows managed artifact upload; reusing ${HOST_STAGING_PATH}"
  run_ssh "powershell -NoProfile -Command \"if (-not (Test-Path -LiteralPath '${HOST_STAGING_PATH//\\/\\\\}')) { throw 'Missing reusable host artifact: ${HOST_STAGING_PATH//\\/\\\\}' }\""
else
  if [[ -d "$SOURCE_APP" ]]; then
    run_scp -r "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
  else
    run_scp "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
  fi
fi

echo "Uploading managed Windows install helper to ${SSH_HOST}:${HOST_INSTALL_SCRIPT_PATH}"
run_scp "$REMOTE_INSTALL_SCRIPT" "${SSH_HOST}:${HOST_INSTALL_SCRIPT_SCP_PATH}"
echo "Uploading managed Windows host runner to ${SSH_HOST}:${HOST_RUNNER_SCRIPT_PATH}"
run_scp "$REMOTE_HOST_RUNNER_SCRIPT" "${SSH_HOST}:${HOST_RUNNER_SCRIPT_SCP_PATH}"
echo "Uploading managed Windows install config to ${SSH_HOST}:${HOST_CONFIG_PATH}"
run_scp "$LOCAL_CONFIG_PATH" "${SSH_HOST}:${HOST_CONFIG_SCP_PATH}"

echo "Starting managed Windows install in VM ${VM_NAME} via host ${SSH_HOST}"
START_CMD="powershell -ExecutionPolicy Bypass -NoProfile -File \"${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}\" -ConfigPath \"${HOST_CONFIG_PATH//\\/\\\\}\""
if ! run_ssh "$START_CMD"; then
  echo "Managed Windows install failed on host ${SSH_HOST}" >&2
  run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Tail 200 }; if (Test-Path -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}') { Write-Host '--- STDERR ---'; Get-Content -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}' -Tail 200 }\"" >&2 || true
  exit 1
fi
INSTALL_EXIT_CODE="$(capture_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_EXIT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_EXIT_PATH//\\/\\\\}' -Raw } else { Write-Output 'missing' }\"" | tr -d '\r\n[:space:]')"
if [[ "$INSTALL_EXIT_CODE" != "0" ]]; then
  echo "Managed Windows install failed with exit code ${INSTALL_EXIT_CODE:-unknown}" >&2
  run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Tail 200 }; if (Test-Path -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}') { Write-Host '--- STDERR ---'; Get-Content -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}' -Tail 200 }\"" >&2 || true
  exit 1
fi

if [[ -n "$MANAGED_DEVICE_ID" ]]; then
  INSTALL_STDOUT_RAW="$(capture_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Raw }\"")"
  TUNNEL_URL="$(
    printf '%s' "$INSTALL_STDOUT_RAW" | node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8");
const start = raw.indexOf("{");
const end = raw.lastIndexOf("}");
if (start === -1 || end === -1 || end < start) {
  process.exit(0);
}
try {
  const parsed = JSON.parse(raw.slice(start, end + 1));
  const statusRaw = parsed.remoteUserAccessStatus;
  const status =
    typeof statusRaw === "string" && statusRaw.trim().startsWith("{")
      ? JSON.parse(statusRaw)
      : statusRaw;
  const tunnelUrl = status?.status?.tunnelUrl || status?.tunnelUrl || "";
  if (typeof tunnelUrl === "string") {
    process.stdout.write(tunnelUrl.trim());
  }
} catch {}
' 2>/dev/null
  )"
  if [[ -n "$TUNNEL_URL" ]]; then
    echo "Syncing managed device tunnel URL for ${MANAGED_DEVICE_ID}"
    node "$ROOT_DIR/packages/public-api/scripts/update-managed-device-tunnel.mjs" \
      --device-id "$MANAGED_DEVICE_ID" \
      --device-name "$MANAGED_DEVICE_NAME" \
      --tunnel-url "$TUNNEL_URL"
  fi
fi

echo "Managed Windows deploy finished via ${SSH_HOST}"
