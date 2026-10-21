#!/usr/bin/env bash

set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/bootstrap-remote-mac-vm.sh (--host-id <magic-dns-name> | --device-id <vm-device-id>) [options]
  scripts/deploy/bootstrap-remote-mac-vm.sh --ssh-host <user@magic-dns-name> --vm-name <tart-vm-name> --skip-app-install [options]

One-time bootstrap for managed macOS Tart guests. This applies VM sizing,
starts each guest, expands the guest APFS container, installs guest keep-awake
policy and the BlackHole microphone cable, and installs a baseline Aglit app.

Options:
  --host-id <magic-dns-name>      Tailscale MagicDNS host name resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --ssh-host <user@host>          Direct pre-registry host target for VM-only bootstrap
  --ssh-jump-host <user@host>     Reach the managed host through an SSH jump host
  --vm-name <name>                Direct pre-registry Tart VM name
  --display <size>                Tart display setting
                                  Default: 1440x900px
  --cpu <count|auto>              Tart guest CPU count
                                  Default: auto (host logical cores minus 1)
  --disk-size-gb <gb>             Tart guest disk size in GiB
                                  Default: 200
  --source-app <path>             Signed local app bundle used for baseline install
                                  Default: managed deploy release; built if stale or absent
  --chrome-enrollment-token-file <path>  Chrome Enterprise Core enrollment token file
  --chrome-enrollment-only        Stage browser enrollment without resizing/restarting the VM
                                  Chrome is never restarted; verify enrollment after its next launch
  --permissions-only             Seed and verify managed TCC grants without resizing,
                                  or restarting the guest VM
  --require-extension            With --permissions-only, verify a live managed Chrome extension
  --codex-proxy-only              Restore the managed model proxy in an already running guest
                                  without restarting the VM or installing the app
  --model-gateway-url <url>       Managed model gateway (HTTPS, or loopback for candidate validation)
  --skip-app-install              Only bootstrap VM infrastructure; do not install app baseline
  --help                          Show this help
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/pipeline-app/data/managed-device-registry.json"
HOST_ID=""
TARGET_DEVICE_ID=""
DIRECT_SSH_HOST=""
DIRECT_SSH_JUMP_HOST=""
SSH_TRANSPORT_ARGS=(-o ConnectTimeout=15)
if [[ -n "${AGLIT_MANAGED_SSH_JUMP_HOST:-}" ]]; then
  SSH_TRANSPORT_ARGS+=(-J "$AGLIT_MANAGED_SSH_JUMP_HOST")
fi
DIRECT_VM_NAME=""
VM_DISPLAY="${AGLIT_MANAGED_MAC_VM_DISPLAY:-1440x900px}"
VM_CPU_COUNT="${AGLIT_MANAGED_MAC_VM_CPU_COUNT:-auto}"
VM_DISK_SIZE_GB="${AGLIT_MANAGED_MAC_VM_DISK_SIZE_GB:-200}"
DEPLOY_WORK_DIR="${AGLIT_DEPLOY_WORK_DIR:-$HOME/.aglit-ai/deploy/aglit-ai}"
DEPLOY_RELEASE_DIR="${AGLIT_RELEASE_DIR:-$DEPLOY_WORK_DIR/release}"
if [[ "$DEPLOY_RELEASE_DIR" != /* ]]; then DEPLOY_RELEASE_DIR="$DEPLOY_WORK_DIR/$DEPLOY_RELEASE_DIR"; fi
SOURCE_APP="${AGLIT_MANAGED_MAC_SOURCE_APP:-$DEPLOY_RELEASE_DIR/mac-arm64/Aglit AI.app}"
SOURCE_APP_EXPLICIT=0
if [[ -n "${AGLIT_MANAGED_MAC_SOURCE_APP:-}" ]]; then SOURCE_APP_EXPLICIT=1; fi
SKIP_APP_INSTALL=0
PERMISSIONS_ONLY=0
REQUIRE_EXTENSION=0
CODEX_PROXY_ONLY=0
MODEL_GATEWAY_URL="https://console.aglit.ai"
CHROME_ENROLLMENT_ONLY=0
CHROME_ENROLLMENT_TOKEN_FILE="${AGLIT_CHROME_ENROLLMENT_TOKEN_FILE:-}"

shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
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
    --ssh-host)
      DIRECT_SSH_HOST="${2:-}"
      shift 2
      ;;
    --ssh-jump-host)
      if [[ -z "${2:-}" || "${2:-}" == -* ]]; then
        echo "SSH jump host requires a user@host or host value." >&2
        exit 1
      fi
      SSH_TRANSPORT_ARGS+=(-J "$2")
      DIRECT_SSH_JUMP_HOST="$2"
      export AGLIT_MANAGED_SSH_JUMP_HOST="$2"
      shift 2
      ;;
    --vm-name)
      DIRECT_VM_NAME="${2:-}"
      shift 2
      ;;
    --display)
      VM_DISPLAY="${2:-}"
      shift 2
      ;;
    --cpu)
      VM_CPU_COUNT="${2:-}"
      shift 2
      ;;
    --disk-size-gb)
      VM_DISK_SIZE_GB="${2:-}"
      shift 2
      ;;
    --source-app)
      SOURCE_APP="${2:-}"
      SOURCE_APP_EXPLICIT=1
      shift 2
      ;;
    --skip-app-install)
      SKIP_APP_INSTALL=1
      shift
      ;;
    --chrome-enrollment-token-file)
      CHROME_ENROLLMENT_TOKEN_FILE="${2:-}"
      shift 2
      ;;
    --chrome-enrollment-only)
      CHROME_ENROLLMENT_ONLY=1
      SKIP_APP_INSTALL=1
      shift
      ;;
    --permissions-only)
      PERMISSIONS_ONLY=1
      SKIP_APP_INSTALL=1
      shift
      ;;
    --require-extension)
      REQUIRE_EXTENSION=1
      shift
      ;;
    --codex-proxy-only)
      CODEX_PROXY_ONLY=1
      SKIP_APP_INSTALL=1
      shift
      ;;
    --model-gateway-url)
      MODEL_GATEWAY_URL="${2:-}"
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

case "$MODEL_GATEWAY_URL" in
  https://*|http://127.0.0.1:*) ;;
  *) echo "Model gateway requires HTTPS or a loopback candidate forward." >&2; exit 1 ;;
esac

if [[ "$CODEX_PROXY_ONLY" == "1" && ( "$PERMISSIONS_ONLY" == "1" || "$CHROME_ENROLLMENT_ONLY" == "1" || -n "$DIRECT_SSH_HOST" ) ]]; then
  echo "Model proxy recovery requires a registry target and cannot be combined with other recovery modes." >&2
  exit 1
fi

if [[ "$CHROME_ENROLLMENT_ONLY" == "1" && ( -z "$CHROME_ENROLLMENT_TOKEN_FILE" || "$PERMISSIONS_ONLY" == "1" ) ]]; then
  echo "Chrome enrollment mode requires a token file and cannot be combined with permissions-only." >&2
  exit 1
fi
if [[ "$REQUIRE_EXTENSION" == "1" && "$PERMISSIONS_ONLY" != "1" ]]; then
  echo "Extension verification requires --permissions-only." >&2
  exit 1
fi
if [[ -n "$CHROME_ENROLLMENT_TOKEN_FILE" && ( ! -f "$CHROME_ENROLLMENT_TOKEN_FILE" || ! -r "$CHROME_ENROLLMENT_TOKEN_FILE" ) ]]; then
  echo "Chrome enrollment token must be a readable regular file." >&2
  exit 1
fi

DIRECT_TARGET=0
if [[ -n "$DIRECT_SSH_HOST" || -n "$DIRECT_VM_NAME" ]]; then
  DIRECT_TARGET=1
fi

if [[ "$DIRECT_TARGET" == "1" ]]; then
  if [[ -z "$DIRECT_SSH_HOST" || -z "$DIRECT_VM_NAME" ]]; then
    echo "Direct bootstrap requires both --ssh-host and --vm-name" >&2
    usage >&2
    exit 1
  fi
  if [[ -n "$HOST_ID" || -n "$TARGET_DEVICE_ID" ]]; then
    echo "Use direct --ssh-host/--vm-name or registry --host-id/--device-id, not both" >&2
    usage >&2
    exit 1
  fi
  if [[ "$SKIP_APP_INSTALL" != "1" ]]; then
    echo "Direct pre-registry bootstrap requires --skip-app-install. Use managed deploy after registry targeting is verified." >&2
    exit 1
  fi
fi

if [[ "$DIRECT_TARGET" != "1" && -z "$HOST_ID" && -z "$TARGET_DEVICE_ID" ]]; then
  echo "Either --host-id, --device-id, or direct --ssh-host/--vm-name is required" >&2
  usage >&2
  exit 1
fi
if [[ "$DIRECT_TARGET" != "1" && -n "$HOST_ID" && -n "$TARGET_DEVICE_ID" ]]; then
  echo "Use either --host-id or --device-id, not both" >&2
  usage >&2
  exit 1
fi
if [[ -n "$VM_CPU_COUNT" && "$VM_CPU_COUNT" != "auto" && ! "$VM_CPU_COUNT" =~ ^[0-9]+$ ]]; then
  echo "--cpu must be an integer or auto" >&2
  exit 1
fi
if [[ -n "$VM_DISK_SIZE_GB" && ! "$VM_DISK_SIZE_GB" =~ ^[0-9]+$ ]]; then
  echo "--disk-size-gb must be an integer" >&2
  exit 1
fi

if [[ -n "$SOURCE_APP" && "$SOURCE_APP" != /* ]]; then
  SOURCE_APP="$ROOT_DIR/$SOURCE_APP"
fi

if [[ "$DIRECT_TARGET" != "1" && "$SKIP_APP_INSTALL" != "1" ]]; then
  prepare_args=()
  if [[ -n "$TARGET_DEVICE_ID" ]]; then
    prepare_args+=(--device-id "$TARGET_DEVICE_ID")
  else
    prepare_args+=(--host-id "$HOST_ID")
  fi
  node "$ROOT_DIR/scripts/deploy/prepare-managed-mac-deployer.mjs" "${prepare_args[@]}" --require-signing
fi

if [[ "$SKIP_APP_INSTALL" != "1" ]]; then
  current_commit="$(git -C "$ROOT_DIR" rev-parse HEAD)"
  source_commit="$(node -e 'try { process.stdout.write(require(process.argv[1]).gitCommit || "") } catch {}' "$SOURCE_APP/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json")"
  if [[ "$SOURCE_APP_EXPLICIT" == "0" && ( ! -d "$SOURCE_APP" || "$source_commit" != "$current_commit" ) ]]; then
    echo "Building current signed managed Mac baseline..."
    build_args=(--managed-rollout --managed-full-bundle --build-only --skip-checks --no-pull)
    if [[ -n "$TARGET_DEVICE_ID" ]]; then
      build_args+=(--managed-device "$TARGET_DEVICE_ID")
    else
      build_args+=(--managed-host "$HOST_ID")
    fi
    (cd "$ROOT_DIR" && npm exec --yes --package=pnpm@12.6.0 -- node "$ROOT_DIR/packages/desktop-app/scripts/deploy.js" "${build_args[@]}")
  fi
  if [[ ! -d "$SOURCE_APP" ]]; then
    echo "Managed Mac bootstrap did not produce a bundle at: $SOURCE_APP" >&2
    exit 1
  fi
  if ! /usr/bin/codesign --verify --deep --strict "$SOURCE_APP"; then
    echo "Managed Mac bootstrap requires a complete locally signed bundle: $SOURCE_APP" >&2
    exit 1
  fi
fi

if [[ "$DIRECT_TARGET" == "1" ]]; then
  TAILSCALE_HOST="$DIRECT_SSH_HOST"
  if [[ "$TAILSCALE_HOST" != *@* ]]; then
    TAILSCALE_HOST="aglit@$TAILSCALE_HOST"
  fi
  GUEST_TARGETS_B64="$(
    node -e '
const target = {
  deviceId: "",
  deviceName: process.argv[1],
  vmName: process.argv[1],
  remotePort: 49118,
  emailTaskTriggersEnabled: false,
  managedWorkspaceIds: [],
  deviceIdentity: null,
};
process.stdout.write(Buffer.from(JSON.stringify([target]), "utf8").toString("base64"));
' "$DIRECT_VM_NAME"
  )"
  GUEST_TARGET_LABELS="$DIRECT_VM_NAME [$DIRECT_VM_NAME]"
else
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
fi

if [[ -z "$TAILSCALE_HOST" || -z "$GUEST_TARGETS_B64" ]]; then
  echo "Managed Mac registry resolution did not return a host and guest targets." >&2
  exit 1
fi

echo "Bootstrap host: $TAILSCALE_HOST"
echo "Guest targets: $GUEST_TARGET_LABELS"
echo "Display: ${VM_DISPLAY:-unchanged}"
echo "CPU: ${VM_CPU_COUNT:-unchanged}"
echo "Disk size: ${VM_DISK_SIZE_GB:-unchanged} GiB"
echo "Permissions only: $PERMISSIONS_ONLY"
echo "Host transport: ssh"

echo "Ensuring managed host has a user-space python3 (not the Xcode CLT stub)..."
ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" 'bash -s' < "$ROOT_DIR/scripts/deploy/ensure-managed-mac-host-python.sh"

CHROME_ENROLLMENT_TOKEN_REMOTE=""
if [[ -n "$CHROME_ENROLLMENT_TOKEN_FILE" ]]; then
  CHROME_ENROLLMENT_TOKEN_REMOTE="$(ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" 'umask 077; mktemp /tmp/aglit-chrome-enrollment.XXXXXX')"
  trap 'ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "rm -f -- $(shell_quote "$CHROME_ENROLLMENT_TOKEN_REMOTE")" >/dev/null 2>&1 || true' EXIT
  ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "cat > $(shell_quote "$CHROME_ENROLLMENT_TOKEN_REMOTE")" < "$CHROME_ENROLLMENT_TOKEN_FILE"
fi

CODEX_SETUP_TAR_REMOTE="/tmp/aglit-codex-proxy-setup-$$.tar"
TCC_SETUP_SCRIPT_REMOTE="/tmp/aglit-managed-macos-tcc-$$.py"
KEYCHAIN_SETUP_SCRIPT_REMOTE="/tmp/aglit-managed-macos-login-keychain-$$.py"
ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "cat > $(shell_quote "$KEYCHAIN_SETUP_SCRIPT_REMOTE")" \
  < "$ROOT_DIR/scripts/deploy/managed-macos-login-keychain.py"
echo "Uploading managed macOS permission setup to host..."
ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "cat > $(shell_quote "$TCC_SETUP_SCRIPT_REMOTE")" \
  < "$ROOT_DIR/scripts/deploy/managed-macos-tcc.py"
if [[ "$PERMISSIONS_ONLY" != "1" && "$CHROME_ENROLLMENT_ONLY" != "1" ]]; then
  echo "Uploading Codex proxy setup bundle to host..."
  COPYFILE_DISABLE=1 tar -C "$ROOT_DIR" -cf - \
    scripts/install/install-codex-proxy-wrapper.sh \
    scripts/tools/codex-proxy-wrapper.zsh \
    scripts/tools/aglit-codex-signed-proxy.js \
    packages/model-proxy-service/package.json | ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "cat > $(shell_quote "$CODEX_SETUP_TAR_REMOTE")"
fi

remote_env_cmd="$(
  printf 'PATH="$HOME/.local/bin:$PATH" HOST_BOOTSTRAP_GUEST_TARGETS_B64=%q HOST_BOOTSTRAP_VM_DISPLAY=%q HOST_BOOTSTRAP_VM_CPU_COUNT=%q HOST_BOOTSTRAP_VM_DISK_SIZE_GB=%q HOST_BOOTSTRAP_CODEX_SETUP_TAR_PATH=%q HOST_BOOTSTRAP_TCC_SETUP_SCRIPT_PATH=%q HOST_BOOTSTRAP_PERMISSIONS_ONLY=%q HOST_BOOTSTRAP_REQUIRE_EXTENSION=%q HOST_BOOTSTRAP_CHROME_ENROLLMENT_ONLY=%q HOST_BOOTSTRAP_CHROME_ENROLLMENT_TOKEN_PATH=%q HOST_BOOTSTRAP_CODEX_PROXY_ONLY=%q python3 -' \
    "$GUEST_TARGETS_B64" \
    "$VM_DISPLAY" \
    "$VM_CPU_COUNT" \
    "$VM_DISK_SIZE_GB" \
    "$CODEX_SETUP_TAR_REMOTE" \
    "$TCC_SETUP_SCRIPT_REMOTE" \
    "$PERMISSIONS_ONLY" \
    "$REQUIRE_EXTENSION" \
    "$CHROME_ENROLLMENT_ONLY" \
    "$CHROME_ENROLLMENT_TOKEN_REMOTE" \
    "$CODEX_PROXY_ONLY"
)"
remote_env_cmd="HOST_BOOTSTRAP_MODEL_GATEWAY_URL=$(shell_quote "$MODEL_GATEWAY_URL") $remote_env_cmd"
remote_env_cmd="HOST_BOOTSTRAP_KEYCHAIN_SETUP_SCRIPT_PATH=$(shell_quote "$KEYCHAIN_SETUP_SCRIPT_REMOTE") $remote_env_cmd"
BLACKHOLE_SETUP_B64="$(node -e 'process.stdout.write(Buffer.from(require(process.argv[1]).blackHoleGuestInstallCommand("automatic"), "utf8").toString("base64"))' "$ROOT_DIR/packages/host-setup-shared/src/contracts/guest-blackhole-installer.cjs")"
remote_env_cmd="HOST_BOOTSTRAP_BLACKHOLE_SETUP_B64=$(shell_quote "$BLACKHOLE_SETUP_B64") $remote_env_cmd"

ssh "${SSH_TRANSPORT_ARGS[@]}" "$TAILSCALE_HOST" "$remote_env_cmd" <<'PY'
import base64
import contextlib
import fcntl
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

guest_targets = json.loads(
    base64.b64decode(os.environ['HOST_BOOTSTRAP_GUEST_TARGETS_B64']).decode('utf-8')
)
vm_display = os.environ.get('HOST_BOOTSTRAP_VM_DISPLAY', '1440x900px').strip()
vm_cpu_count = os.environ.get('HOST_BOOTSTRAP_VM_CPU_COUNT', 'auto').strip()
vm_disk_size_gb = os.environ.get('HOST_BOOTSTRAP_VM_DISK_SIZE_GB', '200').strip()
codex_setup_tar_path = os.environ.get('HOST_BOOTSTRAP_CODEX_SETUP_TAR_PATH', '').strip()
tcc_setup_script_path = os.environ.get('HOST_BOOTSTRAP_TCC_SETUP_SCRIPT_PATH', '').strip()
permissions_only = os.environ.get('HOST_BOOTSTRAP_PERMISSIONS_ONLY', '0').strip() == '1'
codex_proxy_only = os.environ.get('HOST_BOOTSTRAP_CODEX_PROXY_ONLY') == '1'
model_gateway_url = os.environ['HOST_BOOTSTRAP_MODEL_GATEWAY_URL']
chrome_enrollment_only = os.environ.get('HOST_BOOTSTRAP_CHROME_ENROLLMENT_ONLY') == '1'
chrome_enrollment_token_path = os.environ.get('HOST_BOOTSTRAP_CHROME_ENROLLMENT_TOKEN_PATH', '')
blackhole_setup_source = base64.b64decode(os.environ['HOST_BOOTSTRAP_BLACKHOLE_SETUP_B64']).decode('utf-8')
tart_run_extra_args = shlex.split(os.environ.get('AGLIT_TART_RUN_EXTRA_ARGS', '').strip())

if not guest_targets:
    raise SystemExit('No managed Mac guest targets resolved for bootstrap.')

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

def require_installed_guest_vms():
    listed = subprocess.run(
        [tart, 'list', '--format', 'json'],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    names = set()
    if listed.returncode == 0:
        try:
            payload = json.loads(listed.stdout.decode('utf-8') or '[]')
            names = {
                str(entry.get('Name') or '').strip()
                for entry in payload
                if isinstance(entry, dict)
            }
        except Exception:
            names = set()
    missing = [
        str(target.get('vmName') or '').strip()
        for target in guest_targets
        if str(target.get('vmName') or '').strip() and str(target.get('vmName') or '').strip() not in names
    ]
    if missing:
        raise RuntimeError(
            'Tart VM(s) missing on this host: '
            + ', '.join(missing)
            + '. Install macOS into the Tart VM, complete first login, and enable guest SSH before bootstrap. '
            + 'For an intentional captured-image restore, use pnpm run restore:managed-mac -- --target-host <host>'
        )

require_installed_guest_vms()

TART_LOCKED_SUBCOMMANDS = {'exec', 'get', 'set', 'stop'}

def tart_lock_path(vm_name):
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', '-', vm_name)
    return os.path.join('/tmp', f'aglit-tart-{safe_name}.lock')

@contextlib.contextmanager
def maybe_tart_cli_lock(cmd):
    if len(cmd) >= 3 and cmd[0] == tart and cmd[1] in TART_LOCKED_SUBCOMMANDS:
        vm_name = cmd[3] if cmd[1] == 'exec' and cmd[2] == '-i' else cmd[2]
        os.makedirs('/tmp', exist_ok=True)
        with open(tart_lock_path(vm_name), 'w', encoding='utf-8') as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        return
    yield

def run(cmd, *, input_text=None, input_bytes=None, timeout=None, check=True):
    if input_text is not None and input_bytes is not None:
        raise RuntimeError('run received both input_text and input_bytes')
    with maybe_tart_cli_lock(cmd):
        result = subprocess.run(
            cmd,
            input=input_bytes if input_bytes is not None else (None if input_text is None else input_text.encode('utf-8')),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    if check and result.returncode != 0:
        command = ' '.join(shlex.quote(part) for part in cmd)
        stdout_text = result.stdout.decode(errors='replace')[:600]
        stderr_text = result.stderr.decode(errors='replace')[:600]
        raise RuntimeError(
            f'command failed ({result.returncode}): {command}\nstdout={stdout_text}\nstderr={stderr_text}'
        )
    return result

def tart_get(vm_name):
    result = run([tart, 'get', vm_name, '--format', 'json'])
    return json.loads(result.stdout.decode('utf-8'))

def wait_until_vm_stopped(vm_name, timeout_s=90):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        info = tart_get(vm_name)
        if info.get('Running') is not True:
            return
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to stop.')

def stop_vm_if_running(vm_name):
    info = tart_get(vm_name)
    if info.get('Running') is True:
        print(f'  stopping {vm_name} before bootstrap sizing change')
        run([tart, 'stop', vm_name], timeout=90)
        wait_until_vm_stopped(vm_name)

def ensure_vm_display(vm_name):
    if not vm_display:
        return
    info = tart_get(vm_name)
    if str(info.get('Display') or '').strip().lower() == vm_display.lower():
        run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)
        return
    stop_vm_if_running(vm_name)
    run([tart, 'set', vm_name, '--display', vm_display], timeout=60)
    run([tart, 'set', vm_name, '--no-display-refit'], timeout=60, check=False)

def resolve_vm_cpu_count():
    if not vm_cpu_count:
        return None
    if vm_cpu_count.lower() == 'auto':
        host_cpu_count = os.cpu_count() or 2
        return max(1, host_cpu_count - 1)
    target_cpu = int(vm_cpu_count)
    if target_cpu <= 0:
        return None
    return target_cpu

def ensure_vm_cpu_count(vm_name):
    target_cpu = resolve_vm_cpu_count()
    if target_cpu is None:
        return
    info = tart_get(vm_name)
    if int(info.get('CPU') or 0) == target_cpu:
        return
    stop_vm_if_running(vm_name)
    run([tart, 'set', vm_name, '--cpu', str(target_cpu)], timeout=60)

def ensure_vm_disk_size(vm_name):
    if not vm_disk_size_gb:
        return
    target_gb = int(vm_disk_size_gb)
    if target_gb <= 0:
        return
    stop_vm_if_running(vm_name)
    run([tart, 'set', vm_name, '--disk-size', str(target_gb)], timeout=5 * 60)

def tart_shell(vm_name, script, *, timeout=None, check=True):
    return run(guest_ssh_command(vm_name, script), timeout=timeout, check=check)

def tart_shell_input(vm_name, script, input_text=None, input_bytes=None, *, timeout=None, check=True):
    return run(
        guest_ssh_command(vm_name, script),
        input_text=input_text,
        input_bytes=input_bytes,
        timeout=timeout,
        check=check,
    )

def guest_ssh_command(vm_name, script):
    ip = guest_ip(vm_name)
    return [
        'ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
        '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=4', f'admin@{ip}',
        '/bin/sh -lc ' + shlex.quote(script),
    ]

def guest_ip(vm_name):
    ip = run([tart, 'ip', vm_name], timeout=15).stdout.decode('utf-8').strip()
    if not re.fullmatch(r'[0-9a-fA-F:.]+', ip):
        raise RuntimeError(f'Tart did not report a guest IP for {vm_name}: {ip[:100]}')
    return ip

def ensure_host_chrome():
    app = '/Applications/Google Chrome.app'
    executable = os.path.join(app, 'Contents/MacOS/Google Chrome')
    if not os.path.isfile(executable):
        with tempfile.TemporaryDirectory(prefix='aglit-chrome-bootstrap-') as temporary:
            dmg = os.path.join(temporary, 'googlechrome.dmg')
            mount = os.path.join(temporary, 'mounted')
            os.mkdir(mount)
            for url in (
                'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',
                'https://dl.google.com/chrome/mac/stable/GGRO/googlechrome.dmg',
            ):
                if run(['curl', '-fL', '--retry', '3', '--connect-timeout', '20', '-o', dmg, url], timeout=180, check=False).returncode == 0:
                    break
            if not os.path.isfile(dmg) or os.path.getsize(dmg) == 0:
                raise RuntimeError('Google Chrome download failed on managed host')
            run(['hdiutil', 'attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount], timeout=60)
            try:
                run(['sudo', '-n', 'ditto', os.path.join(mount, 'Google Chrome.app'), app], timeout=180)
            finally:
                run(['hdiutil', 'detach', mount, '-quiet'], timeout=30, check=False)
    run(['codesign', '--verify', '--deep', '--strict', app], timeout=60)

def ensure_guest_chrome(vm_name):
    app = '/Applications/Google Chrome.app'
    executable = os.path.join(app, 'Contents/MacOS/Google Chrome')
    if tart_shell(vm_name, 'test -x ' + shlex.quote(executable), timeout=15, check=False).returncode != 0:
        ensure_host_chrome()
        ip = guest_ip(vm_name)
        ssh_transport = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=10'
        run(['rsync', '-aE', '-e', ssh_transport, app, f'admin@{ip}:/Applications/'], timeout=300)
    tart_shell(vm_name, 'codesign --verify --deep --strict ' + shlex.quote(app), timeout=60)
    print(f'  Google Chrome installed and signed for {vm_name}')

def ensure_guest_blackhole(vm_name):
    # Execute only through the already selected guest transport, never on this
    # bootstrap controller or the physical Tart host. The program also rejects
    # non-virtual macOS before creating files or invoking an installer.
    result = tart_shell_input(vm_name, '/bin/sh -s', input_text=blackhole_setup_source, timeout=180)
    receipt = json.loads(result.stdout.decode('utf-8'))
    if (not isinstance(receipt, dict)
            or set(receipt) != {'state', 'version', 'installedByBootstrap', 'restartRequired'}
            or receipt.get('state') != 'installed'
            or not isinstance(receipt.get('version'), str)
            or not re.fullmatch(r'[0-9.]{1,128}', receipt['version'])
            or not isinstance(receipt.get('installedByBootstrap'), bool)
            or not isinstance(receipt.get('restartRequired'), bool)):
        raise RuntimeError('Invalid guest microphone cable setup receipt')
    print(f'  BlackHole 2ch {receipt["version"]} verified inside {vm_name}')
    if receipt['restartRequired']:
        print('  Save guest work and restart it during setup before validating microphone forwarding.')

def ensure_guest_github_cli(vm_name):
    # Use host Python for verified downloads: a fresh guest may not have CLT Python.
    import hashlib, re, tempfile, urllib.request, zipfile
    existing = tart_shell(vm_name, r"""
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if command -v gh >/dev/null 2>&1; then
    gh --version
elif command -v brew >/dev/null 2>&1; then
    HOMEBREW_NO_AUTO_UPDATE=1 brew install gh && gh --version
else
    exit 10
fi
""", timeout=300, check=False)
    if existing.returncode == 0:
        return
    if existing.returncode != 10:
        raise RuntimeError('Existing GitHub CLI or Homebrew installation failed')
    machine = tart_shell(vm_name, 'uname -m', timeout=15).stdout.decode().strip()
    arch = {'arm64': 'arm64', 'x86_64': 'amd64'}.get(machine)
    if not arch:
        raise RuntimeError('Unsupported GitHub CLI architecture')
    request = urllib.request.Request('https://api.github.com/repos/cli/cli/releases/latest', headers={'User-Agent': 'aglit-managed-bootstrap'})
    with urllib.request.urlopen(request, timeout=30) as response:
        release = json.load(response)
    version = release.get('tag_name', '')
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', version):
        raise RuntimeError('Invalid official GitHub CLI release')
    name = 'gh_' + version[1:] + '_macOS_' + arch
    assets = [asset for asset in release.get('assets', []) if asset.get('name') == name + '.zip']
    if len(assets) != 1 or not re.fullmatch(r'sha256:[a-f0-9]{64}', assets[0].get('digest', '')):
        raise RuntimeError('Official GitHub CLI checksum unavailable')
    asset = assets[0]
    url = 'https://github.com/cli/cli/releases/download/' + version + '/' + name + '.zip'
    if asset.get('browser_download_url') != url:
        raise RuntimeError('Unexpected GitHub CLI download origin')
    with tempfile.TemporaryFile() as archive:
        with urllib.request.urlopen(url, timeout=60) as response:
            shutil.copyfileobj(response, archive)
        archive.seek(0)
        if hashlib.sha256(archive.read()).hexdigest() != asset['digest'][7:]:
            raise RuntimeError('GitHub CLI checksum mismatch')
        with zipfile.ZipFile(archive) as bundle:
            binary = bundle.read(name + '/bin/gh')
    tart_shell_input(vm_name, r"""
set -eu
binary=$(mktemp /tmp/aglit-gh.XXXXXX)
trap 'rm -f "$binary"' EXIT
cat > "$binary"
sudo -n mkdir -p /usr/local/bin
sudo -n install -m 755 "$binary" /usr/local/bin/gh
/usr/local/bin/gh --version
""", input_bytes=binary, timeout=60)

def start_tart_vm(vm_name, *, use_vnc=False):
    # Aglit owns the device display and input surface. Keep Tart's native
    # window out of both normal startup and the existing VNC setup transport.
    args = [tart, 'run', '--no-graphics']
    args.extend(arg for arg in tart_run_extra_args if arg != '--no-graphics')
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
            run([tart, 'stop', vm_name], timeout=90)
            wait_until_vm_stopped(vm_name)
    start_tart_vm(vm_name)
    deadline = time.time() + 180
    while time.time() < deadline:
        try:
            info = tart_get(vm_name)
            if info.get('Running') is True:
                tart_shell(vm_name, 'true', timeout=10)
                return
        except Exception:
            pass
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart VM "{vm_name}" to boot.')

def stop_stale_dev_runtime_port_collisions(vm_name):
    # macOS can reopen an Electron dev app that was running when Tart stopped the guest. Without
    # its original dev-shell environment that restored process can bind the managed generation
    # ports, consume gigabytes, and make the packaged supervisor probe an unrelated runtime. Stop
    # only the exact dev bundle when it owns a managed runtime port; Chrome and valid dev servers
    # remain untouched.
    result = tart_shell(
        vm_name,
        r'''
set -e
stopped=""
for pid in $(ps axo pid=,command= | awk 'index($0, "/packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app/Contents/MacOS/Electron") { print $1 }'); do
  if /usr/sbin/lsof -Pan -p "$pid" -iTCP -sTCP:LISTEN 2>/dev/null |
    awk -F: 'NF > 1 { port=$NF + 0; if (port >= 49117 && port <= 49398) found=1 } END { exit(found ? 0 : 1) }'; then
    kill -TERM "$pid" 2>/dev/null || true
    stopped="$stopped $pid"
  fi
done
if [ -n "$stopped" ]; then
  sleep 2
  printf 'stopped stale dev runtime port owner(s):%s\n' "$stopped"
fi
''',
        timeout=15,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.decode(errors='replace').strip()
        print(f'  stale dev runtime collision cleanup warning for {vm_name}: {detail or result.returncode}')
        return
    output = result.stdout.decode(errors='replace').strip()
    if output:
        print(f'  {output}')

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

def wait_for_guest_agent(vm_name, timeout_s=180):
    deadline = time.time() + timeout_s
    last_error = 'guest agent not ready'
    while time.time() < deadline:
        try:
            info = tart_get(vm_name)
            if info.get('Running') is True:
                tart_shell(vm_name, 'true', timeout=10)
                return
        except Exception as exc:
            last_error = str(exc)
        time.sleep(2)
    raise RuntimeError(f'Timed out waiting for Tart guest agent in "{vm_name}" to boot: {last_error}')

def recover_guest_display_capture(vm_name, reason):
    print(f'  capture preflight failed for {vm_name}; restarting Tart display surface: {reason}')
    run([tart, 'stop', vm_name], timeout=90, check=False)
    wait_until_vm_stopped(vm_name)
    if vm_display:
        run([tart, 'set', vm_name, '--display', vm_display], timeout=60)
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

def unlock_guest_login_keychain(vm_name):
    helper = os.environ.get('HOST_BOOTSTRAP_KEYCHAIN_SETUP_SCRIPT_PATH', '')
    with open(helper, 'rb') as handle:
        encoded = base64.b64encode(handle.read()).decode('ascii')
    command = 'import base64; exec(compile(base64.b64decode(' + repr(encoded) + '), "<managed-login-keychain>", "exec"))'
    result = tart_shell(vm_name, 'sudo -n launchctl asuser "$(/usr/bin/stat -f %u /dev/console)" /usr/bin/python3 -c ' + shlex.quote(command), timeout=30)
    print('  login keychain readiness: ' + result.stdout.decode(errors='replace').strip())

def seed_guest_permissions(vm_name):
    if not tcc_setup_script_path or not os.path.isfile(tcc_setup_script_path):
        raise RuntimeError(f'Missing managed macOS permission setup script: {tcc_setup_script_path}')
    with open(tcc_setup_script_path, 'rb') as handle:
        permission_script = handle.read()
    permission_script_b64 = base64.b64encode(permission_script).decode('ascii')
    python_bootstrap = (
        'import base64, sys; '
        'encoded = sys.argv[1]; '
        'sys.argv = [sys.argv[0], *sys.argv[2:]]; '
        'exec(compile(base64.b64decode(encoded), "<managed-macos-tcc>", "exec"))'
    )
    result = tart_shell(
        vm_name,
        f'/usr/bin/python3 -c {shlex.quote(python_bootstrap)} '
        f'{shlex.quote(permission_script_b64)} --app "/Applications/Aglit AI.app" --grant-system-services --require-native-codex '
        f'--install-native-consent-helper-source {shlex.quote(permission_script_b64)}',
        timeout=120,
    )
    output = result.stdout.decode(errors='replace').strip()
    if not output:
        raise RuntimeError(f'Managed macOS permission setup returned no verification output for {vm_name}')
    status = json.loads(output.splitlines()[-1])
    if (status.get('success') is not True or not status.get('expectedSystemGrants')
            or status.get('systemGrants') != status.get('expectedSystemGrants')):
        raise RuntimeError(f'Managed macOS system permissions are incomplete for {vm_name}')
    if status.get('permissionsChanged') or status.get('repairedSupervisorIdentity'):
        tart_shell(
            vm_name,
            'if launchctl print "gui/$(id -u)/ai.aglit.desktop.managed" >/dev/null 2>&1; then '
            'launchctl kickstart -k "gui/$(id -u)/ai.aglit.desktop.managed"; fi',
            timeout=30,
        )
    print(f'  managed TCC permissions verified for {vm_name}: {status["systemGrants"]} system grants')

def verify_guest_chrome_extension(vm_name):
    # Native Codex uses the Store extension, not the retired unpacked Aglit bridge.
    # This gate proves installation/enablement; actual control still needs device acceptance.
    script = r'''
import json
import pathlib
import plistlib
extension_id = 'hehggadaopoacecdllhhajmbjkdcmajg'
policy_path = pathlib.Path('/Library/Managed Preferences/com.google.Chrome.plist')
with policy_path.open('rb') as handle:
    policy = plistlib.load(handle)
record = (policy.get('ExtensionSettings') or {}).get(extension_id) or {}
if record.get('installation_mode') != 'force_installed':
    raise RuntimeError('Native Codex mandatory extension policy is missing')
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

def apply_guest_macos_vm_optimizations(target):
    policy = target.get('macosVmOptimizations')
    if not isinstance(policy, dict) or policy.get('disableWifiDaemon') is not True:
        return
    vm_name = target.get('vmName')
    result = tart_shell(
        vm_name,
        r'''
set -e
label="com.apple.airportd"
sudo -n launchctl disable "system/$label"
sudo -n launchctl bootout "system/$label" >/dev/null 2>&1 || true
if ! sudo -n launchctl print-disabled system | /usr/bin/grep -F "\"$label\" => disabled" >/dev/null; then
  printf 'Failed to persist disabled launchd state for %s\n' "$label" >&2
  exit 65
fi
''',
        timeout=20,
    )
    output = result.stdout.decode(errors='replace').strip()
    if output:
        print(output)
    print(f'  disabled unused Wi-Fi daemon for {vm_name}')

def bootstrap_guest_policy(vm_name):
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
# Tart guests default to kern.ipc.somaxconn=128, same as a stock Mac, which is too
# small for cloudflared + one remote tab. Persist 1024 across reboot.
sudo sysctl -w kern.ipc.somaxconn=1024 >/dev/null
sudo mkdir -p /Library/LaunchDaemons
sudo tee /Library/LaunchDaemons/ai.aglit.sysctl.plist >/dev/null <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.aglit.sysctl</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/sbin/sysctl</string>
    <string>kern.ipc.somaxconn=1024</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
PLIST
sudo launchctl bootout system/ai.aglit.sysctl >/dev/null 2>&1 || true
sudo launchctl bootstrap system /Library/LaunchDaemons/ai.aglit.sysctl.plist >/dev/null 2>&1 || sudo launchctl load -w /Library/LaunchDaemons/ai.aglit.sysctl.plist >/dev/null 2>&1 || true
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
launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$uid" "$plist" || launchctl load -w "$plist" || true
launchctl kickstart -k "gui/$uid/$label" >/dev/null 2>&1 || true
/usr/bin/python3 <<'TART_TCC_PY'
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path

tart_agent = Path("/opt/homebrew/bin/tart-guest-agent")
aglit_app = Path("/Applications/Aglit AI.app")
capture_helper = aglit_app / "Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app"
tcc_db = Path.home() / "Library/Application Support/com.apple.TCC/TCC.db"

def code_requirement_blob(target):
    if not target.exists():
        return None
    result = subprocess.run(
        ["/usr/bin/codesign", "-dr", "-", str(target)],
        capture_output=True,
        text=True,
        check=True,
    )
    requirement_line = next(
        (line for line in result.stderr.splitlines() if "designated => " in line),
        None,
    )
    if requirement_line is None:
        raise RuntimeError(f"no designated requirement for {target}")
    requirement = requirement_line.split("designated => ", 1)[1]
    with tempfile.NamedTemporaryFile() as blob_file:
        subprocess.run(
            ["/usr/bin/csreq", f"-r={requirement}", "-b", blob_file.name],
            check=True,
        )
        return Path(blob_file.name).read_bytes()

if tcc_db.exists():
    try:
        app_csreq = code_requirement_blob(aglit_app)
        helper_csreq = code_requirement_blob(capture_helper)
        tart_csreq = code_requirement_blob(tart_agent)
        con = sqlite3.connect(str(tcc_db), timeout=5)
        try:
            grants = []
            if tart_agent.exists():
                grants.append(
                    ("kTCCServiceScreenCapture", str(tart_agent), 1, 0, "UNUSED", tart_csreq)
                )
            # Grant the stable signed helper identity so immutable generation paths do
            # not prompt again after each managed desktop promotion.
            grants.extend(
                [
                    (
                        "kTCCServiceScreenCapture",
                        "ai.aglit.desktop",
                        0,
                        0,
                        "UNUSED",
                        app_csreq,
                    ),
                    (
                        "kTCCServiceScreenCapture",
                        "ai.aglit.desktop.screen-capture-helper",
                        0,
                        0,
                        "UNUSED",
                        helper_csreq,
                    ),
                    (
                        "kTCCServiceAccessibility",
                        "ai.aglit.desktop",
                        0,
                        0,
                        "UNUSED",
                        app_csreq,
                    ),
                    (
                        "kTCCServiceAppleEvents",
                        "ai.aglit.desktop",
                        0,
                        0,
                        "com.apple.systemevents",
                        app_csreq,
                    ),
                    (
                        "kTCCServiceAppleEvents",
                        "ai.aglit.desktop",
                        0,
                        0,
                        "com.google.Chrome",
                        app_csreq,
                    ),
                ]
            )
            for service, client, client_type, indirect_type, indirect_identifier, csreq in grants:
                con.execute(
                    """
                    delete from access
                    where service=? and client=? and indirect_object_identifier=?
                    """,
                    (service, client, indirect_identifier),
                )
                con.execute(
                    """
                    insert into access (
                        service,
                        client,
                        client_type,
                        auth_value,
                        auth_reason,
                        auth_version,
                        csreq,
                        policy_id,
                        indirect_object_identifier_type,
                        indirect_object_identifier,
                        indirect_object_code_identity,
                        flags,
                        last_modified
                    ) values (?, ?, ?, 2, 3, 1, ?, NULL, ?, ?, NULL, 0, ?)
                    """,
                    (
                        service,
                        client,
                        client_type,
                        csreq,
                        indirect_type,
                        indirect_identifier,
                        int(time.time()),
                    ),
                )
            con.commit()
            missing = []
            for service, client, _client_type, _indirect_type, indirect_identifier, _csreq in grants:
                row = con.execute(
                    """
                    select auth_value from access
                    where service=? and client=? and indirect_object_identifier=?
                    """,
                    (service, client, indirect_identifier),
                ).fetchone()
                if row is None or row[0] != 2:
                    missing.append(f"{service}:{client}:{indirect_identifier}")
            if missing:
                raise RuntimeError("missing grants after commit: " + ", ".join(missing))
        finally:
            con.close()
    except Exception as exc:
        print(f"warning: unable to seed managed macOS permissions: {exc}")
TART_TCC_PY
audio_label="ai.aglit.desktop.audio-output-guard"
audio_plist="$HOME/Library/LaunchAgents/$audio_label.plist"
launchctl bootout "gui/$uid/$audio_label" >/dev/null 2>&1 || true
rm -f "$audio_plist" "$HOME/Library/Application Support/Aglit AI/managed-audio-output-guard.sh"
/usr/bin/python3 <<'READABILITY_PY'
import os
import plistlib
import subprocess
from pathlib import Path

prefs_dir = Path.home() / "Library" / "Preferences"
prefs_dir.mkdir(parents=True, exist_ok=True)

def load_plist(domain):
    path = prefs_dir / f"{domain}.plist"
    if not path.exists():
        return path, {}
    try:
        with path.open("rb") as handle:
            loaded = plistlib.load(handle)
        return path, loaded if isinstance(loaded, dict) else {}
    except Exception:
        return path, {}

def save_plist(path, payload):
    with path.open("wb") as handle:
        plistlib.dump(payload, handle, sort_keys=True)

finder_path, finder = load_plist("com.apple.finder")
desktop = finder.setdefault("DesktopViewSettings", {})
if not isinstance(desktop, dict):
    desktop = {}
    finder["DesktopViewSettings"] = desktop
icon_view = desktop.setdefault("IconViewSettings", {})
if not isinstance(icon_view, dict):
    icon_view = {}
    desktop["IconViewSettings"] = icon_view
icon_view.update({
    "iconSize": 96.0,
    "gridSpacing": 80.0,
    "labelOnBottom": True,
    "textSize": 14.0,
})
save_plist(finder_path, finder)

global_path, global_prefs = load_plist(".GlobalPreferences")
global_prefs["NSTableViewDefaultSizeMode"] = 3
save_plist(global_path, global_prefs)

dock_path, dock = load_plist("com.apple.dock")
dock["tilesize"] = 48.0
save_plist(dock_path, dock)

for process_name in ("cfprefsd", "Finder", "Dock"):
    subprocess.run(["/usr/bin/killall", process_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)

print("Applied managed macOS readability defaults: Finder desktop icons 96px, labels 14pt, table rows large, Dock 48px.")
READABILITY_PY
tmp_policy_script="$(mktemp /tmp/aglit-chrome-file-policy.XXXXXX.py)"
cat >"$tmp_policy_script" <<'POLICY_PY'
import base64
import hashlib
import json
import os
import plistlib
import subprocess
import sys

known_ids = ["bbobmchijgohbkajmidhccpdgmdfinno", "eachkimkigjndnpfnaonddkfhpmahpkf", "iofbnhmcehcinljmjnjgmneadmpjchag"]

managed_ids = set()

def verified_managed_id(extension_id, record):
    candidate = record.get("path")
    if not isinstance(candidate, str) or not candidate.endswith("/chrome-extension-managed/unpacked"):
        return False
    if record.get("disable_reasons") or record.get("state", 1) != 1:
        return False
    try:
        with open(os.path.join(candidate, "manifest.json"), encoding="utf-8") as handle:
            manifest = json.load(handle)
        raw = base64.b64decode(manifest["key"], validate=True)
        alphabet = "abcdefghijklmnop"
        derived = "".join(alphabet[value >> 4] + alphabet[value & 15] for value in hashlib.sha256(raw).digest()[:16])
        return manifest.get("name") in {"Aglit AI", "Aglit AI (Dev)"} and derived == extension_id
    except (OSError, ValueError, KeyError, TypeError):
        return False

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
            preference_files = [name for name in ("Preferences", "Secure Preferences") if name in filenames]
            merged_settings = {}
            for name in preference_files:
                try:
                    with open(os.path.join(dirpath, name), "r", encoding="utf-8") as handle:
                        prefs = json.load(handle)
                    merged_settings.update(((prefs.get("extensions") or {}).get("settings")) or {})
                except (OSError, ValueError, TypeError):
                    continue
            settings = merged_settings
            if not isinstance(settings, dict):
                continue
            for extension_id, record in settings.items():
                if not isinstance(record, dict):
                    continue
                if verified_managed_id(extension_id, record):
                    managed_ids.add(extension_id)
                manifest = record.get("manifest") if isinstance(record.get("manifest"), dict) else {}
                path_value = record.get("path")
                if manifest.get("name") in {"Aglit AI", "Aglit AI (Dev)"} or (
                    isinstance(path_value, str) and "chrome-extension" in path_value
                ):
                    ids.append(extension_id)
    return ids

# Resolve the existing per-device Aglit identity without walking browser data.
managed_ids_from_metadata = []
policy_home = os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~")
metadata_support = "Library/Application Support/Aglit AI" if os.uname().sysname == "Darwin" else ".config/Aglit AI"
metadata_file = os.path.join(policy_home, metadata_support, "deploy", "chrome-extension-managed", "metadata.json")
try:
    if not os.path.islink(metadata_file) and os.path.getsize(metadata_file) <= 4096:
        with open(metadata_file, encoding="utf-8") as handle:
            managed_metadata = json.load(handle)
        managed_id = managed_metadata.get("extensionId") if isinstance(managed_metadata, dict) else None
        if isinstance(managed_id, str) and len(managed_id) == 32 and all(char in "abcdefghijklmnop" for char in managed_id):
            managed_ids_from_metadata.append(managed_id)
except (OSError, ValueError):
    pass

# Keep native Codex IDs separate from legacy Aglit retirement candidates.
codex_ids = {"hehggadaopoacecdllhhajmbjkdcmajg", "odlomjlbamekndcpllcnffbgeohgkmjh"}
extension_ids = sorted({*known_ids, *discover_ids(), *managed_ids_from_metadata, *codex_ids})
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
    # Competing Aglit extensions can detach each other's debugger immediately.
    # Retire only known legacy copies when a verified, enabled managed copy exists.
    if len(managed_ids) == 1 and extension_id in known_ids and extension_id not in managed_ids:
        record["installation_mode"] = "blocked"
        record["blocked_install_message"] = "This managed employee uses the deployed Aglit extension instead."
    settings[extension_id] = record
payload["ExtensionSettings"] = settings
# Third-party Store defaults remain separate from Aglit/Codex file URL grants.
# Official identity/permission review: docs/managed-default-chrome-extensions.md.
replacement_ready = False
try:
    support = "Library/Application Support/Aglit AI" if sys.platform == "darwin" else ".config/Aglit AI"
    user_root = os.path.join(os.environ.get("AGLIT_POLICY_USER_HOME") or os.path.expanduser("~"), support)
    receipt_path = os.path.join(user_root, "webauthn-proxy", "replacement-accepted.json")
    metadata_path = os.path.join(user_root, "deploy", "chrome-extension-managed", "metadata.json")
    if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
        with open(receipt_path, "r", encoding="utf-8") as handle:
            receipt = json.load(handle)
        with open(metadata_path, "r", encoding="utf-8") as handle:
            metadata = json.load(handle)
        replacement_ready = isinstance(receipt, dict) and isinstance(metadata, dict) and receipt.get("version") == metadata.get("version") and receipt.get("extensionId") == metadata.get("extensionId") and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
except (OSError, ValueError):
    pass
default_store_ids = ["hehggadaopoacecdllhhajmbjkdcmajg", "dknlfmjaanfblgfdfebhijalfmhmjjjo"]
force_list = payload.get("ExtensionInstallForcelist", [])
if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
    raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in force_list):
        force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
payload["ExtensionInstallForcelist"] = force_list

# Force installation must be mandatory on macOS. Ordinary /Library/Preferences
# values are recommended and Chrome rejects recommended force-install policies.
managed_policy_path = "/Library/Managed Preferences/com.google.Chrome.plist"
managed_payload = {}
if os.path.exists(managed_policy_path):
    with open(managed_policy_path, "rb") as handle:
        managed_payload = plistlib.load(handle)
    if not isinstance(managed_payload, dict):
        raise ValueError("Existing managed Chrome preferences must be an object")
managed_before = plistlib.dumps(managed_payload, sort_keys=True)
managed_force_list = managed_payload.setdefault("ExtensionInstallForcelist", [])
if not isinstance(managed_force_list, list) or not all(isinstance(entry, str) for entry in managed_force_list):
    raise ValueError("Existing managed ExtensionInstallForcelist must be a list of strings")
managed_force_list[:] = [entry for entry in managed_force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in managed_force_list):
        managed_force_list.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
native_settings = managed_payload.setdefault("ExtensionSettings", {})
if not isinstance(native_settings, dict):
    raise ValueError("Existing mandatory ExtensionSettings must be an object")
# Put file navigation grants in the effective mandatory layer as well.
for extension_id in extension_ids:
    file_record = native_settings.setdefault(extension_id, {})
    if not isinstance(file_record, dict):
        raise ValueError("Existing extension setting must be an object")
    file_record["file_url_navigation_allowed"] = True
native_record = native_settings.setdefault("hehggadaopoacecdllhhajmbjkdcmajg", {})
if not isinstance(native_record, dict):
    raise ValueError("Existing native Codex extension setting must be an object")
native_record.update(installation_mode="force_installed", update_url="https://clients2.google.com/service/update2/crx")
managed_tmp_path = "/tmp/com.google.Chrome.aglit-nopecha-policy.plist"
with open(managed_tmp_path, "wb") as handle:
    plistlib.dump(managed_payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(managed_policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", managed_tmp_path, managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", managed_policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", managed_policy_path], check=False)

# A previously managed profile can override machine-level extension policy.
# Create the per-user mandatory layer on fresh installs and preserve existing settings.
import pwd
import tempfile
policy_user = pwd.getpwuid(os.getuid()).pw_name
policy_changed = managed_before != plistlib.dumps(managed_payload, sort_keys=True)
user_policy_path = os.path.join("/Library/Managed Preferences", policy_user, "com.google.Chrome.plist")
user_payload = {}
if os.path.isfile(user_policy_path):
    with open(user_policy_path, "rb") as handle:
        user_payload = plistlib.load(handle)
if not isinstance(user_payload, dict):
    raise ValueError("Existing per-user Chrome preferences must be an object")
user_before = plistlib.dumps(user_payload, sort_keys=True)
user_force = user_payload.setdefault("ExtensionInstallForcelist", [])
if not isinstance(user_force, list) or not all(isinstance(entry, str) for entry in user_force):
    raise ValueError("Existing per-user force-install policy must be a list of strings")
for default_store_id in default_store_ids:
    if not any(entry.split(";", 1)[0] == default_store_id for entry in user_force):
        user_force.append(default_store_id + ";https://clients2.google.com/service/update2/crx")
user_settings = user_payload.setdefault("ExtensionSettings", {})
if not isinstance(user_settings, dict):
    raise ValueError("Existing per-user ExtensionSettings must be an object")
# Put file navigation grants in the effective mandatory layer as well.
for extension_id in extension_ids:
    file_record = user_settings.setdefault(extension_id, {})
    if not isinstance(file_record, dict):
        raise ValueError("Existing extension setting must be an object")
    file_record["file_url_navigation_allowed"] = True
user_native = user_settings.setdefault("hehggadaopoacecdllhhajmbjkdcmajg", {})
if not isinstance(user_native, dict):
    raise ValueError("Existing per-user Codex setting must be an object")
user_native.update(installation_mode="force_installed", update_url="https://clients2.google.com/service/update2/crx")
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(user_policy_path)], check=True)
with tempfile.NamedTemporaryFile(prefix="aglit-chrome-user-policy-", suffix=".plist") as temporary:
    plistlib.dump(user_payload, temporary)
    temporary.flush()
    subprocess.run(["sudo", "-n", "install", "-o", "root", "-g", "wheel", "-m", "644", temporary.name, user_policy_path], check=True)
policy_changed = policy_changed or user_before != plistlib.dumps(user_payload, sort_keys=True)
if policy_changed and os.environ.get("AGLIT_CHROME_REFRESH_PREFERENCE_CACHE", "1") != "0":
    for command in (["/usr/bin/killall", "-u", policy_user, "cfprefsd"], ["sudo", "-n", "/usr/bin/killall", "-u", "root", "cfprefsd"]):
        result = subprocess.run(command, capture_output=True, timeout=10)
        if result.returncode not in (0, 1):
            raise RuntimeError("Managed Chrome preference cache refresh failed")



tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"
with open(tmp_path, "wb") as handle:
    plistlib.dump(payload, handle, sort_keys=True)
subprocess.run(["sudo", "-n", "mkdir", "-p", os.path.dirname(policy_path)], check=True)
subprocess.run(["sudo", "-n", "cp", tmp_path, policy_path], check=True)
subprocess.run(["sudo", "-n", "chmod", "644", policy_path], check=True)
subprocess.run(["sudo", "-n", "chown", "root:wheel", policy_path], check=False)
print("Installed Chrome file URL policy for extension ids: " + ", ".join(extension_ids))
POLICY_PY
/usr/bin/python3 "$tmp_policy_script"
rm -f "$tmp_policy_script"
''',
        timeout=30,
    )
    if tart_shell(vm_name, 'test -d "/Applications/Aglit AI.app"', timeout=10, check=False).returncode == 0:
        seed_guest_permissions(vm_name)
    else:
        print(f'  deferring managed TCC setup for {vm_name} until the signed app is installed')

def stage_chrome_enrollment(vm_name):
    if not chrome_enrollment_token_path:
        return
    with open(chrome_enrollment_token_path, 'rb') as handle:
        token = handle.read(4097).strip()
    if not token or len(token) > 4096 or any(byte < 33 or byte > 126 for byte in token):
        raise RuntimeError('Chrome enrollment token must be one nonempty printable token (maximum 4096 bytes).')
    # Transfer secrets via stdin only; neither argv nor command failure logs contain the token.
    script = r"""
set -eu
umask 077
staged=$(mktemp /tmp/aglit-chrome-token.XXXXXX)
trap 'rm -f "$staged"' EXIT
cat > "$staged"
test -s "$staged" || { printf '%s\n' 'Chrome enrollment token transfer was empty.' >&2; exit 1; }
sudo -n mkdir -p /Library/Google/Chrome
sudo -n install -o root -g wheel -m 644 "$staged" /Library/Google/Chrome/CloudManagementEnrollmentToken
sudo -n cmp -s "$staged" /Library/Google/Chrome/CloudManagementEnrollmentToken
printf '%s\n' 'Chrome enrollment token staged and verified; actual enrollment and live extension verification remain pending until Chrome processes enrollment.'
"""
    result = tart_shell_input(vm_name, script, input_bytes=token + b'\n', timeout=30)
    print(result.stdout.decode('utf-8').strip())

def install_guest_codex_proxy(target):
    vm_name = target.get('vmName')
    device_id = target.get('deviceId') or ''
    identity = target.get('deviceIdentity') if isinstance(target.get('deviceIdentity'), dict) else {}
    private_key_base64 = (identity.get('privateKeyBase64') or '').strip()
    if not device_id:
        print(f'  codex proxy setup skipped for {vm_name}: direct pre-registry target')
        return
    if not private_key_base64:
        raise RuntimeError(f'Managed model proxy requires registry identity material for {vm_name}')
    if not codex_setup_tar_path or not os.path.exists(codex_setup_tar_path):
        raise RuntimeError(f'Missing Codex proxy setup bundle on host: {codex_setup_tar_path}')

    with open(codex_setup_tar_path, 'rb') as handle:
        setup_tar = handle.read()
    tart_shell(
        vm_name,
        'rm -rf "$HOME/.aglit-ai/codex-proxy-setup" && mkdir -p "$HOME/.aglit-ai/codex-proxy-setup"',
        timeout=20,
    )
    tart_shell_input(
        vm_name,
        'tar -C "$HOME/.aglit-ai/codex-proxy-setup" -xf -',
        input_bytes=setup_tar,
        timeout=60,
    )
    workspace_ids = target.get('managedWorkspaceIds') if isinstance(target.get('managedWorkspaceIds'), list) else []
    workspace_id = next((str(value).strip() for value in workspace_ids if str(value).strip()), '')
    env_content = '\n'.join([
        f'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY={private_key_base64}',
        f'MODEL_WORKER_BASE_URL={model_gateway_url}',
        'AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE=managed-device',
        f'AGLIT_MANAGED_DEVICE_ID={device_id}',
        f'AGLIT_REMOTE_ACCESS_DEVICE_ID={device_id}',
        f'AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID={device_id}',
        'AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL=managed-codex@aglit.ai',
        'AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID=aglit.ai',
        'AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER=business',
        '',
    ])
    tart_shell_input(
        vm_name,
        'export AGLIT_CODEX_INSTALL_SIGNER_ONLY=' + ('1' if codex_proxy_only or target.get('sourceAccess') == 'demo-only' else '0') + '\n' + '''
set -e
mkdir -p "$HOME/.aglit-ai"
env_file="$HOME/.aglit-ai/codex-proxy-managed.env"
rollback_dir="$(mktemp -d "$HOME/.aglit-ai/codex-proxy-rollback.XXXXXX")"
signer_restart_allowed=0
rollback_signer() {
  for name in codex-proxy.env codex-proxy-secrets.env codex-proxy-managed.env; do
    if [ -f "$rollback_dir/$name" ]; then
      cp "$rollback_dir/$name" "$HOME/.aglit-ai/$name"
    else
      rm -f "$HOME/.aglit-ai/$name"
    fi
  done
  if [ "$signer_restart_allowed" = 1 ]; then
    launchctl kickstart -k "gui/$(id -u)/ai.aglit.codex-signed-proxy" >/dev/null 2>&1 || true
  fi
}
finish_install() {
  status=$?
  if [ "$status" -ne 0 ]; then
    rollback_signer
  fi
  rm -rf "$rollback_dir"
  exit "$status"
}
for name in codex-proxy.env codex-proxy-secrets.env codex-proxy-managed.env; do
  if [ -f "$HOME/.aglit-ai/$name" ]; then
    cp "$HOME/.aglit-ai/$name" "$rollback_dir/$name"
  fi
done
trap finish_install EXIT
cat > "$env_file"
chmod 600 "$env_file"
MODEL_WORKER_BASE_URL="$(sed -n 's/^MODEL_WORKER_BASE_URL=//p' "$env_file")" AGLIT_CODEX_SIGNED_PROXY_ENV_FILE="$env_file" "$HOME/.aglit-ai/codex-proxy-setup/scripts/install/install-codex-proxy-wrapper.sh"
headers_file="$(mktemp "$HOME/.aglit-ai/model-gateway-preflight.XXXXXX")"
model_gateway_preflight() {
  # An old loaded signer may fabricate a successful local preflight even after
  # its on-disk executable/config have been replaced. Require the live contract.
  curl --fail --silent --show-error --max-time 5 --output "$headers_file" \
    http://127.0.0.1:49281/health || return 1
  /usr/bin/python3 - "$headers_file" "$HOME/.aglit-ai/bin/aglit-codex-signed-proxy" "$env_file" <<'AGLIT_SIGNER_HEALTH_PY' || return 1
import hashlib, json, sys
with open(sys.argv[1]) as handle:
    health = json.load(handle)
with open(sys.argv[2], 'rb') as handle:
    expected_hash = hashlib.sha256(handle.read()).hexdigest()
with open(sys.argv[3]) as handle:
    config = dict(line.strip().split('=', 1) for line in handle if '=' in line)
if (health.get('authenticatedPreflightVersion') != 1
        or health.get('authMode') != 'managed-device'
        or health.get('deviceId') != config.get('AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID')
        or health.get('loadedSourceSha256') != expected_hash):
    raise SystemExit(1)
AGLIT_SIGNER_HEALTH_PY
  status="$(curl --silent --show-error --output /dev/null --dump-header "$headers_file" \
    --connect-timeout 5 --max-time 20 --request POST --header 'content-type: application/json' \
    --data '{}' --write-out '%{http_code}' \
    http://127.0.0.1:49281/backend-api/codex/preflight)" || return 1
  [ "$status" = "204" ] && grep -Eiq '^x-aglit-model-gateway-preflight:[[:space:]]*ready[[:space:]]*$' "$headers_file"
}
if ! model_gateway_preflight; then
  # Never restart active inference just to replace stale bytes. Failure here
  # restores staged config without restarting the still-serving process.
  curl --fail --silent --show-error --max-time 5 --output "$headers_file" \
    http://127.0.0.1:49281/health
  /usr/bin/python3 - "$headers_file" <<'AGLIT_SIGNER_IDLE_PY'
import json, sys
with open(sys.argv[1]) as handle:
    health = json.load(handle)
if health.get('upstreamActiveStreams') != 0 or health.get('upstreamQueuedRequests') != 0:
    raise SystemExit('Signer update requires drained requests; refusing stale deployment success.')
AGLIT_SIGNER_IDLE_PY
  signer_restart_allowed=1
  # A loaded signer deliberately does not hot-reload authentication identity.
  # Restart only after the newly installed route fails, then retry once. This
  # preserves live streams on ordinary deploys while fixing worker->device mode
  # transitions instead of leaving a stale signer to emit /backend-api 405s.
  launchctl kickstart -k "gui/$(id -u)/ai.aglit.codex-signed-proxy" >/dev/null 2>&1 || true
  for attempt in 1 2 3 4 5; do
    curl --fail --silent --max-time 2 http://127.0.0.1:49281/health >/dev/null && break
    sleep 1
  done
fi
if ! model_gateway_preflight; then
  printf 'Managed model gateway POST preflight failed (HTTP %s); restoring prior signer configuration.\n' "$status" >&2
  rm -f "$headers_file"
  exit 69
fi
rm -f "$headers_file"
trap - EXIT
rm -rf "$rollback_dir"
''',
        input_text=env_content,
        timeout=180,
    )
    print(f'  codex proxy wrapper installed for {vm_name}')

def seed_guest_identity(target):
    vm_name = target.get('vmName')
    identity = target.get('deviceIdentity') if isinstance(target.get('deviceIdentity'), dict) else {}
    encoded = (identity.get('privateKeyBase64') or '').strip()
    expected = (identity.get('publicKeyFingerprint') or identity.get('fingerprint') or '').strip()
    if not target.get('deviceId'):
        return  # Pre-registry setup; identity is installed by the registered deploy.
    if not encoded or not re.fullmatch(r'[0-9a-fA-F]{64}', expected):
        raise RuntimeError('Registered fresh guest requires seeded identity and fingerprint')
    key_bytes = base64.b64decode(encoded, validate=True)
    script = r'''
set -eu
umask 077
root="$HOME/Library/Application Support/Aglit AI"
mkdir -p "$root"
key="$root/app-rsa-key.pem"
staged="$(mktemp "$root/.identity.XXXXXX")"
trap 'rm -f "$staged"' EXIT
cat > "$staged"
actual="$(openssl pkey -in "$staged" -pubout -outform DER 2>/dev/null | shasum -a 256 | awk '{print $1}')"
[ "$actual" = EXPECTED_FINGERPRINT ] || { echo 'Seeded identity fingerprint mismatch' >&2; exit 65; }
if [ -e "$key" ]; then
  [ ! -L "$key" ] || { echo 'Runtime identity must not be a symlink' >&2; exit 65; }
  existing="$(openssl pkey -in "$key" -pubout -outform DER 2>/dev/null | shasum -a 256 | awk '{print $1}')"
  [ "$existing" = "$actual" ] || { echo 'Existing runtime identity differs; preserved' >&2; exit 65; }
else
  # Hard-link installation cannot overwrite a concurrently created identity.
  ln "$staged" "$key"
fi
chmod 600 "$key"
'''.replace('EXPECTED_FINGERPRINT', shlex.quote(expected.lower()))
    tart_shell_input(vm_name, script, input_bytes=key_bytes, timeout=30)

def verify_guest_identity(target):
    vm_name = target.get('vmName')
    device_id = target.get('deviceId') or ''
    identity = target.get('deviceIdentity') if isinstance(target.get('deviceIdentity'), dict) else {}
    expected_fingerprint = (identity.get('publicKeyFingerprint') or identity.get('fingerprint') or '').strip()
    if not device_id and not expected_fingerprint:
        print(f'  identity check skipped for {vm_name}: direct pre-registry target')
        return
    if not expected_fingerprint:
        raise RuntimeError(f'Managed Mac target {vm_name} is missing registry device identity fingerprint.')
    result = tart_shell(
        vm_name,
        r'''
set -e
key="$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"
if [ ! -f "$key" ]; then
  printf 'missing runtime private key: %s\n' "$key" >&2
  exit 65
fi
openssl pkey -in "$key" -pubout -outform DER 2>/tmp/aglit-key-fingerprint.err | shasum -a 256 | awk '{print $1}'
''',
        timeout=20,
        check=False,
    )
    actual_fingerprint = result.stdout.decode(errors='replace').strip().splitlines()[-1:] or ['']
    actual = actual_fingerprint[0].strip()
    if result.returncode != 0 or not actual:
        detail = result.stderr.decode(errors='replace').strip() or f'exit code {result.returncode}'
        raise RuntimeError(f'Could not derive managed runtime key fingerprint for {vm_name}: {detail}')
    if actual != expected_fingerprint:
        raise RuntimeError(
            f'Managed runtime key fingerprint mismatch for {vm_name}: expected {expected_fingerprint}, got {actual}'
        )
    print(f'  identity ok for {vm_name}: {actual}')

def verify_guest_runtime_state(target):
    vm_name = target.get('vmName')
    device_id = target.get('deviceId') or ''
    remote_port = int(target.get('remotePort') or 49118)
    app_exists = tart_shell(
        vm_name,
        'test -d "/Applications/Aglit AI.app"',
        timeout=10,
        check=False,
    ).returncode == 0
    if not app_exists:
        print(f'  runtime health check skipped for {vm_name}: app not installed yet')
        return
    result = tart_shell(
        vm_name,
        f'''
set -e
health="$(curl -fsS --max-time 8 http://127.0.0.1:{remote_port}/health 2>/tmp/aglit-bootstrap-health.err || true)"
if [ -z "$health" ]; then
  cat /tmp/aglit-bootstrap-health.err >&2 || true
  exit 66
fi
printf '%s' "$health"
''',
        timeout=12,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.decode(errors='replace').strip() or f'exit code {result.returncode}'
        raise RuntimeError(f'Managed runtime supervisor health failed for {vm_name} on port {remote_port}: {detail}')
    payload = result.stdout.decode(errors='replace').strip()
    try:
        parsed = json.loads(payload)
    except Exception as exc:
        raise RuntimeError(f'Managed runtime health for {vm_name} returned non-JSON: {payload[:300]}') from exc
    if parsed.get('status') != 'ok':
        raise RuntimeError(f'Managed runtime health for {vm_name} is not ok: {payload[:500]}')
    upstream = parsed.get('upstreamHealth') if isinstance(parsed.get('upstreamHealth'), dict) else parsed
    runtime = upstream.get('runtime') if isinstance(upstream, dict) and isinstance(upstream.get('runtime'), dict) else {}
    if device_id:
        if runtime and runtime.get('managedDevice') is not True:
            raise RuntimeError(f'Managed runtime health for {vm_name} does not report managedDevice=true: {payload[:500]}')
        reported_device_id = runtime.get('deviceId') if isinstance(runtime, dict) else None
        if reported_device_id and reported_device_id != device_id:
            raise RuntimeError(
                f'Managed runtime health for {vm_name} reports deviceId {reported_device_id}, expected {device_id}'
            )
    print(f'  runtime health ok for {vm_name} on port {remote_port}')

for target in guest_targets:
    vm_name = target.get('vmName')
    device_name = target.get('deviceName') or target.get('deviceId') or vm_name
    if not vm_name:
        raise RuntimeError(f'Managed Mac target is missing vmName: {target!r}')
    if codex_proxy_only:
        if tart_get(vm_name).get('Running') is not True:
            raise RuntimeError('Model proxy recovery requires an already running guest.')
        verify_guest_identity(target)
        install_guest_codex_proxy(target)
        tart_shell(vm_name, 'curl --fail --silent --show-error --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:49281/health', timeout=30)
        print(f'Managed model proxy health verified for {device_name} [{vm_name}].')
        continue
    if chrome_enrollment_only:
        if tart_get(vm_name).get('Running') is not True:
            raise RuntimeError('Chrome enrollment-only requires an already running guest.')
        stage_chrome_enrollment(vm_name)
        continue
    if permissions_only:
        print(f'Seeding managed permissions for {device_name} [{vm_name}] without stopping the VM...')
        ensure_vm_running(vm_name)
        seed_guest_permissions(vm_name)
        if os.environ.get('HOST_BOOTSTRAP_REQUIRE_EXTENSION') == '1':
            verify_guest_chrome_extension(vm_name)
        print(f'Managed permissions verified for {device_name} [{vm_name}].')
        continue
    print(f'Bootstrapping {device_name} [{vm_name}]...')
    ensure_vm_display(vm_name)
    ensure_vm_cpu_count(vm_name)
    ensure_vm_disk_size(vm_name)
    ensure_vm_running(vm_name)
    ensure_guest_chrome(vm_name)
    ensure_guest_github_cli(vm_name)
    ensure_guest_blackhole(vm_name)
    if target.get('sourceAccess') == 'demo-only':
        audit_script = target.get('demoIsolationScriptBase64')
        if not audit_script:
            raise RuntimeError('Demo isolation audit is missing; refusing bootstrap')
        audit_command = 'import base64; exec(compile(base64.b64decode(' + repr(audit_script) + '), "<demo-isolation-audit>", "exec"))'
        tart_shell(vm_name, '/usr/bin/python3 -c ' + shlex.quote(audit_command), timeout=90)
        model_script = target.get('demoModelProviderScriptBase64')
        if not model_script:
            raise RuntimeError('Demo model-provider setup is missing; refusing bootstrap')
        model_command = 'import base64; exec(compile(base64.b64decode(' + repr(model_script) + '), "<demo-model-provider>", "exec"))'
        tart_shell(vm_name, '/usr/bin/python3 -c ' + shlex.quote(model_command), timeout=60)
    apply_guest_macos_vm_optimizations(target)
    stop_stale_dev_runtime_port_collisions(vm_name)
    sync_vm_guest_time(vm_name)
    ensure_guest_display_capture_ready(vm_name)
    bootstrap_guest_policy(vm_name)
    unlock_guest_login_keychain(vm_name)
    stage_chrome_enrollment(vm_name)
    seed_guest_identity(target)
    install_guest_codex_proxy(target)
    verify_guest_identity(target)
    # Infrastructure-only/pre-registry guests need not have the app or its
    # LaunchAgent yet. The app installer below creates them before the strict
    # --permissions-only check; an explicit permissions-only request never skips.
    permission_prerequisites = tart_shell(
        vm_name,
        'test -d "/Applications/Aglit AI.app" && '
        'test -f "$HOME/Library/LaunchAgents/ai.aglit.desktop.managed.plist"',
        timeout=10,
        check=False,
    )
    if permission_prerequisites.returncode == 0:
        seed_guest_permissions(vm_name)
    elif permission_prerequisites.returncode == 1:
        print(f'  managed app permissions pending for {vm_name}: install the app and managed LaunchAgent first')
    else:
        raise RuntimeError(f'Could not inspect managed app permission prerequisites for {vm_name}')
    verify_guest_runtime_state(target)
    print(f'Guest infrastructure bootstrapped for {device_name} [{vm_name}]; app control readiness requires the managed install/permissions checks.')

print('Managed Mac guest bootstrap complete.')
PY

if [[ "$SKIP_APP_INSTALL" != "1" ]]; then
  deploy_args=()
  if [[ -n "$TARGET_DEVICE_ID" ]]; then
    deploy_args+=(--device-id "$TARGET_DEVICE_ID")
  else
    deploy_args+=(--host-id "$HOST_ID")
  fi
  echo "Installing managed Mac baseline app for future fast deltas..."
  "$ROOT_DIR/scripts/deploy/deploy-remote-mac-app.sh" "${deploy_args[@]}" --source-app "$SOURCE_APP" --no-sign
  echo "Verifying managed macOS permissions after app installation..."
  if [[ "$DIRECT_TARGET" == "1" ]]; then
    verify_args=(--ssh-host "$DIRECT_SSH_HOST" --vm-name "$DIRECT_VM_NAME" --permissions-only --require-extension)
    if [[ -n "$DIRECT_SSH_JUMP_HOST" ]]; then
      verify_args+=(--ssh-jump-host "$DIRECT_SSH_JUMP_HOST")
    fi
    "$0" "${verify_args[@]}"
  elif [[ -n "$TARGET_DEVICE_ID" ]]; then
    "$0" --device-id "$TARGET_DEVICE_ID" --permissions-only --require-extension
  else
    "$0" --host-id "$HOST_ID" --permissions-only --require-extension
  fi
fi
