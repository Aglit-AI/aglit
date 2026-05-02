#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/deploy-remote-mac-app.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

Deploy a packaged macOS Aglit AI app to a managed Tailscale Mac host, which then
fans the payload out to all rollout-enabled managed mac guests under that host.
The host is only the transport/orchestration layer; install, sign, launch, smoke
verification, and rollback all happen inside the guest VMs.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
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
                                  Default: 49218
  --sign-identity <name>          macOS signing identity to use inside guests
                                  Default: ad-hoc (-)
  --no-sign                       Skip guest signing entirely
  --help                          Show this help

Examples:
  scripts/deploy/deploy-remote-mac-app.sh \
    --host-id managed-host:demo-mac

  scripts/deploy/deploy-remote-mac-app.sh \
    --device-id vm-device:aglit.ai:demo_mac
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
REMOTE_PORT="49218"
TAILSCALE_HOST=""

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

resolved_host_json="$(
  node -e '
const fs = require("fs");

const registryPath = process.argv[1];
const hostId = process.argv[2];
const deviceId = process.argv[3];
const fallbackRemotePort = Number.parseInt(process.argv[4], 10);
const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));

if (!Array.isArray(registry)) {
  console.error(`Managed device registry is not an array: ${registryPath}`);
  process.exit(1);
}

const normalizeString = value =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : "";
const normalizeWorkspaceAuthUrls = value =>
  Array.isArray(value)
    ? value.map(entry => normalizeString(entry)).filter(Boolean)
    : [];
const toPort = value => {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const host = hostId
  ? registry.find(entry => normalizeString(entry?.hostId) === hostId)
  : registry.find(entry =>
      Array.isArray(entry?.vms) &&
      entry.vms.some(vm => normalizeString(vm?.deviceId) === deviceId)
    );

if (!host) {
  console.error(
    hostId
      ? `Managed host "${hostId}" was not found in ${registryPath}`
      : `Managed device "${deviceId}" was not found in ${registryPath}`
  );
  process.exit(2);
}

if (host.platform !== "mac") {
  console.error(
    `Managed host "${normalizeString(host.hostId) || normalizeString(host.deviceName)}" ` +
      `uses platform "${host.platform}". deploy-remote-mac-app.sh only supports mac hosts.`
  );
  process.exit(3);
}

if (host.desktopRollout?.enabled !== true) {
  console.error(
    `Managed host "${normalizeString(host.hostId) || normalizeString(host.deviceName)}" is not enabled for desktop rollout.`
  );
  process.exit(4);
}

if (
  typeof host.user !== "string" ||
  !host.user.trim() ||
  typeof host.endpoint !== "string" ||
  !host.endpoint.trim()
) {
  console.error(
    `Managed host "${normalizeString(host.hostId) || normalizeString(host.deviceName)}" is missing user or endpoint.`
  );
  process.exit(5);
}

if (!/\.ts\.net$/i.test(host.endpoint.trim())) {
  console.error(
    `Managed host "${normalizeString(host.hostId) || normalizeString(host.deviceName)}" must use a Tailscale endpoint. Received "${host.endpoint}".`
  );
  process.exit(6);
}

const hostRollout = host.desktopRollout || {};
const guestTargets = (Array.isArray(host.vms) ? host.vms : [])
  .filter(vm => vm && vm.platform === "mac")
  .map(vm => {
    const vmRollout = vm.desktopRollout || {};
    const vmName = normalizeString(vmRollout.vmName);
    if (vmRollout.enabled !== true || !vmName) {
      return null;
    }
    return {
      deviceId: normalizeString(vm.deviceId),
      deviceName: normalizeString(vm.deviceName) || normalizeString(vm.deviceId),
      vmName,
      remotePort: toPort(vmRollout.remotePort) || toPort(hostRollout.remotePort) || fallbackRemotePort,
      workspaceAuthUrls: normalizeWorkspaceAuthUrls(
        vmRollout.workspaceAuthUrls || hostRollout.workspaceAuthUrls
      ),
    };
  })
  .filter(Boolean);

if (guestTargets.length === 0) {
  console.error(
    `Managed host "${normalizeString(host.hostId) || normalizeString(host.deviceName)}" has no rollout-enabled mac guests.`
  );
  process.exit(7);
}

process.stdout.write(
  JSON.stringify({
    sshHost: `${host.user.trim()}@${host.endpoint.trim()}`,
    hostId: normalizeString(host.hostId),
    hostName: normalizeString(host.deviceName) || "Managed Mac Host",
    guestTargets,
  })
);
' "$MANAGED_DEVICE_REGISTRY_PATH" "$HOST_ID" "$TARGET_DEVICE_ID" "$REMOTE_PORT"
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
host_payload_root="$DEPLOY_ROOT/$deploy_id/host-payload"
host_payload_app="$host_payload_root/Aglit AI.app"
host_payload_rsync_target="${TAILSCALE_HOST}:$(printf '%q' "$host_payload_app")/"

echo "Deploy host: $TAILSCALE_HOST"
echo "Host identifier: ${HOST_ID:-$HOST_IDENTIFIER}"
echo "Guest targets: $GUEST_TARGET_LABELS"
echo "Source app: $SOURCE_APP"
echo "Guest target app: $TARGET_APP"
echo "Deploy root: $DEPLOY_ROOT"
echo "Deploy id: $deploy_id"

release_remote_lock() {
  ssh "$TAILSCALE_HOST" "rmdir '$remote_lock_dir' >/dev/null 2>&1 || true" >/dev/null 2>&1 || true
}

cleanup_remote_host_stage() {
  ssh "$TAILSCALE_HOST" "rm -rf '$DEPLOY_ROOT/$deploy_id'" >/dev/null 2>&1 || true
}

trap 'cleanup_remote_host_stage; release_remote_lock' ERR

ssh "$TAILSCALE_HOST" "
set -e
mkdir -p '$DEPLOY_ROOT/backups'
if ! mkdir '$remote_lock_dir' 2>/dev/null; then
  echo 'another managed deploy is already running for this host' >&2
  exit 1
fi
rm -rf '$DEPLOY_ROOT/$deploy_id'
mkdir -p '$host_payload_app'
" >/dev/null

echo "Copying bundle to host staging area..."
rsync -a --delete --itemize-changes "$SOURCE_APP/" "$host_payload_rsync_target"

echo "Deploying from host into managed guest VMs..."
remote_env_cmd="$(
  printf 'HOST_FANOUT_DEPLOY_ROOT=%q HOST_FANOUT_DEPLOY_ID=%q HOST_FANOUT_TARGET_APP=%q HOST_FANOUT_SMOKE_WAIT_SECONDS=%q HOST_FANOUT_GUEST_TARGETS_B64=%q HOST_FANOUT_SIGN_STAGED_APP=%q HOST_FANOUT_SIGN_IDENTITY=%q python3 -' \
    "$DEPLOY_ROOT" \
    "$deploy_id" \
    "$TARGET_APP" \
    "$SMOKE_WAIT_SECONDS" \
    "$GUEST_TARGETS_B64" \
    "$SIGN_STAGED_APP" \
    "$SIGN_IDENTITY"
)"
ssh "$TAILSCALE_HOST" "$remote_env_cmd" <<'PY'
import base64
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time

deploy_root = os.environ['HOST_FANOUT_DEPLOY_ROOT']
deploy_id = os.environ['HOST_FANOUT_DEPLOY_ID']
target_app = os.environ['HOST_FANOUT_TARGET_APP']
smoke_wait_seconds = int(os.environ['HOST_FANOUT_SMOKE_WAIT_SECONDS'])
guest_targets = json.loads(base64.b64decode(os.environ['HOST_FANOUT_GUEST_TARGETS_B64']).decode('utf-8'))
sign_staged_app = os.environ['HOST_FANOUT_SIGN_STAGED_APP'] == '1'
sign_identity = os.environ['HOST_FANOUT_SIGN_IDENTITY']
host_payload_root = os.path.join(deploy_root, deploy_id, 'host-payload')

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
        "/remote-access/workspaces/api/chats/auth",
        "/remote-access/api/chats/auth",
    ]
    last_status = None
    last_body = ""
    for auth_path in auth_paths:
        url = (
            f"http://127.0.0.1:{remote_port}{auth_path}"
            "?workspaceId=aglref_probe&deviceId=probe-device&mode=chat"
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
        print("remote smoke check passed")
        sys.exit(0)
    except Exception as exc:
        last_error = str(exc)
        time.sleep(1)

raise SystemExit(f"remote smoke check failed after {timeout_s}s: {last_error}")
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

def ensure_vm_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is True:
        return
    subprocess.Popen(
        [tart, 'run', '--no-graphics', vm_name],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 60
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is True:
            return
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to start.')

def tart_shell(vm_name, shell_command, *, timeout=None, input_bytes=None):
    return run(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', shell_command],
        input_bytes=input_bytes,
        timeout=timeout,
    )

def tart_python(vm_name, argv, script_bytes, *, timeout=None):
    return run(
        [tart, 'exec', vm_name, 'python3', '-', *argv],
        input_bytes=script_bytes,
        timeout=timeout,
    )

def sync_host_app_to_guest(vm_name, guest_stage_dir):
    tar_proc = subprocess.Popen(
        ['tar', '-C', host_payload_root, '-cf', '-', 'Aglit AI.app'],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    guest_command = f'mkdir -p {q(guest_stage_dir)} && tar -xf - -C {q(guest_stage_dir)}'
    guest_proc = subprocess.Popen(
        [tart, 'exec', vm_name, '/bin/sh', '-lc', guest_command],
        stdin=tar_proc.stdout,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert tar_proc.stdout is not None
    tar_proc.stdout.close()
    guest_stdout, guest_stderr = guest_proc.communicate()
    tar_stderr = b''
    if tar_proc.stderr is not None:
        tar_stderr = tar_proc.stderr.read()
    tar_return_code = tar_proc.wait()
    if tar_return_code != 0 or guest_proc.returncode != 0:
        raise RuntimeError(
            'failed to copy staged app from host into guest '
            f'(tar={tar_return_code}, guest={guest_proc.returncode}) '
            f'tar_stderr={tar_stderr.decode(errors="replace")[:400]!r} '
            f'guest_stdout={guest_stdout.decode(errors="replace")[:200]!r} '
            f'guest_stderr={guest_stderr.decode(errors="replace")[:400]!r}'
        )

def smoke_check(vm_name, app_path, remote_port):
    tart_python(
        vm_name,
        [app_path, str(smoke_wait_seconds), str(remote_port)],
        smoke_script,
        timeout=smoke_wait_seconds + 15,
    )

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
  open -na {q(target_app)} || true
fi
'''
    try:
        tart_shell(vm_name, rollback_command, timeout=30)
    except Exception:
        return

results = []
for guest in guest_targets:
    vm_name = guest['vmName']
    device_id = guest['deviceId']
    device_name = guest['deviceName']
    remote_port = int(guest['remotePort'])
    slug = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name or device_id or 'guest')
    stage_dir = os.path.join(deploy_root, f'{deploy_id}-{slug}.stage')
    stage_app = os.path.join(stage_dir, 'Aglit AI.app')
    backup_app = os.path.join(deploy_root, 'backups', f'Aglit AI-{deploy_id}-{slug}.app')
    started_at = time.time()
    print(f'==> Deploying to guest {device_name} [{vm_name}] ({device_id})')
    ensure_vm_running(vm_name)
    try:
        tart_shell(
            vm_name,
            f'''
set -e
mkdir -p {q(deploy_root)}/backups
rm -rf {q(stage_dir)}
mkdir -p {q(stage_dir)}
if [ -d {q(target_app)} ]; then
  cp -cR {q(target_app)} {q(stage_app)}
fi
''',
            timeout=30,
        )
        sync_host_app_to_guest(vm_name, stage_dir)
        if sign_staged_app:
            tart_shell(
                vm_name,
                f'codesign --force --deep --sign {q(sign_identity)} {q(stage_app)} && codesign --verify --deep --strict {q(stage_app)}',
                timeout=120,
            )

        stop_guest_processes(vm_name)
        tart_shell(vm_name, f'open -n -a {q(stage_app)}', timeout=20)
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
open -na {q(target_app)}
''',
            timeout=30,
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
        rollback_guest(vm_name, stage_dir, backup_app)
        raise SystemExit(
            f'guest deploy failed for {device_name} [{vm_name}] ({device_id}): {exc}'
        ) from exc

print(json.dumps({'results': results}, indent=2))
PY

trap - ERR
cleanup_remote_host_stage
release_remote_lock

echo "Remote host fanout deploy succeeded."
