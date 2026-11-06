#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  packages/host-app/scripts/clear-managed-vm.sh --os <mac|linux> (--device-id <id> | --host-id <host>) --yes [options]

Clear managed VM state so bootstrap and deploy scripts can be tested repeatedly.
The default mode clears Aglit app/runtime state and stops managed app processes.
Use --mode bootstrap-state when you need the Linux image to be recreated.

Options:
  --os <mac|linux>               Managed VM platform to clear
  --device-id <id>               Clear one managed VM by device id
  --host-id <host>               Clear rollout-enabled VMs for one host
  --mode <app-state|bootstrap-state>
                                  Default: app-state
  --host-project-dir <path>      Linux host project dir
                                  Default: ~/Projects/aglit-linux
  --ssh-port <port>              Linux guest SSH forward
                                  Default: 2222
  --yes                          Required to perform changes
  --help                         Show this help
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
REGISTRY_PATH="$ROOT_DIR/packages/pipeline-app/data/managed-device-registry.json"

OS_NAME=""
HOST_ID=""
DEVICE_ID=""
MODE="app-state"
HOST_PROJECT_DIR="${AGLIT_MANAGED_LINUX_PROJECT_DIR:-}"
SSH_PORT="${AGLIT_MANAGED_LINUX_SSH_PORT:-2222}"
CONFIRM=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --os)
      OS_NAME="${2:-}"
      shift 2
      ;;
    --host-id)
      HOST_ID="${2:-}"
      shift 2
      ;;
    --device-id)
      DEVICE_ID="${2:-}"
      shift 2
      ;;
    --mode)
      MODE="${2:-}"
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
    --yes)
      CONFIRM=1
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

if [[ "$OS_NAME" != "mac" && "$OS_NAME" != "linux" ]]; then
  echo "--os must be mac or linux" >&2
  usage >&2
  exit 1
fi
if [[ -z "$HOST_ID" && -z "$DEVICE_ID" ]]; then
  echo "Either --host-id or --device-id is required" >&2
  usage >&2
  exit 1
fi
if [[ -n "$HOST_ID" && -n "$DEVICE_ID" ]]; then
  echo "Use either --host-id or --device-id, not both" >&2
  usage >&2
  exit 1
fi
if [[ "$MODE" != "app-state" && "$MODE" != "bootstrap-state" ]]; then
  echo "--mode must be app-state or bootstrap-state" >&2
  exit 1
fi
if ! [[ "$SSH_PORT" =~ ^[0-9]+$ ]]; then
  echo "--ssh-port must be an integer" >&2
  exit 1
fi
if [[ "$CONFIRM" != "1" ]]; then
  echo "Refusing to clear managed VM state without --yes." >&2
  exit 1
fi

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

resolve_target() {
  node - "$REGISTRY_PATH" "$OS_NAME" "$HOST_ID" "$DEVICE_ID" <<'NODE'
const fs = require('fs');
const [registryPath, platform, hostId, deviceId] = process.argv.slice(2);
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
const devices = registry.filter(device =>
  device &&
  device.platform === platform &&
  device.rolloutEnabled === true &&
  device.vmName &&
  (deviceId ? device.deviceId === deviceId : device.dns === hostId)
);
if (devices.length === 0) {
  throw new Error(deviceId ? `Managed device not found: ${deviceId}` : `Managed host not found: ${hostId}`);
}
const hostDns = devices[0].dns;
const sameHostDevices = hostId
  ? registry.filter(device =>
      device &&
      device.platform === platform &&
      device.rolloutEnabled === true &&
      device.vmName &&
      device.dns === hostDns
    )
  : devices;
process.stdout.write(JSON.stringify({
  sshHost: `aglit@${hostDns}`,
  hostId: hostDns,
  devices: sameHostDevices.map(device => ({
    deviceId: device.deviceId || '',
    deviceName: device.deviceName || device.deviceId || device.vmName,
    vmName: device.vmName,
  })),
}));
NODE
}

TARGET_JSON="$(resolve_target)"
SSH_HOST="$(printf '%s' "$TARGET_JSON" | node -e 'const fs=require("fs"); process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8")).sshHost)')"
TARGETS_B64="$(printf '%s' "$TARGET_JSON" | node -e 'const fs=require("fs"); process.stdout.write(Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(0,"utf8")).devices),"utf8").toString("base64"))')"
TARGET_LABELS="$(printf '%s' "$TARGET_JSON" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.devices.map(d => `${d.deviceName} [${d.vmName}]`).join(", "))')"

echo "Clear host: $SSH_HOST"
echo "Targets: $TARGET_LABELS"
echo "Mode: $MODE"

if [[ "$OS_NAME" == "mac" ]]; then
  mode_q="$(shell_quote "$MODE")"
  targets_b64_q="$(shell_quote "$TARGETS_B64")"
  ssh "$SSH_HOST" "MODE=$mode_q TARGETS_B64=$targets_b64_q python3 -" <<'PY'
import base64
import json
import os
import shutil
import subprocess
import time

mode = os.environ["MODE"]
targets = json.loads(base64.b64decode(os.environ["TARGETS_B64"]).decode("utf-8"))

def tart_bin():
    for candidate in (shutil.which("tart"), os.path.expanduser("~/.local/bin/tart"), "/opt/homebrew/bin/tart", "/usr/local/bin/tart"):
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError("Tart is not installed on the managed host or is not on PATH.")

tart = tart_bin()

def run(cmd, check=True, timeout=120):
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=check, timeout=timeout)

def tart_exec(vm_name, script, check=False, timeout=120):
    return run([tart, "exec", vm_name, "/bin/sh", "-lc", script], check=check, timeout=timeout)

for target in targets:
    vm_name = target["vmName"]
    label = target.get("deviceName") or vm_name
    print(f"Clearing mac VM {label} [{vm_name}]...")
    try:
        tart_exec(
            vm_name,
            r'''
set -e
uid="$(id -u)"
for label in ai.aglit.desktop.managed ai.aglit.desktop.keepawake; do
  launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
done
pkill -f 'Aglit AI' >/dev/null 2>&1 || true
pkill -f cloudflared >/dev/null 2>&1 || true
pkill -f chrome-native-host >/dev/null 2>&1 || true
rm -rf "/Applications/Aglit AI.app" "/Applications/.aglit-deploys"
rm -rf "$HOME/Library/Application Support/Aglit AI"
rm -rf "$HOME/Library/Caches/Aglit AI" "$HOME/Library/Logs/Aglit AI"
rm -f "$HOME/Library/LaunchAgents/ai.aglit.desktop.managed.plist"
''',
            timeout=180,
        )
        if mode == "bootstrap-state":
            tart_exec(
                vm_name,
                r'''
set -e
uid="$(id -u)"
launchctl bootout "gui/$uid/ai.aglit.desktop.keepawake" >/dev/null 2>&1 || true
rm -f "$HOME/Library/LaunchAgents/ai.aglit.desktop.keepawake.plist"
''',
                timeout=60,
            )
            run([tart, "stop", vm_name], check=False, timeout=90)
            deadline = time.time() + 90
            while time.time() < deadline:
                state = run([tart, "get", vm_name, "--format", "json"], check=False).stdout
                if '"Running":false' in state or '"Running": false' in state:
                    break
                time.sleep(2)
    except Exception as error:
        raise RuntimeError(f"Failed to clear mac VM {vm_name}: {error}") from error
print("Managed mac VM clear complete.")
PY
  exit 0
fi

run_linux_host() {
  ssh "$SSH_HOST" "$1"
}

REMOTE_HOME="$(run_linux_host 'printf %s "$HOME"')"
if [[ -z "$HOST_PROJECT_DIR" ]]; then
  HOST_PROJECT_DIR="${REMOTE_HOME%/}/Projects/aglit-linux"
fi
case "$HOST_PROJECT_DIR" in
  "~") HOST_PROJECT_DIR="$REMOTE_HOME" ;;
  "~/"*) HOST_PROJECT_DIR="${REMOTE_HOME%/}/${HOST_PROJECT_DIR#~/}" ;;
esac

host_project_q="$(shell_quote "$HOST_PROJECT_DIR")"
ssh_port_q="$(shell_quote "$SSH_PORT")"
mode_q="$(shell_quote "$MODE")"

run_linux_host "
set -e
project_dir=$host_project_q
mode=$mode_q
ssh_port=$ssh_port_q
mkdir -p \"\$project_dir\"
cd \"\$project_dir\"
artifact_dir=\"\$project_dir/artifacts\"
disk_path=\"\$artifact_dir/aglit-linux.qcow2\"
echo \"Clearing Linux managed VM project: \$project_dir\"
pkill -f '(^bash .*scripts/vm/linux/managed-watchdog.sh$|/bin/watchdog$)' >/dev/null 2>&1 || true
if [ -f \"\$disk_path\" ]; then
  pids=\"\$(pgrep -f \"\$disk_path\" || true)\"
  if [ -n \"\$pids\" ]; then
    kill \$pids >/dev/null 2>&1 || true
    sleep 5
    pids=\"\$(pgrep -f \"\$disk_path\" || true)\"
    [ -z \"\$pids\" ] || kill -9 \$pids >/dev/null 2>&1 || true
  fi
fi
if [ -f \"\$project_dir/keys/vm-host-ed25519\" ]; then
  ssh -i \"\$project_dir/keys/vm-host-ed25519\" \
    -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    -o ConnectTimeout=3 \
    -o ConnectionAttempts=1 \
    -p \"\$ssh_port\" \
    aglit@127.0.0.1 \
    'pkill -f \"Aglit|cloudflared|chrome-native-host\" >/dev/null 2>&1 || true; rm -rf \"\$HOME/Apps/Aglit.AppImage\" \"\$HOME/Apps/Aglit.AppImage.AppDir\" \"\$HOME/.config/Aglit AI\" \"\$HOME/.cache/Aglit AI\" \"\$HOME/.local/share/Aglit AI\" \"\$HOME/.local/state/Aglit AI\" \"\$HOME/Library/Logs/Aglit AI\"' \
    >/dev/null 2>&1 || true
fi
rm -rf \"\$artifact_dir/managed-watchdog.lockdir\" \"\$artifact_dir/managed-watchdog.log\" \"\$artifact_dir/run-vm.log\" \"\$artifact_dir/vm-info.env\"
if [ \"\$mode\" = \"bootstrap-state\" ]; then
  rm -f \"\$artifact_dir/aglit-linux.qcow2\" \"\$artifact_dir/seed.iso\" \"\$artifact_dir/user-data\"
fi
"

echo "Managed Linux VM clear complete."
