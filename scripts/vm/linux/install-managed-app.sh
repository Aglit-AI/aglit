#!/usr/bin/env bash

# Install and launch a managed Linux desktop AppImage inside the Linux VM.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFO_FILE="${INFO_FILE:-${SCRIPT_DIR}/artifacts/vm-info.env}"

SSH_PORT="${SSH_PORT:-}"
SSH_HOST="${SSH_HOST:-127.0.0.1}"
SSH_USER="${SSH_USER:-aglit}"
SSH_TARGET="${SSH_USER}@${SSH_HOST}"
APP_PATH="${AGLIT_LINUX_APP_PATH:-}"
DELTA_ARCHIVE="${AGLIT_LINUX_DELTA_ARCHIVE:-}"
UNPACKED_RUNTIME_ONLY="${AGLIT_LINUX_UNPACKED_RUNTIME_ONLY:-0}"
REMOTE_APP_PATH="${REMOTE_APP_PATH:-/home/${SSH_USER}/Apps/Aglit.AppImage}"
REMOTE_APPDIR="${AGLIT_REMOTE_APPDIR:-}"
REMOTE_LOG_DIR="${REMOTE_LOG_DIR:-/home/${SSH_USER}/artifacts}"
MANAGED_DEVICE_ID="${AGLIT_MANAGED_DEVICE_ID:-${AGLIT_REMOTE_ACCESS_DEVICE_ID:-}}"
MANAGED_DEVICE_NAME="${AGLIT_MANAGED_DEVICE_NAME:-${AGLIT_REMOTE_ACCESS_DEVICE_NAME:-Demo Linux}}"
MANAGED_PRIVATE_KEY_PATH="${AGLIT_MANAGED_PRIVATE_KEY_PATH:-}"
GUEST_SSH_KEY_PATH="${AGLIT_LINUX_GUEST_SSH_KEY_PATH:-}"
APP_ENV_FILE="${AGLIT_LINUX_APP_ENV_FILE:-}"
REMOTE_APP_ENV_FILE="${AGLIT_LINUX_REMOTE_APP_ENV_FILE:-/home/${SSH_USER}/.config/Aglit AI/managed-env.sh}"
INSTALL_RUNTIME_DEPS="${AGLIT_LINUX_INSTALL_RUNTIME_DEPS:-1}"
WAIT_FOR_HEALTH="${AGLIT_LINUX_WAIT_FOR_HEALTH:-1}"
ENSURE_CHROMIUM_EXTENSION="${AGLIT_LINUX_ENSURE_CHROMIUM_EXTENSION:-1}"
REQUIRE_CHROMIUM_EXTENSION="${AGLIT_LINUX_REQUIRE_CHROMIUM_EXTENSION:-0}"
SSH_OPTS=(
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  -o ConnectTimeout=8
  -o ConnectionAttempts=1
)
if [[ -n "${GUEST_SSH_KEY_PATH}" ]]; then
  SSH_OPTS=(-i "${GUEST_SSH_KEY_PATH}" -o IdentitiesOnly=yes "${SSH_OPTS[@]}")
fi

remote_assign() {
  local key="$1"
  local value="$2"
  printf '%s=%q' "${key}" "${value}"
}

if [[ -z "${SSH_PORT}" && -f "${INFO_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${INFO_FILE}"
fi

if [[ -z "${SSH_PORT}" ]]; then
  echo "SSH_PORT is empty. Launch the VM with SSH forwarding before installing the app." >&2
  exit 1
fi

if [[ -z "${APP_PATH}" && -z "${DELTA_ARCHIVE}" && -z "${AGLIT_REMOTE_APP_PATH:-}" ]]; then
  echo "Set AGLIT_LINUX_APP_PATH for full install, AGLIT_LINUX_DELTA_ARCHIVE for fast deploy, or AGLIT_REMOTE_APP_PATH to use an existing guest path." >&2
  exit 1
fi

if [[ -n "${APP_PATH}" && ! -f "${APP_PATH}" ]]; then
  echo "File ${APP_PATH} not found." >&2
  exit 1
fi
if [[ -n "${DELTA_ARCHIVE}" && ! -f "${DELTA_ARCHIVE}" ]]; then
  echo "Delta archive ${DELTA_ARCHIVE} not found." >&2
  exit 1
fi

wait_for_ssh() {
  echo "Waiting for SSH on ${SSH_HOST}:${SSH_PORT}..."
  local attempt=0
  local max_attempts=120
  until ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "echo vm-ready" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [[ "${attempt}" -ge "${max_attempts}" ]]; then
      echo "SSH port ${SSH_PORT} did not become available after $((max_attempts * 2)) seconds." >&2
      exit 1
    fi
    sleep 2
  done
}

wait_for_ssh

echo "Configuring Linux guest keep-awake policy..."
ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" bash <<'EOF'
set -euo pipefail

# The Cloudflare named tunnel connector runs inside the guest. If the guest
# suspends, Cloudflare keeps the hostname but reports no live connector.
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true
sudo mkdir -p /etc/systemd/sleep.conf.d /etc/systemd/logind.conf.d
sudo tee /etc/systemd/sleep.conf.d/10-aglit-managed-no-suspend.conf >/dev/null <<'CONF'
[Sleep]
AllowSuspend=no
AllowHibernation=no
AllowSuspendThenHibernate=no
AllowHybridSleep=no
CONF
sudo tee /etc/systemd/logind.conf.d/10-aglit-managed-no-suspend.conf >/dev/null <<'CONF'
[Login]
IdleAction=ignore
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
HandlePowerKey=ignore
CONF

systemctl --user mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true
gsettings set org.gnome.desktop.session idle-delay 0 >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power power-button-action 'nothing' >/dev/null 2>&1 || true
DISPLAY="${DISPLAY:-:0}" xset s off -dpms s noblank >/dev/null 2>&1 || true

root_source="$(findmnt -no SOURCE / 2>/dev/null || true)"
root_parent_name="$(lsblk -no PKNAME "$root_source" 2>/dev/null | head -1 | tr -d '[:space:]' || true)"
root_part="$(lsblk -no PARTN "$root_source" 2>/dev/null | head -1 | tr -d '[:space:]' || true)"
root_parent="${root_parent_name:+/dev/${root_parent_name}}"
if [[ -n "$root_parent" && -n "$root_part" ]]; then
  if ! command -v growpart >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get update >/dev/null 2>&1 || true
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y cloud-guest-utils >/dev/null 2>&1 || true
  fi
  if command -v growpart >/dev/null 2>&1; then
    sudo growpart "$root_parent" "$root_part" >/dev/null 2>&1 || true
    sudo resize2fs "$root_source" >/dev/null 2>&1 || sudo xfs_growfs / >/dev/null 2>&1 || true
  fi
fi
EOF

if [[ -n "${APP_PATH}" ]]; then
  echo "Copying Linux AppImage to ${SSH_TARGET}:${REMOTE_APP_PATH}..."
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" \
    "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
    "$(remote_assign REMOTE_LOG_DIR "${REMOTE_LOG_DIR}")" \
    bash <<'EOF'
set -euo pipefail

mkdir -p "$(dirname "${REMOTE_APP_PATH}")" "${REMOTE_LOG_DIR}"

python3 - <<'PY'
import os
import re
import signal
import subprocess
import time

patterns = [
    re.compile(r"@aglit-aidesktop-app"),
    re.compile(r"Aglit\.AppImage"),
    re.compile(r"Aglit\.AI-.*linux.*AppImage"),
    re.compile(r"/tmp/\.mount_Aglit\."),
    re.compile(r"app\.asar.*desktop"),
    re.compile(r"cloudflared tunnel .*--url http://localhost:49118"),
]
self_pid = os.getpid()
parent_pid = os.getppid()
output = subprocess.check_output(["ps", "-eo", "pid=,args="], text=True)
pids = []
for line in output.splitlines():
    try:
        pid_text, command = line.strip().split(None, 1)
        pid = int(pid_text)
    except ValueError:
        continue
    if pid in {self_pid, parent_pid}:
        continue
    if any(pattern.search(command) for pattern in patterns):
        pids.append(pid)

for pid in pids:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
time.sleep(1)
for pid in pids:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        continue
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
PY

rm -f "${REMOTE_APP_PATH}.incoming"
EOF
  scp -P "${SSH_PORT}" "${SSH_OPTS[@]}" "${APP_PATH}" "${SSH_TARGET}:${REMOTE_APP_PATH}.incoming"
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" \
    "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
    bash -c "'mv \"\${REMOTE_APP_PATH}.incoming\" \"\${REMOTE_APP_PATH}\" && chmod +x \"\${REMOTE_APP_PATH}\"'"
else
  if [[ -n "${AGLIT_REMOTE_APP_PATH:-}" ]]; then
    REMOTE_APP_PATH="${AGLIT_REMOTE_APP_PATH}"
  fi
fi

if [[ -n "${DELTA_ARCHIVE}" ]]; then
  echo "Applying Linux fast delta to existing guest AppDir..."
  remote_delta_path="/home/${SSH_USER}/artifacts/managed-linux-delta.tar"
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "mkdir -p \"/home/${SSH_USER}/artifacts\""
  scp -P "${SSH_PORT}" "${SSH_OPTS[@]}" "${DELTA_ARCHIVE}" "${SSH_TARGET}:${remote_delta_path}.incoming"
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" \
    "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
    "$(remote_assign REMOTE_DELTA_PATH "${remote_delta_path}")" \
    bash <<'EOF'
set -euo pipefail

app_dir=""
if [[ -d "${REMOTE_APP_PATH%/*}/squashfs-root/resources" ]]; then
  app_dir="${REMOTE_APP_PATH%/*}/squashfs-root"
elif [[ "${REMOTE_APP_PATH}" == */squashfs-root/* ]]; then
  app_dir="${REMOTE_APP_PATH%%/squashfs-root/*}/squashfs-root"
fi
if [[ -z "${app_dir}" || ! -d "${app_dir}/resources" ]]; then
  echo "Linux fast delta requires an existing extracted AppDir next to the AppImage. Run a full AppImage deploy once first." >&2
  exit 1
fi

app_parent="$(dirname "${app_dir}")"
app_base="$(basename "${app_dir}")"
next_dir="${app_parent}/${app_base}.next"
previous_dir="${app_parent}/${app_base}.previous"

mv "${REMOTE_DELTA_PATH}.incoming" "${REMOTE_DELTA_PATH}"
rm -rf "${next_dir}"
mkdir -p "${next_dir}"
echo "Staging Linux fast delta in ${next_dir} while current app keeps running..."
if ! cp -a --reflink=auto "${app_dir}/." "${next_dir}/" 2>/dev/null; then
  cp -a "${app_dir}/." "${next_dir}/"
fi
tar -xf "${REMOTE_DELTA_PATH}" -C "${next_dir}"
chmod +x "${next_dir}/@aglit-aidesktop-app" 2>/dev/null || true

echo "Swapping staged Linux AppDir into place..."
python3 - <<'PY'
import os
import re
import signal
import subprocess
import time

patterns = [
    re.compile(r"@aglit-aidesktop-app"),
    re.compile(r"Aglit\.AppImage"),
    re.compile(r"Aglit\.AI-.*linux.*AppImage"),
    re.compile(r"/tmp/\.mount_Aglit\."),
    re.compile(r"app\.asar.*desktop"),
    re.compile(r"cloudflared tunnel .*--url http://localhost:49118"),
]
self_pid = os.getpid()
parent_pid = os.getppid()
output = subprocess.check_output(["ps", "-eo", "pid=,args="], text=True)
pids = []
for line in output.splitlines():
    try:
        pid_text, command = line.strip().split(None, 1)
        pid = int(pid_text)
    except ValueError:
        continue
    if pid in {self_pid, parent_pid}:
        continue
    if any(pattern.search(command) for pattern in patterns):
        pids.append(pid)

for pid in pids:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
time.sleep(1)
for pid in pids:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        continue
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
PY

rm -rf "${previous_dir}"
mv "${app_dir}" "${previous_dir}"
mv "${next_dir}" "${app_dir}"
rm -rf "${previous_dir}"
EOF
  REMOTE_APPDIR="${REMOTE_APP_PATH%/*}/squashfs-root"
  REMOTE_APP_PATH="${REMOTE_APPDIR}/@aglit-aidesktop-app"
fi

if [[ -n "${MANAGED_PRIVATE_KEY_PATH}" ]]; then
  if [[ ! -f "${MANAGED_PRIVATE_KEY_PATH}" ]]; then
    echo "Managed private key not found: ${MANAGED_PRIVATE_KEY_PATH}" >&2
    exit 1
  fi
  echo "Copying managed private key into the guest runtime profile..."
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "mkdir -p \"/home/${SSH_USER}/.config/Aglit AI\""
  scp -P "${SSH_PORT}" "${SSH_OPTS[@]}" "${MANAGED_PRIVATE_KEY_PATH}" "${SSH_TARGET}:/home/${SSH_USER}/.config/Aglit AI/app-rsa-key.pem"
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "chmod 600 \"/home/${SSH_USER}/.config/Aglit AI/app-rsa-key.pem\""
fi

if [[ -n "${APP_ENV_FILE}" ]]; then
  if [[ ! -f "${APP_ENV_FILE}" ]]; then
    echo "Runtime env file not found: ${APP_ENV_FILE}" >&2
    exit 1
  fi
  echo "Copying managed runtime env file into the guest profile..."
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "mkdir -p \"$(dirname "${REMOTE_APP_ENV_FILE}")\""
  scp -P "${SSH_PORT}" "${SSH_OPTS[@]}" "${APP_ENV_FILE}" "${SSH_TARGET}:${REMOTE_APP_ENV_FILE}"
  ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "chmod 600 \"${REMOTE_APP_ENV_FILE}\""
fi

echo "Configuring and launching managed Linux app..."
ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" \
  "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
  "$(remote_assign REMOTE_APPDIR "${REMOTE_APPDIR}")" \
  "$(remote_assign REMOTE_LOG_DIR "${REMOTE_LOG_DIR}")" \
  "$(remote_assign MANAGED_DEVICE_ID "${MANAGED_DEVICE_ID}")" \
  "$(remote_assign MANAGED_DEVICE_NAME "${MANAGED_DEVICE_NAME}")" \
  "$(remote_assign REMOTE_APP_ENV_FILE "${REMOTE_APP_ENV_FILE}")" \
  "$(remote_assign INSTALL_RUNTIME_DEPS "${INSTALL_RUNTIME_DEPS}")" \
  "$(remote_assign WAIT_FOR_HEALTH "${WAIT_FOR_HEALTH}")" \
  "$(remote_assign ENSURE_CHROMIUM_EXTENSION "${ENSURE_CHROMIUM_EXTENSION}")" \
  "$(remote_assign REQUIRE_CHROMIUM_EXTENSION "${REQUIRE_CHROMIUM_EXTENSION}")" \
  bash <<'EOF'
set -euo pipefail

APP="${REMOTE_APP_PATH}"
APPDIR_VALUE="${REMOTE_APPDIR:-}"
LOG_DIR="${REMOTE_LOG_DIR}"
CONFIG_DIR="${HOME}/.config/Aglit AI"
SETTINGS_PATH="${CONFIG_DIR}/system-settings.json"
USERS_PATH="${CONFIG_DIR}/users.json"
APP_ENV_PATH="${REMOTE_APP_ENV_FILE:-}"
STDOUT_LOG="${LOG_DIR}/aglit-linux-managed.out.log"
STDERR_LOG="${LOG_DIR}/aglit-linux-managed.err.log"
RUNTIME_NODE_PATH=""

mkdir -p "$(dirname "${APP}")" "${LOG_DIR}" "${CONFIG_DIR}"
chmod +x "${APP}"
if [[ -z "${APPDIR_VALUE}" && "${APP}" == */squashfs-root/* ]]; then
  APPDIR_VALUE="${APP%%/squashfs-root/*}/squashfs-root"
fi
if [[ -n "${APPDIR_VALUE}" ]]; then
  RUNTIME_NODE_PATH="${APPDIR_VALUE}/resources/app.asar.unpacked/dist-electron/runtime/node"
fi

if [[ "${INSTALL_RUNTIME_DEPS}" == "1" ]]; then
  sudo apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
    libfuse2 \
    zlib1g \
    libgtk-3-0 \
    libnss3 \
    libxss1 \
    libasound2 \
    libgbm1 \
    libnotify4 \
    libxtst6 \
    dbus-x11 \
    xfce4-panel \
    xfdesktop4 \
    xfwm4 \
    x11-xserver-utils \
    xvfb \
    chromium-browser \
    xdg-utils \
    curl
fi

repair_linux_node_runtime() {
  if [[ -z "${RUNTIME_NODE_PATH}" ]]; then
    return 0
  fi
  if [[ -x "${RUNTIME_NODE_PATH}" ]] && "${RUNTIME_NODE_PATH}" --version >/dev/null 2>&1; then
    return 0
  fi

  local system_node=""
  for candidate in node /usr/local/bin/node /usr/bin/node; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      system_node="$(command -v "${candidate}")"
      break
    elif [[ -x "${candidate}" ]]; then
      system_node="${candidate}"
      break
    fi
  done
  if [[ -z "${system_node}" ]]; then
    echo "Bundled Linux Node runtime is missing or invalid, and no system node is available." >&2
    return 1
  fi

  echo "Repairing Linux bundled Node runtime from ${system_node}..."
  mkdir -p "$(dirname "${RUNTIME_NODE_PATH}")"
  rm -f "${RUNTIME_NODE_PATH}"
  cp "${system_node}" "${RUNTIME_NODE_PATH}"
  chmod 755 "${RUNTIME_NODE_PATH}"
}

repair_linux_node_runtime

if [[ -n "${MANAGED_DEVICE_ID}" ]]; then
  python3 - "${SETTINGS_PATH}" "${USERS_PATH}" "${MANAGED_DEVICE_ID}" "${MANAGED_DEVICE_NAME}" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone

settings_path, users_path, device_id, device_name = sys.argv[1:5]
now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

def read_json(path, fallback):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return fallback
    except json.JSONDecodeError:
        return fallback

system = read_json(settings_path, {"settings": {}})
settings = system.setdefault("settings", {})
settings.setdefault("providerSettings", {})
settings.setdefault("installedAt", now)
settings["updatedAt"] = now
settings["enableAnywhereAccess"] = True
settings["isDemoComputer"] = True
settings["demoModeEnabled"] = True
settings["managedStartHidden"] = True
settings["remoteAccessDeviceId"] = device_id
settings["remoteAccessDeviceName"] = device_name
os.makedirs(os.path.dirname(settings_path), exist_ok=True)
with open(settings_path, "w", encoding="utf-8") as handle:
    json.dump(system, handle, indent=2)
    handle.write("\n")

users = read_json(users_path, {})
default_user = users.setdefault("default-user", {})
default_user["enableAnywhereAccess"] = True
default_user["selectedDesktopApiProvider"] = default_user.get("selectedDesktopApiProvider") or "openai"
with open(users_path, "w", encoding="utf-8") as handle:
    json.dump(users, handle, indent=2)
    handle.write("\n")
PY
fi

if command -v xset >/dev/null 2>&1; then
  DISPLAY="${DISPLAY:-:0}" xset -dpms >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY:-:0}" xset s off >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY:-:0}" xset s noblank >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY:-:0}" xset dpms force on >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY:-:0}" xset s reset >/dev/null 2>&1 || true
fi
if command -v xsetroot >/dev/null 2>&1; then
  DISPLAY="${DISPLAY:-:0}" xsetroot -solid '#1f6feb' >/dev/null 2>&1 || true
fi

python3 - <<'PY'
import os
import re
import signal
import subprocess
import time

patterns = [
    re.compile(r"@aglit-aidesktop-app"),
    re.compile(r"Aglit\.AppImage"),
    re.compile(r"Aglit\.AI-.*linux.*AppImage"),
    re.compile(r"/tmp/\.mount_Aglit\."),
    re.compile(r"app\.asar.*desktop"),
    re.compile(r"cloudflared tunnel .*--url http://localhost:49118"),
]
self_pid = os.getpid()
parent_pid = os.getppid()
output = subprocess.check_output(["ps", "-eo", "pid=,args="], text=True)
pids = []
for line in output.splitlines():
    try:
        pid_text, command = line.strip().split(None, 1)
        pid = int(pid_text)
    except ValueError:
        continue
    if pid in {self_pid, parent_pid}:
        continue
    if any(pattern.search(command) for pattern in patterns):
        pids.append(pid)

for pid in pids:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
time.sleep(1)
for pid in pids:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        continue
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
PY
sleep 2

if [[ -n "${APP_ENV_PATH}" && -f "${APP_ENV_PATH}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${APP_ENV_PATH}"
  set +a
fi

DISPLAY_VALUE="${DISPLAY:-:0}"
DISPLAY_NUMBER="${DISPLAY_VALUE#:}"
DISPLAY_NUMBER="${DISPLAY_NUMBER%%.*}"
if [[ "${DISPLAY_NUMBER}" =~ ^[0-9]+$ ]]; then
  DISPLAY_SOCKET="/tmp/.X11-unix/X${DISPLAY_NUMBER}"
else
  DISPLAY_SOCKET=""
fi
if [[ -n "${DISPLAY_SOCKET}" && ! -S "${DISPLAY_SOCKET}" && -x "$(command -v Xvfb || true)" ]]; then
  nohup Xvfb "${DISPLAY_VALUE}" -screen 0 1280x800x24 -nolisten tcp \
    >"${LOG_DIR}/xvfb-${DISPLAY_NUMBER}.log" 2>&1 &
  echo $! >"${LOG_DIR}/xvfb-${DISPLAY_NUMBER}.pid"
  for _ in $(seq 1 20); do
    [[ -S "${DISPLAY_SOCKET}" ]] && break
    sleep 0.25
  done
fi
if [[ -n "${DISPLAY_SOCKET}" && ! -S "${DISPLAY_SOCKET}" ]]; then
  echo "Display ${DISPLAY_VALUE} is not available; install/start X or Xvfb before launching Aglit." >&2
  exit 1
fi
if command -v xfwm4 >/dev/null 2>&1 &&
   command -v xfdesktop >/dev/null 2>&1 &&
   command -v xfce4-panel >/dev/null 2>&1 &&
   ! pgrep -u "$(id -u)" -x xfwm4 >/dev/null 2>&1; then
  if command -v dbus-run-session >/dev/null 2>&1; then
    nohup env DISPLAY="${DISPLAY_VALUE}" dbus-run-session -- bash -lc 'xfwm4 --replace & xfdesktop & xfce4-panel & wait' \
      >"${LOG_DIR}/xfce-${DISPLAY_NUMBER:-0}.log" 2>&1 &
  else
    nohup env DISPLAY="${DISPLAY_VALUE}" bash -lc 'xfwm4 --replace & xfdesktop & xfce4-panel & wait' \
      >"${LOG_DIR}/xfce-${DISPLAY_NUMBER:-0}.log" 2>&1 &
  fi
  for _ in $(seq 1 20); do
    pgrep -u "$(id -u)" -x xfwm4 >/dev/null 2>&1 && break
    sleep 0.25
  done
fi
if command -v xset >/dev/null 2>&1; then
  DISPLAY="${DISPLAY_VALUE}" xset -dpms >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY_VALUE}" xset s off >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY_VALUE}" xset s noblank >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY_VALUE}" xset dpms force on >/dev/null 2>&1 || true
  DISPLAY="${DISPLAY_VALUE}" xset s reset >/dev/null 2>&1 || true
fi
if command -v xsetroot >/dev/null 2>&1; then
  DISPLAY="${DISPLAY_VALUE}" xsetroot -solid '#1f6feb' >/dev/null 2>&1 || true
fi

DISPLAY="${DISPLAY_VALUE}" \
APPDIR="${APPDIR_VALUE}" \
NODE_ENV=production \
AGLIT_RUNTIME_MODE=production \
AGLIT_IS_PACKAGED=1 \
AGLIT_MANAGED_DEVICE=1 \
AGLIT_MANAGED_START_HIDDEN=1 \
AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1 \
AGLIT_REMOTE_ACCESS_DEVICE_ID="${MANAGED_DEVICE_ID}" \
AGLIT_REMOTE_ACCESS_DEVICE_NAME="${MANAGED_DEVICE_NAME}" \
ELECTRON_ENABLE_LOGGING=1 \
ELECTRON_ENABLE_STACK_DUMPING=1 \
nohup "${APP}" --enable-logging --v=1 --aglit-managed-start-hidden >"${STDOUT_LOG}" 2>"${STDERR_LOG}" &

echo $! >"${LOG_DIR}/aglit-linux-managed.pid"

ensure_chromium_extension() {
  if [[ "${ENSURE_CHROMIUM_EXTENSION}" != "1" ]]; then
    return 0
  fi

  local chrome_bin=""
  for candidate in chromium-browser chromium google-chrome google-chrome-stable; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      chrome_bin="$(command -v "${candidate}")"
      break
    fi
  done
  if [[ -z "${chrome_bin}" ]]; then
    echo "Chromium/Chrome executable not found for Linux managed extension bootstrap." >&2
    [[ "${REQUIRE_CHROMIUM_EXTENSION}" == "1" ]] && return 1
    return 0
  fi

  curl -fsS -X POST http://127.0.0.1:49117/system/chrome-extension-ensure >/dev/null 2>&1 || true
  curl -fsS -X POST http://127.0.0.1:49117/system/chrome-extension-install-native-host >/dev/null 2>&1 || true

  if ! pgrep -u "$(id -u)" -f 'chromium|google-chrome' >/dev/null 2>&1; then
    DISPLAY="${DISPLAY_VALUE}" nohup "${chrome_bin}" \
      --no-first-run \
      --disable-first-run-ui \
      --disable-default-apps \
      --new-window about:blank \
      >"${LOG_DIR}/chromium-extension-bootstrap.log" 2>&1 &
  fi

  for _ in $(seq 1 15); do
    if curl -fsS --max-time 3 http://127.0.0.1:49117/system/chrome-extension-status |
      grep -q '"connected":true'; then
      echo "Linux Chromium extension is connected."
      return 0
    fi
    sleep 1
  done

  echo "Linux Chromium extension did not connect." >&2
  tail -80 "${LOG_DIR}/chromium-extension-bootstrap.log" >&2 || true
  [[ "${REQUIRE_CHROMIUM_EXTENSION}" == "1" ]] && return 1
  return 0
}

if [[ "${WAIT_FOR_HEALTH}" == "1" ]]; then
  for _ in $(seq 1 90); do
    if curl -fsS --max-time 3 http://127.0.0.1:49117/health >/dev/null 2>&1 &&
       curl -fsS --max-time 3 http://127.0.0.1:49118/health >/dev/null 2>&1; then
      echo "Aglit Linux managed app is healthy."
      ensure_chromium_extension
      curl -fsS --max-time 3 http://127.0.0.1:49117/health
      echo
      curl -fsS --max-time 3 http://127.0.0.1:49118/health
      echo
      exit 0
    fi
    sleep 2
  done
  echo "Timed out waiting for Aglit Linux health endpoints." >&2
  tail -100 "${STDERR_LOG}" >&2 || true
  exit 1
fi
EOF

echo "Managed Linux app install complete."
