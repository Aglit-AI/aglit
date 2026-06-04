#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/bootstrap-remote-linux-vm.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

One-time bootstrap for a managed Linux VM. This creates/verifies the VM image,
grows the disk when needed, starts the guest, applies guest keep-awake and
disk-growth policy, and installs a baseline Aglit app for future fast deltas.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --host-project-dir <path>       Managed Linux project directory on the host
                                  Default: ~/Projects/aglit-linux
  --ssh-port <port>               Host-local SSH forward into the guest
                                  Default: 2222
  --disk-size <size>              Target Linux VM disk size
                                  Default: 200G
  --source-app <path>             Local packaged Linux AppImage used for baseline install
  --host-app-path <path>          Host-local AppImage to reuse for baseline install
                                  Default: newest <host-project-dir>/Apps/*.AppImage
  --skip-app-install              Only bootstrap VM infrastructure; do not install app baseline
  --help                          Show this help
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
HOST_PROJECT_DIR="${AGLIT_MANAGED_LINUX_PROJECT_DIR:-}"
SSH_PORT="${AGLIT_MANAGED_LINUX_SSH_PORT:-2222}"
SSH_CONNECT_TIMEOUT="${AGLIT_MANAGED_LINUX_SSH_CONNECT_TIMEOUT:-2}"
SSH_READY_ATTEMPTS="${AGLIT_MANAGED_LINUX_SSH_READY_ATTEMPTS:-60}"
TARGET_DISK_SIZE="${AGLIT_MANAGED_LINUX_DISK_SIZE:-200G}"
HOST_GUEST_SSH_KEY_PATH="${AGLIT_MANAGED_LINUX_HOST_GUEST_SSH_KEY_PATH:-}"
SOURCE_APP="${AGLIT_MANAGED_LINUX_SOURCE_APP:-}"
HOST_APP_PATH_OVERRIDE="${AGLIT_MANAGED_LINUX_HOST_APP_PATH:-}"
SKIP_APP_INSTALL=0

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
    --host-project-dir)
      HOST_PROJECT_DIR="${2:-}"
      shift 2
      ;;
    --ssh-port)
      SSH_PORT="${2:-}"
      shift 2
      ;;
    --disk-size)
      TARGET_DISK_SIZE="${2:-}"
      shift 2
      ;;
    --source-app)
      SOURCE_APP="${2:-}"
      shift 2
      ;;
    --host-app-path)
      HOST_APP_PATH_OVERRIDE="${2:-}"
      shift 2
      ;;
    --skip-app-install)
      SKIP_APP_INSTALL=1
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
process.stdout.write(data.sshHost);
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

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

run_host_shell() {
  local command="$1"
  ssh "$SSH_HOST" "$command"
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

if [[ -z "$SSH_HOST" || -z "$MANAGED_DEVICE_ID" ]]; then
  echo "Managed Linux registry resolution did not return sshHost and managedDeviceId." >&2
  exit 1
fi
if [[ -n "$SOURCE_APP" && ! -f "$SOURCE_APP" ]]; then
  echo "Managed Linux baseline AppImage not found: $SOURCE_APP" >&2
  exit 1
fi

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
if [[ -n "$HOST_APP_PATH_OVERRIDE" ]]; then
  HOST_APP_PATH_OVERRIDE="$(resolve_remote_home_path "$HOST_APP_PATH_OVERRIDE" "$REMOTE_HOME")"
fi

host_project_q="$(shell_quote "$HOST_PROJECT_DIR")"
host_guest_key_path_q="$(shell_quote "$HOST_GUEST_SSH_KEY_PATH")"
host_guest_key_dir_q="$(shell_quote "$(dirname "$HOST_GUEST_SSH_KEY_PATH")")"
host_artifact_dir_q="$(shell_quote "${HOST_PROJECT_DIR%/}/artifacts")"

echo "Bootstrap host: $SSH_HOST"
echo "Device: $MANAGED_DEVICE_ID"
echo "Host project dir: $HOST_PROJECT_DIR"
echo "Host guest SSH key: $HOST_GUEST_SSH_KEY_PATH"

echo "Syncing Linux VM helper scripts to host..."
COPYFILE_DISABLE=1 tar -C "$ROOT_DIR" -cf - scripts/vm/linux | run_host_shell "
set -e
mkdir -p $host_project_q
tar -C $host_project_q -xf -
chmod +x $host_project_q/scripts/vm/linux/*.sh 2>/dev/null || true
"

echo "Installing consolidated Linux VM host wrapper..."
run_host_shell "
set -e
cd $host_project_q
pkill -f 'scripts/vm/linux/managed-watchdog.sh' 2>/dev/null || true
pkill -f 'qemu-system.*aglit-linux.qcow2' 2>/dev/null || true
sleep 3
if [ -L artifacts ]; then
  artifact_target=\"\$(readlink artifacts)\"
  rm -f artifacts
  mkdir -p artifacts
  if [ -d \"\$artifact_target\" ]; then
    if command -v rsync >/dev/null 2>&1; then
      rsync -a \"\$artifact_target\"/ artifacts/
    else
      cp -pR \"\$artifact_target\"/. artifacts/
    fi
  fi
else
  mkdir -p artifacts
fi
mkdir -p bin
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

echo "Creating/verifying Linux VM image and target disk size..."
run_host_shell "
set -e
cd $host_project_q
artifact_dir=\"\$(cd artifacts 2>/dev/null && pwd -P || printf '%s/artifacts' \"\$(pwd -P)\")\"
disk_path=\"\$artifact_dir/aglit-linux.qcow2\"
mkdir -p artifacts
if [ ! -f artifacts/aglit-linux.qcow2 ] || [ ! -f artifacts/seed.iso ]; then
  ARTIFACT_DIR=\"\$(pwd)/artifacts\" DISK_SIZE='$TARGET_DISK_SIZE' SSH_PUBLIC_KEY_FILE=$host_guest_key_path_q.pub scripts/vm/linux/create-image.sh
  artifact_dir=\"\$(cd artifacts && pwd -P)\"
  disk_path=\"\$artifact_dir/aglit-linux.qcow2\"
fi
target_disk_size='$TARGET_DISK_SIZE'
target_bytes=\"\$(python3 - \"\$target_disk_size\" <<'PY'
import re, sys
raw = sys.argv[1].strip().upper()
match = re.fullmatch(r'([0-9]+(?:\\.[0-9]+)?)([KMGT]?)(?:I?B)?', raw)
if not match:
    raise SystemExit(f'invalid disk size: {raw}')
value = float(match.group(1))
unit = match.group(2) or ''
multiplier = {'': 1, 'K': 1024, 'M': 1024**2, 'G': 1024**3, 'T': 1024**4}[unit]
print(int(value * multiplier))
PY
)\"
current_bytes=\"\$(qemu-img info --output=json \"\$disk_path\" 2>/dev/null | python3 -c 'import json,sys; print(int(json.load(sys.stdin).get(\"virtual-size\", 0)))' 2>/dev/null || printf '0')\"
if [ \"\$current_bytes\" -gt 0 ] && [ \"\$current_bytes\" -lt \"\$target_bytes\" ]; then
  existing_vm_pids=\"\$(pgrep -f 'qemu-system.*aglit-linux.qcow2' || true)\"
  if [ -n \"\$existing_vm_pids\" ]; then
    echo \"Stopping Linux VM before resizing disk to \$target_disk_size...\" >&2
    kill \$existing_vm_pids 2>/dev/null || true
    sleep 5
  fi
  echo \"Resizing Linux VM disk to \$target_disk_size...\"
  qemu-img resize \"\$disk_path\" \"\$target_disk_size\" >/dev/null
fi
"

echo "Starting Linux VM if needed and waiting for SSH..."
run_host_shell "
set -e
cd $host_project_q
artifact_dir=\"\$(cd artifacts && pwd -P)\"
disk_path=\"\$artifact_dir/aglit-linux.qcow2\"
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
if ! ssh_ready; then
  existing_vm_pids=\"\$(pgrep -f 'qemu-system.*aglit-linux.qcow2' || true)\"
  if [ -n \"\$existing_vm_pids\" ]; then
    kill \$existing_vm_pids 2>/dev/null || true
    sleep 5
  fi
else
  expected_vm_pids=\"\$(pgrep -f 'qemu-system.*aglit-linux.qcow2' || true)\"
  if [ -n \"\$expected_vm_pids\" ]; then
    exit 0
  fi
  echo \"Linux guest SSH is reachable, but QEMU is not using expected disk \$disk_path; restarting VM...\" >&2
  pkill -f 'qemu-system.*aglit-linux.qcow2' 2>/dev/null || true
  sleep 5
fi
if ! ssh_ready; then
  if [ -x bin/run-vm ]; then
    nohup bin/run-vm > artifacts/run-vm.log 2>&1 &
  else
    nohup env ARTIFACT_DIR=\"\$(pwd)/artifacts\" SSH_PORT='$SSH_PORT' VNC_PORT=\"\${VNC_PORT-}\" QEMU_ENABLE_GPU=\"\${QEMU_ENABLE_GPU:-1}\" scripts/vm/linux/run-vm.sh > artifacts/run-vm.log 2>&1 &
  fi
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

echo "Applying Linux guest baseline..."
run_host_shell "
set -e
cd $host_project_q
AGLIT_LINUX_GUEST_SSH_KEY_PATH=$host_guest_key_path_q \
SSH_PORT='$SSH_PORT' \
scripts/vm/linux/bootstrap-managed-guest.sh
"

if [[ -n "$MANAGED_PRIVATE_KEY_B64" ]]; then
  echo "Installing managed Linux Codex proxy wrapper inside guest..."
  codex_setup_tar="${HOST_PROJECT_DIR%/}/artifacts/aglit-codex-proxy-setup.tar"
  codex_setup_tar_q="$(shell_quote "$codex_setup_tar")"
  managed_device_id_q="$(shell_quote "$MANAGED_DEVICE_ID")"
  managed_device_name_q="$(shell_quote "$MANAGED_DEVICE_NAME")"
  managed_workspace_ids_q="$(shell_quote "$MANAGED_WORKSPACE_IDS")"
  managed_private_key_b64_q="$(shell_quote "$MANAGED_PRIVATE_KEY_B64")"
  COPYFILE_DISABLE=1 tar -C "$ROOT_DIR" -cf - \
    scripts/install/install-codex-proxy-wrapper.sh \
    scripts/tools/codex-proxy-wrapper.zsh \
    scripts/tools/aglit-codex-signed-proxy.js \
    packages/model-proxy-service/package.json | run_host_shell "
set -e
mkdir -p $host_artifact_dir_q
cat > $codex_setup_tar_q
"
  run_host_shell "
set -e
cd $host_project_q
scp -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -P '$SSH_PORT' $codex_setup_tar_q aglit@127.0.0.1:/tmp/aglit-codex-proxy-setup.tar
ssh -i $host_guest_key_path_q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout='$SSH_CONNECT_TIMEOUT' -o ConnectionAttempts=1 -p '$SSH_PORT' aglit@127.0.0.1 \
  AGLIT_MANAGED_CODEX_DEVICE_ID=$managed_device_id_q \
  AGLIT_MANAGED_CODEX_DEVICE_NAME=$managed_device_name_q \
  AGLIT_MANAGED_CODEX_WORKSPACE_IDS=$managed_workspace_ids_q \
  AGLIT_MANAGED_CODEX_PRIVATE_KEY_B64=$managed_private_key_b64_q \
  bash <<'EOF'
set -euo pipefail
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

echo "Managed Linux VM bootstrap complete."

if [[ "$SKIP_APP_INSTALL" != "1" ]]; then
  deploy_args=()
  if [[ -n "$TARGET_DEVICE_ID" ]]; then
    deploy_args+=(--device-id "$TARGET_DEVICE_ID")
  else
    deploy_args+=(--host-id "$HOST_ID")
  fi
  deploy_args+=(--host-project-dir "$HOST_PROJECT_DIR" --ssh-port "$SSH_PORT")

  if [[ -n "$SOURCE_APP" ]]; then
    echo "Installing managed Linux baseline app from local AppImage for future fast deltas..."
    "$ROOT_DIR/scripts/deploy/deploy-remote-linux-app.sh" "${deploy_args[@]}" --source-app "$SOURCE_APP"
  else
    host_app_path="$HOST_APP_PATH_OVERRIDE"
    if [[ -z "$host_app_path" ]]; then
      host_app_path="$(
        run_host_shell "{ find $(shell_quote "${HOST_PROJECT_DIR%/}/Apps") -maxdepth 1 -type f -name '*arm64*.AppImage' -print 2>/dev/null | sort -r | head -1; find $(shell_quote "${HOST_PROJECT_DIR%/}/Apps") -maxdepth 1 -type f -name '*.AppImage' -print 2>/dev/null | sort -r | head -1; } | awk 'NF { print; exit }'"
      )"
    fi
    if [[ -z "$host_app_path" ]]; then
      echo "Managed Linux bootstrap could not find a baseline AppImage on the host." >&2
      echo "Pass --source-app <local AppImage>, --host-app-path <remote AppImage>, or use --skip-app-install for VM-only bootstrap." >&2
      exit 1
    fi
    echo "Installing managed Linux baseline app from host AppImage for future fast deltas: $host_app_path"
    "$ROOT_DIR/scripts/deploy/deploy-remote-linux-app.sh" \
      "${deploy_args[@]}" \
      --host-app-path "$host_app_path" \
      --skip-artifact-upload
  fi
fi
