#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/deploy-remote-linux-app.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

Deploy a packaged Linux Aglit AI AppImage, or a fast delta, to a managed QEMU guest.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --source-app <path>             Local packaged Linux AppImage
  --delta-archive <path>          Local fast delta tarball to apply to an existing guest AppDir
  --unpacked-runtime-only         Treat --delta-archive as a runtime delta; requires prior full install
  --host-app-path <path>          Host-local AppImage path to install from
                                  Default: <host-project-dir>/Apps/<source basename>
  --host-project-dir <path>       Managed Linux project directory on the host
                                  Default: ~/Projects/aglit-linux
  --guest-app-path <path>         Canonical AppImage path inside the Linux guest
                                  Default: /home/aglit/Apps/Aglit.AppImage
  --ssh-port <port>               Host-local SSH forward into the guest
                                  Default: 2222
  --skip-artifact-upload          Reuse an already-uploaded host AppImage path
  --allow-disruptive-cutover      Permit legacy Linux install path that restarts
                                  the managed app and Cloudflared tunnel
  --help                          Show this help

Environment:
  AGLIT_MANAGED_LINUX_SOURCE_APP      Fallback source AppImage path
  AGLIT_MANAGED_LINUX_HOST_APP_PATH   Fallback host-local AppImage path
  AGLIT_MANAGED_LINUX_PROJECT_DIR     Fallback host project directory
  AGLIT_MANAGED_LINUX_ALLOW_DISRUPTIVE_CUTOVER=1
                                      Permit legacy Linux app/tunnel restart
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="${AGLIT_MANAGED_LINUX_SOURCE_APP:-}"
DELTA_ARCHIVE="${AGLIT_MANAGED_LINUX_DELTA_ARCHIVE:-}"
HOST_APP_PATH_OVERRIDE="${AGLIT_MANAGED_LINUX_HOST_APP_PATH:-}"
HOST_PROJECT_DIR="${AGLIT_MANAGED_LINUX_PROJECT_DIR:-}"
GUEST_APP_PATH="${AGLIT_MANAGED_LINUX_GUEST_APP_PATH:-/home/aglit/Apps/Aglit.AppImage}"
SSH_PORT="${AGLIT_MANAGED_LINUX_SSH_PORT:-2222}"
SSH_CONNECT_TIMEOUT="${AGLIT_MANAGED_LINUX_SSH_CONNECT_TIMEOUT:-2}"
SSH_READY_ATTEMPTS="${AGLIT_MANAGED_LINUX_SSH_READY_ATTEMPTS:-60}"
HOST_GUEST_SSH_KEY_PATH="${AGLIT_MANAGED_LINUX_HOST_GUEST_SSH_KEY_PATH:-}"
INSTALL_RUNTIME_DEPS="${AGLIT_MANAGED_LINUX_INSTALL_RUNTIME_DEPS:-0}"
SKIP_ARTIFACT_UPLOAD=0
UNPACKED_RUNTIME_ONLY=0
ALLOW_DISRUPTIVE_CUTOVER="${AGLIT_MANAGED_LINUX_ALLOW_DISRUPTIVE_CUTOVER:-0}"
ACCESS_READY_ATTEMPTS="${AGLIT_MANAGED_LINUX_ACCESS_READY_ATTEMPTS:-12}"
ACCESS_READY_SLEEP_SECONDS="${AGLIT_MANAGED_LINUX_ACCESS_READY_SLEEP_SECONDS:-3}"
AGLIT_CHROME_EXTENSION_IDS="${AGLIT_CHROME_EXTENSION_IDS:-bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf}"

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
    --delta-archive)
      DELTA_ARCHIVE="${2:-}"
      shift 2
      ;;
    --unpacked-runtime-only)
      UNPACKED_RUNTIME_ONLY=1
      shift
      ;;
    --host-project-dir)
      HOST_PROJECT_DIR="${2:-}"
      shift 2
      ;;
    --host-app-path)
      HOST_APP_PATH_OVERRIDE="${2:-}"
      shift 2
      ;;
    --guest-app-path)
      GUEST_APP_PATH="${2:-}"
      shift 2
      ;;
    --ssh-port)
      SSH_PORT="${2:-}"
      shift 2
      ;;
    --skip-artifact-upload)
      SKIP_ARTIFACT_UPLOAD=1
      shift
      ;;
    --allow-disruptive-cutover)
      ALLOW_DISRUPTIVE_CUTOVER=1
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

if [[ "$UNPACKED_RUNTIME_ONLY" == "1" && -z "$DELTA_ARCHIVE" ]]; then
  echo "--unpacked-runtime-only requires --delta-archive." >&2
  exit 1
fi

if [[ -z "$SOURCE_APP" && -z "$DELTA_ARCHIVE" && ( "$SKIP_ARTIFACT_UPLOAD" != "1" || -z "$HOST_APP_PATH_OVERRIDE" ) ]]; then
  echo "Set --source-app/AGLIT_MANAGED_LINUX_SOURCE_APP for full install, --delta-archive for fast deploy, or --skip-artifact-upload with --host-app-path to reuse a host baseline." >&2
  exit 1
fi

if [[ -n "$SOURCE_APP" && "$SKIP_ARTIFACT_UPLOAD" != "1" && ! -f "$SOURCE_APP" ]]; then
  echo "Source AppImage not found: $SOURCE_APP" >&2
  exit 1
fi
if [[ -n "$DELTA_ARCHIVE" && ! -f "$DELTA_ARCHIVE" ]]; then
  echo "Delta archive not found: $DELTA_ARCHIVE" >&2
  exit 1
fi

if ! [[ "$SSH_PORT" =~ ^[0-9]+$ ]]; then
  echo "--ssh-port must be an integer" >&2
  exit 1
fi
if ! [[ "$SSH_CONNECT_TIMEOUT" =~ ^[0-9]+$ ]]; then
  echo "AGLIT_MANAGED_LINUX_SSH_CONNECT_TIMEOUT must be an integer" >&2
  exit 1
fi
if ! [[ "$SSH_READY_ATTEMPTS" =~ ^[0-9]+$ ]]; then
  echo "AGLIT_MANAGED_LINUX_SSH_READY_ATTEMPTS must be an integer" >&2
  exit 1
fi

if ! [[ "$ACCESS_READY_ATTEMPTS" =~ ^[0-9]+$ ]] || (( ACCESS_READY_ATTEMPTS < 1 )); then
  ACCESS_READY_ATTEMPTS=12
fi
if ! [[ "$ACCESS_READY_SLEEP_SECONDS" =~ ^[0-9]+$ ]] || (( ACCESS_READY_SLEEP_SECONDS < 1 )); then
  ACCESS_READY_SLEEP_SECONDS=3
fi
if [[ "$ALLOW_DISRUPTIVE_CUTOVER" != "1" ]]; then
  ALLOW_DISRUPTIVE_CUTOVER=0
fi

resolve_args=(resolve-linux --registry "$MANAGED_DEVICE_REGISTRY_PATH")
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
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(data.sshHost || "");
'
)"
MANAGED_DEVICE_ID="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(data.managedDeviceId || "");
'
)"
MANAGED_DEVICE_NAME="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(data.managedDeviceName || "");
'
)"
MANAGED_WORKSPACE_IDS="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(Array.isArray(data.managedWorkspaceIds) ? data.managedWorkspaceIds.filter(Boolean).join(",") : "");
'
)"
MANAGED_PRIVATE_KEY_B64="$(
  printf '%s' "$resolved_host_json" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
process.stdout.write(data.managedDevicePrivateKeyBase64 || "");
'
)"
MANAGED_ACCOUNT_PATH="$ROOT_DIR/packages/managed-devices/secrets/accounts/$MANAGED_DEVICE_ID/accounts.json"

if [[ -z "$SSH_HOST" || -z "$MANAGED_DEVICE_ID" ]]; then
  echo "Managed Linux registry resolution did not return sshHost and managedDeviceId." >&2
  exit 1
fi

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

run_host_shell() {
  local command="$1"
  ssh "$SSH_HOST" "$command"
}

upload_to_host_with_checksum() {
  local source_path="$1"
  local destination_path="$2"
  local destination_q
  destination_q="$(shell_quote "$destination_path")"

  if command -v rsync >/dev/null 2>&1; then
    rsync -a --partial \
      -e 'ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=8' \
      "$source_path" "${SSH_HOST}:${destination_path}"
  else
    scp -o ServerAliveInterval=15 -o ServerAliveCountMax=8 "$source_path" "${SSH_HOST}:${destination_path}"
  fi

  local local_checksum remote_checksum
  local_checksum="$(shasum -a 256 "$source_path" | cut -d ' ' -f 1)"
  remote_checksum="$(run_host_shell "shasum -a 256 $destination_q | cut -d ' ' -f 1")"
  if [[ "$local_checksum" != "$remote_checksum" ]]; then
    echo "Checksum mismatch after upload to ${SSH_HOST}:${destination_path}" >&2
    echo "local:  $local_checksum" >&2
    echo "remote: $remote_checksum" >&2
    exit 1
  fi
}

resolve_remote_home_path() {
  local raw_path="$1"
  local remote_home="$2"
  case "$raw_path" in
    "~")
      printf '%s' "$remote_home"
      ;;
    "~/"*)
      printf '%s/%s' "$remote_home" "${raw_path#~/}"
      ;;
    *)
      printf '%s' "$raw_path"
      ;;
  esac
}

extract_remote_access_ready() {
  node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(0);
const parse = value => {
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try { return JSON.parse(value); } catch {}
  }
  return value;
};
try {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) process.exit(0);
  const parsed = JSON.parse(raw.slice(start, end + 1));
  const status = parse(parsed.remoteUserAccessStatus ?? parsed);
  const enabled = status?.status?.enabled === true || status?.enabled === true;
  const tunnelUrl =
    status?.status?.tunnelUrl ??
    status?.tunnelUrl ??
    status?.status?.tunnelInfo?.url ??
    status?.tunnelInfo?.url ??
    status?.status?.publicUrl ??
    status?.publicUrl;
  if (enabled && typeof tunnelUrl === "string" && tunnelUrl.trim()) process.stdout.write("1");
} catch {}
' 2>/dev/null
}

REMOTE_HOME="$(run_host_shell 'printf %s "$HOME"')"
if [[ -z "$HOST_PROJECT_DIR" ]]; then
  HOST_PROJECT_DIR="${REMOTE_HOME%/}/Projects/aglit-linux"
fi
HOST_PROJECT_DIR="$(resolve_remote_home_path "$HOST_PROJECT_DIR" "$REMOTE_HOME")"
if [[ -z "$HOST_GUEST_SSH_KEY_PATH" ]]; then
  HOST_GUEST_SSH_KEY_PATH="${HOST_PROJECT_DIR%/}/keys/vm-host-ed25519"
else
  HOST_GUEST_SSH_KEY_PATH="$(resolve_remote_home_path "$HOST_GUEST_SSH_KEY_PATH" "$REMOTE_HOME")"
fi

capture_guest_remote_user_access_status() {
  local project_q ssh_port_q guest_key_q
  project_q="$(shell_quote "$HOST_PROJECT_DIR")"
  ssh_port_q="$(shell_quote "$SSH_PORT")"
  guest_key_q="$(shell_quote "$HOST_GUEST_SSH_KEY_PATH")"
  run_host_shell "
set -e
cd $project_q
guest_port=$ssh_port_q
guest_key=$guest_key_q
ssh -i \"\$guest_key\" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -p \"\$guest_port\" aglit@127.0.0.1 \
  'curl -fsS --max-time 10 http://127.0.0.1:49117/system/remote-user-access'
" 2>/dev/null || true
}

public_remote_access_health_ready() {
  local health_url="https://${MANAGED_DEVICE_ID}-api.aglit.ai/remote-access/api/health"
  local health_raw
  health_raw="$(curl -fsS --max-time 12 "$health_url" 2>/dev/null || true)"
  printf '%s' "$health_raw" | EXPECTED_DEVICE_ID="$MANAGED_DEVICE_ID" node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(1);
try {
  const parsed = JSON.parse(raw);
  const upstream =
    parsed && typeof parsed.upstreamHealth === "object" && parsed.upstreamHealth
      ? parsed.upstreamHealth
      : parsed;
  const runtime =
    upstream && typeof upstream.runtime === "object"
      ? upstream.runtime
      : parsed && typeof parsed.runtime === "object"
        ? parsed.runtime
        : null;
  const generationHealth =
    parsed && typeof parsed.generationHealth === "object" ? parsed.generationHealth : null;
  const supervisorHealth =
    parsed?.status === "ok" &&
    parsed?.server === "deploy-supervisor" &&
    generationHealth?.remoteOk === true;
  const directHealth =
    parsed?.server !== "deploy-supervisor" &&
    parsed?.status === "ok" &&
    (upstream?.status === undefined || upstream.status === "ok");
  const expectedDeviceId = process.env.EXPECTED_DEVICE_ID || "";
  const reportedDeviceId = typeof runtime?.deviceId === "string" ? runtime.deviceId : "";
  const deviceOk = !reportedDeviceId || !expectedDeviceId || reportedDeviceId === expectedDeviceId;
  if (deviceOk && (supervisorHealth || directHealth)) process.exit(0);
} catch {}
process.exit(1);
' >/dev/null 2>&1
}

if [[ "$ALLOW_DISRUPTIVE_CUTOVER" != "1" ]]; then
  alias_state="not ready"
  if public_remote_access_health_ready; then
    alias_state="healthy"
  fi
  cat >&2 <<EOF
Managed Linux public alias is currently ${alias_state} for ${MANAGED_DEVICE_ID}.
Refusing legacy Linux deploy because scripts/vm/linux/install-managed-app.sh restarts
the managed app and Cloudflared tunnel instead of promoting a staged generation.
Use --allow-disruptive-cutover or AGLIT_MANAGED_LINUX_ALLOW_DISRUPTIVE_CUTOVER=1
only for an intentional bootstrap/maintenance window.
EOF
  exit 1
fi

guest_cloudflared_ready() {
  local project_q ssh_port_q guest_key_q
  project_q="$(shell_quote "$HOST_PROJECT_DIR")"
  ssh_port_q="$(shell_quote "$SSH_PORT")"
  guest_key_q="$(shell_quote "$HOST_GUEST_SSH_KEY_PATH")"
  run_host_shell "
set -e
cd $project_q
guest_port=$ssh_port_q
guest_key=$guest_key_q
ssh -i \"\$guest_key\" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -p \"\$guest_port\" aglit@127.0.0.1 \
  'pgrep -x cloudflared >/dev/null'
" >/dev/null 2>&1
}

wait_for_remote_access_enabled() {
  local attempt=1
  local status_raw=""
  local is_ready=""

  while (( attempt <= ACCESS_READY_ATTEMPTS )); do
    status_raw="$(capture_guest_remote_user_access_status)"
    is_ready="$(printf '%s' "$status_raw" | extract_remote_access_ready)"
    if [[ "$is_ready" == "1" ]] && guest_cloudflared_ready && public_remote_access_health_ready; then
      return 0
    fi
    sleep "$ACCESS_READY_SLEEP_SECONDS"
    attempt=$((attempt + 1))
  done

  return 1
}

echo "Deploy host: $SSH_HOST"
echo "Device: ${MANAGED_DEVICE_NAME} [${MANAGED_DEVICE_ID}]"
echo "Host project dir: $HOST_PROJECT_DIR"
echo "Guest app path: $GUEST_APP_PATH"
echo "Host guest SSH key: $HOST_GUEST_SSH_KEY_PATH"

host_project_q="$(shell_quote "$HOST_PROJECT_DIR")"
default_host_app_dir="${HOST_PROJECT_DIR%/}/Apps"
host_app_basename="${SOURCE_APP:+$(basename "$SOURCE_APP")}"
host_app_path="${HOST_APP_PATH_OVERRIDE:-$default_host_app_dir/${host_app_basename:-Aglit.AppImage}}"
host_app_path="$(resolve_remote_home_path "$host_app_path" "$REMOTE_HOME")"
host_app_dir="$(dirname "$host_app_path")"
host_app_dir_q="$(shell_quote "$host_app_dir")"
host_app_path_q="$(shell_quote "$host_app_path")"
host_delta_path="${HOST_PROJECT_DIR%/}/artifacts/managed-linux-delta.tar"
host_delta_path_q="$(shell_quote "$host_delta_path")"
host_delta_dir_q="$(shell_quote "$(dirname "$host_delta_path")")"
host_identity_dir="${HOST_PROJECT_DIR%/}/artifacts/managed-device-identity"
host_identity_path="$host_identity_dir/app-rsa-key.pem"
host_identity_dir_q="$(shell_quote "$host_identity_dir")"
host_identity_path_q="$(shell_quote "$host_identity_path")"
host_guest_key_path_q="$(shell_quote "$HOST_GUEST_SSH_KEY_PATH")"
host_guest_key_dir_q="$(shell_quote "$(dirname "$HOST_GUEST_SSH_KEY_PATH")")"

echo "Syncing Linux VM helper scripts to host..."
COPYFILE_DISABLE=1 tar -C "$ROOT_DIR" -cf - scripts/vm/linux | run_host_shell "
set -e
mkdir -p $host_project_q
tar -C $host_project_q -xf -
chmod +x $host_project_q/scripts/vm/linux/*.sh 2>/dev/null || true
mkdir -p bin artifacts
{
  printf '%s\n' '#!/usr/bin/env bash'
  printf '%s\n' 'set -euo pipefail'
  printf '%s\n' 'export AGLIT_LINUX_HOME="$HOST_PROJECT_DIR"'
  printf '%s\n' 'export AGLIT_REPO_ROOT="$HOST_PROJECT_DIR"'
  printf '%s\n' 'export ARTIFACT_DIR="$HOST_PROJECT_DIR/artifacts"'
  printf '%s\n' 'export QEMU_BIN="${QEMU_BIN:-/opt/homebrew/bin/qemu-system-aarch64}"'
  printf '%s\n' 'export SSH_PORT="${SSH_PORT:-$SSH_PORT}"'
  printf '%s\n' 'export VNC_PORT="${VNC_PORT:-}"'
  printf '%s\n' 'export MEMORY_MB="${MEMORY_MB:-12288}"'
  printf '%s\n' 'export SMP="${SMP:-4}"'
  printf '%s\n' 'exec "$HOST_PROJECT_DIR/scripts/vm/linux/run-vm.sh" "\$@"'
} > bin/run-vm
chmod +x bin/run-vm
"

echo "Ensuring host-to-guest Linux SSH key exists..."
run_host_shell "
set -e
umask 077
mkdir -p $host_guest_key_dir_q
if [ ! -f $host_guest_key_path_q ]; then
  ssh-keygen -t ed25519 -N '' -f $host_guest_key_path_q -C 'aglit-linux-host-guest' >/dev/null
fi
chmod 600 $host_guest_key_path_q
"

if [[ -n "$DELTA_ARCHIVE" ]]; then
  echo "Uploading Linux fast delta to ${SSH_HOST}:${host_delta_path}"
  run_host_shell "mkdir -p $host_delta_dir_q"
  upload_to_host_with_checksum "$DELTA_ARCHIVE" "$host_delta_path"
elif [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
  echo "Skipping Linux AppImage upload; reusing $host_app_path"
  run_host_shell "test -f $host_app_path_q"
else
  echo "Uploading Linux AppImage to ${SSH_HOST}:${host_app_path}"
  run_host_shell "mkdir -p $host_app_dir_q"
  upload_to_host_with_checksum "$SOURCE_APP" "$host_app_path"
fi

if [[ -z "$DELTA_ARCHIVE" ]]; then
  run_host_shell "
set -e
artifact_type=\"\$(file $host_app_path_q 2>/dev/null || true)\"
case \"\$artifact_type\" in
  *'ARM aarch64'*|*'aarch64'*)
    ;;
  *)
    echo \"Managed Linux AppImage must be ARM64/aarch64 for this guest, got: \$artifact_type\" >&2
    exit 1
    ;;
esac
"
fi

if [[ -n "$MANAGED_PRIVATE_KEY_B64" ]]; then
  echo "Installing managed device identity on host for guest launch..."
  printf '%s' "$MANAGED_PRIVATE_KEY_B64" | run_host_shell "
set -e
umask 077
mkdir -p $host_identity_dir_q
python3 -c 'import base64,sys; sys.stdout.buffer.write(base64.b64decode(sys.stdin.read()))' > $host_identity_path_q
chmod 600 $host_identity_path_q
"
fi

echo "Ensuring Linux VM is running..."
run_host_shell "
set -e
cd $host_project_q
artifact_dir=\"\$(cd artifacts 2>/dev/null && pwd -P || printf '%s/artifacts' \"\$(pwd -P)\")\"
disk_path=\"\$artifact_dir/aglit-linux.qcow2\"
mkdir -p artifacts
if [ ! -f artifacts/aglit-linux.qcow2 ] || [ ! -f artifacts/seed.iso ]; then
  echo 'Linux VM baseline artifacts are missing; run scripts/deploy/bootstrap-remote-linux-vm.sh before deploy.' >&2
  exit 1
fi
ssh_ready() {
  ssh -i $host_guest_key_path_q \
    -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' \
    -o ConnectionAttempts=1 \
    -p '$SSH_PORT' \
    aglit@127.0.0.1 'echo vm-ready' >/dev/null 2>&1
}
if ssh_ready; then
  expected_vm_pids=\"\$(pgrep -f 'qemu-system.*aglit-linux.qcow2' || true)\"
  if [ -n \"\$expected_vm_pids\" ]; then
    exit 0
  fi
  echo \"Linux guest SSH is reachable, but QEMU is not using expected disk \$disk_path; restarting VM...\" >&2
  pkill -f 'qemu-system.*aglit-linux.qcow2' 2>/dev/null || true
  sleep 5
fi
existing_vm_pids=\"\$(pgrep -f 'qemu-system.*aglit-linux.qcow2' || true)\"
if [ -n \"\$existing_vm_pids\" ]; then
  echo \"Linux VM process exists but SSH is not ready; restarting VM...\" >&2
  kill \$existing_vm_pids 2>/dev/null || true
  sleep 5
fi
if [ -x bin/run-vm ]; then
  nohup bin/run-vm > artifacts/run-vm.log 2>&1 &
else
  nohup env ARTIFACT_DIR=\"\$(pwd)/artifacts\" SSH_PORT='$SSH_PORT' VNC_PORT=\"\${VNC_PORT-}\" QEMU_ENABLE_GPU=\"\${QEMU_ENABLE_GPU:-1}\" scripts/vm/linux/run-vm.sh > artifacts/run-vm.log 2>&1 &
fi
for _ in \$(seq 1 '$SSH_READY_ATTEMPTS'); do
  if ssh_ready; then
    exit 0
  fi
  sleep 2
done
echo 'Linux VM SSH did not become ready.' >&2
tail -80 artifacts/run-vm.log >&2 || true
exit 1
"

if [[ -f "$MANAGED_ACCOUNT_PATH" ]]; then
  echo "Copying managed account credentials into the guest runtime profile..."
  host_managed_account_path="${HOST_PROJECT_DIR%/}/artifacts/managed-account-${MANAGED_DEVICE_ID}.json"
  host_managed_account_path_q="$(shell_quote "$host_managed_account_path")"
  managed_account_guest_dir_q="$(shell_quote "/home/aglit/.config/Aglit AI/managed-accounts/$MANAGED_DEVICE_ID")"
  managed_account_guest_file_q="$(shell_quote "/home/aglit/.config/Aglit AI/managed-accounts/$MANAGED_DEVICE_ID/accounts.json")"
  run_host_shell "mkdir -p $host_delta_dir_q"
  upload_to_host_with_checksum "$MANAGED_ACCOUNT_PATH" "$host_managed_account_path"
  run_host_shell "
set -e
ssh -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -p '$SSH_PORT' aglit@127.0.0.1 \"mkdir -p $managed_account_guest_dir_q\"
scp -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -P '$SSH_PORT' $host_managed_account_path_q aglit@127.0.0.1:$managed_account_guest_file_q
ssh -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -p '$SSH_PORT' aglit@127.0.0.1 \"chmod 600 $managed_account_guest_file_q\"
rm -f $host_managed_account_path_q
"
fi

if [[ -n "$MANAGED_PRIVATE_KEY_B64" ]]; then
  echo "Installing managed Linux Codex proxy wrapper inside guest..."
  codex_setup_tar="${HOST_PROJECT_DIR%/}/artifacts/aglit-codex-proxy-setup.tar"
  codex_setup_tar_q="$(shell_quote "$codex_setup_tar")"
  managed_private_key_b64_q="$(shell_quote "$MANAGED_PRIVATE_KEY_B64")"
  managed_device_id_q="$(shell_quote "$MANAGED_DEVICE_ID")"
  managed_device_name_q="$(shell_quote "$MANAGED_DEVICE_NAME")"
  managed_device_name_b64_q="$(shell_quote "$(printf '%s' "$MANAGED_DEVICE_NAME" | base64 | tr -d '\n')")"
  managed_workspace_ids_q="$(shell_quote "$MANAGED_WORKSPACE_IDS")"
  COPYFILE_DISABLE=1 tar -C "$ROOT_DIR" -cf - \
    scripts/install/install-codex-proxy-wrapper.sh \
    scripts/tools/codex-proxy-wrapper.zsh \
    scripts/tools/aglit-codex-signed-proxy.js \
    packages/model-proxy-service/package.json | run_host_shell "
set -e
mkdir -p $host_delta_dir_q
cat > $codex_setup_tar_q
"
  run_host_shell "
set -e
cd $host_project_q
scp -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -P '$SSH_PORT' $codex_setup_tar_q aglit@127.0.0.1:/tmp/aglit-codex-proxy-setup.tar
ssh -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 -p '$SSH_PORT' aglit@127.0.0.1 \
  AGLIT_MANAGED_CODEX_DEVICE_ID=$managed_device_id_q \
  AGLIT_MANAGED_CODEX_DEVICE_NAME_B64=$managed_device_name_b64_q \
  AGLIT_MANAGED_CODEX_WORKSPACE_IDS=$managed_workspace_ids_q \
  AGLIT_MANAGED_CODEX_PRIVATE_KEY_B64=$managed_private_key_b64_q \
  bash <<'EOF'
set -euo pipefail
AGLIT_MANAGED_CODEX_DEVICE_NAME=\"\$(printf '%s' \"\$AGLIT_MANAGED_CODEX_DEVICE_NAME_B64\" | base64 -d)\"
setup_root=\"\$HOME/.aglit-ai/codex-proxy-setup\"
env_file=\"\$HOME/.aglit-ai/codex-proxy-managed.env\"
workspace_id=\"\${AGLIT_MANAGED_CODEX_WORKSPACE_IDS%%,*}\"
rm -rf \"\$setup_root\"
mkdir -p \"\$setup_root\" \"\$HOME/.aglit-ai\"
tar -C \"\$setup_root\" -xf /tmp/aglit-codex-proxy-setup.tar
cat >\"\$env_file\" <<ENV
AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=\$AGLIT_MANAGED_CODEX_PRIVATE_KEY_B64
MODEL_WORKER_BASE_URL=https://models.aglit.ai
AGLIT_MANAGED_DEVICE_ID=\$AGLIT_MANAGED_CODEX_DEVICE_ID
AGLIT_REMOTE_ACCESS_DEVICE_ID=\$AGLIT_MANAGED_CODEX_DEVICE_ID
AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID=\$AGLIT_MANAGED_CODEX_DEVICE_ID
AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST=\$(hostname)
AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL=managed-codex@aglit.ai
AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID=aglit.ai
AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER=business
AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID=\$workspace_id
ENV
chmod 600 \"\$env_file\"
AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=\"\$env_file\" \"\$setup_root/scripts/install/install-codex-proxy-wrapper.sh\"
EOF
"
fi

echo "Installing and launching managed Linux app inside guest..."
managed_device_name_q="$(shell_quote "$MANAGED_DEVICE_NAME")"
managed_device_id_q="$(shell_quote "$MANAGED_DEVICE_ID")"
managed_workspace_ids_q="$(shell_quote "$MANAGED_WORKSPACE_IDS")"
guest_app_path_q="$(shell_quote "$GUEST_APP_PATH")"
install_runtime_deps_q="$(shell_quote "$INSTALL_RUNTIME_DEPS")"
ssh_port_q="$(shell_quote "$SSH_PORT")"
delta_mode_q="$(shell_quote "$UNPACKED_RUNTIME_ONLY")"
chrome_extension_ids_q="$(shell_quote "$AGLIT_CHROME_EXTENSION_IDS")"
run_host_shell "
set -e
cd $host_project_q
env \
  AGLIT_LINUX_APP_PATH=$([[ -n "$DELTA_ARCHIVE" ]] && printf "''" || printf "%s" "$host_app_path_q") \
  AGLIT_LINUX_DELTA_ARCHIVE=$([[ -n "$DELTA_ARCHIVE" ]] && printf "%s" "$host_delta_path_q" || printf "''") \
  AGLIT_LINUX_UNPACKED_RUNTIME_ONLY=$delta_mode_q \
  REMOTE_APP_PATH=$guest_app_path_q \
  AGLIT_MANAGED_DEVICE_ID=$managed_device_id_q \
  AGLIT_MANAGED_DEVICE_NAME=$managed_device_name_q \
  AGLIT_MANAGED_WORKSPACE_IDS=$managed_workspace_ids_q \
  AGLIT_MANAGED_PRIVATE_KEY_PATH=$host_identity_path_q \
  AGLIT_LINUX_GUEST_SSH_KEY_PATH=$host_guest_key_path_q \
  AGLIT_LINUX_INSTALL_RUNTIME_DEPS=$install_runtime_deps_q \
  AGLIT_LINUX_ENSURE_CHROMIUM_EXTENSION=1 \
  AGLIT_LINUX_REQUIRE_CHROMIUM_EXTENSION=1 \
  AGLIT_CHROME_EXTENSION_IDS=$chrome_extension_ids_q \
  AGLIT_LINUX_WAIT_FOR_HEALTH=1 \
  SSH_PORT=$ssh_port_q \
  scripts/vm/linux/install-managed-app.sh
"

echo "Waiting for managed Linux Anywhere Access to become ready and publicly reachable..."
if ! wait_for_remote_access_enabled; then
  echo "Managed Linux guest did not expose publicly reachable Anywhere Access for ${MANAGED_DEVICE_ID}" >&2
  exit 1
fi

echo "Ensuring Linux managed watchdog is running..."
run_host_shell "
set -e
cd $host_project_q
chmod +x scripts/vm/linux/managed-watchdog.sh scripts/vm/linux/run-vm.sh 2>/dev/null || true
if [ -x bin/watchdog ]; then
  chmod +x bin/watchdog 2>/dev/null || true
fi
preset_file=\"\${AGLIT_LINUX_PRESET_FILE:-\$HOME/Projects/aglit-linux/presets/demo-linux.env}\"
if [ -f \"\$preset_file\" ]; then
  python3 - \"\$preset_file\" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
text = path.read_text()
updated = text.replace('export QEMU_ENABLE_GPU=\"0\"', 'export QEMU_ENABLE_GPU=\"1\"')
updated = updated.replace('export QEMU_HIGHMEM=\"off\"', 'export QEMU_HIGHMEM=\"on\"')
updated = updated.replace('export MEMORY_MB=\"3072\"', 'export MEMORY_MB=\"12288\"')
updated = updated.replace('export SMP=\"1\"', 'export SMP=\"4\"')
updated = updated.replace('export SMP=\"2\"', 'export SMP=\"4\"')
if updated != text:
    path.write_text(updated)
PY
fi
pids=\"\$(pgrep -f '(^bash .*scripts/vm/linux/managed-watchdog.sh$|/bin/watchdog$)' || true)\"
if [ -n \"\$pids\" ]; then
  kill \$pids 2>/dev/null || true
  sleep 2
fi
pids=\"\$(pgrep -f '(^bash .*scripts/vm/linux/managed-watchdog.sh$|/bin/watchdog$)' || true)\"
if [ -n \"\$pids\" ]; then
  kill -9 \$pids 2>/dev/null || true
fi
rm -rf artifacts/managed-watchdog.lockdir
plist=\"\$HOME/Library/LaunchAgents/ai.aglit.linux-demo-watchdog.plist\"
if [ -f \"\$plist\" ]; then
  uid=\"\$(id -u)\"
  launchctl bootout \"gui/\$uid\" \"\$plist\" >/dev/null 2>&1 || true
  launchctl bootstrap \"gui/\$uid\" \"\$plist\" >/dev/null 2>&1 || true
  launchctl kickstart -k \"gui/\$uid/ai.aglit.linux-demo-watchdog\" >/dev/null 2>&1 || true
else
  nohup env \
    AGLIT_LINUX_HOME=$host_project_q \
    AGLIT_LINUX_DEVICE_ID=$managed_device_id_q \
    AGLIT_LINUX_DEVICE_NAME=$managed_device_name_q \
    AGLIT_LINUX_HOST_APP_PATH=$host_app_path_q \
    AGLIT_LINUX_GUEST_SSH_KEY_PATH=$host_guest_key_path_q \
    AGLIT_MANAGED_PRIVATE_KEY_PATH=$host_identity_path_q \
    QEMU_ENABLE_GPU=1 \
    SSH_PORT=$ssh_port_q \
    scripts/vm/linux/managed-watchdog.sh >> artifacts/managed-watchdog.log 2>&1 &
fi
"

echo "Managed Linux deploy complete."
