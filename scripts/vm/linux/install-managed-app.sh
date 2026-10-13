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
MANAGED_WORKSPACE_IDS="${AGLIT_MANAGED_WORKSPACE_IDS:-}"
MANAGED_PRIVATE_KEY_PATH="${AGLIT_MANAGED_PRIVATE_KEY_PATH:-}"
GUEST_SSH_KEY_PATH="${AGLIT_LINUX_GUEST_SSH_KEY_PATH:-}"
APP_ENV_FILE="${AGLIT_LINUX_APP_ENV_FILE:-}"
REMOTE_APP_ENV_FILE="${AGLIT_LINUX_REMOTE_APP_ENV_FILE:-/home/${SSH_USER}/.config/Aglit AI/managed-env.sh}"
INSTALL_RUNTIME_DEPS="${AGLIT_LINUX_INSTALL_RUNTIME_DEPS:-1}"
WAIT_FOR_HEALTH="${AGLIT_LINUX_WAIT_FOR_HEALTH:-1}"
ENSURE_CHROMIUM_EXTENSION="${AGLIT_LINUX_ENSURE_CHROMIUM_EXTENSION:-1}"
REQUIRE_CHROMIUM_EXTENSION="${AGLIT_LINUX_REQUIRE_CHROMIUM_EXTENSION:-0}"
AGLIT_CHROME_EXTENSION_IDS="${AGLIT_CHROME_EXTENSION_IDS:-bbobmchijgohbkajmidhccpdgmdfinno,eachkimkigjndnpfnaonddkfhpmahpkf}"
SSH_COMMAND_TIMEOUT_SECONDS="${AGLIT_LINUX_SSH_COMMAND_TIMEOUT_SECONDS:-60}"
SCP_COMMAND_TIMEOUT_SECONDS="${AGLIT_LINUX_SCP_COMMAND_TIMEOUT_SECONDS:-300}"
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

run_with_timeout() {
  local seconds="$1"
  shift
  perl -e '
    my $timeout = shift @ARGV;
    my $pid = fork();
    if (!defined $pid) { exit 125; }
    if ($pid == 0) {
      setpgrp(0, 0);
      exec @ARGV;
      exit 127;
    }
    local $SIG{ALRM} = sub {
      kill "TERM", -$pid;
      select undef, undef, undef, 1;
      kill "KILL", -$pid;
      exit 124;
    };
    alarm $timeout;
    waitpid($pid, 0);
    my $status = $?;
    alarm 0;
    exit($status >> 8);
  ' "${seconds}" "$@"
}

remote_ssh() {
  run_with_timeout "${SSH_COMMAND_TIMEOUT_SECONDS}" ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "$@"
}

remote_scp() {
  run_with_timeout "${SCP_COMMAND_TIMEOUT_SECONDS}" scp -P "${SSH_PORT}" "${SSH_OPTS[@]}" "$@"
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
  until remote_ssh "echo vm-ready" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [[ "${attempt}" -ge "${max_attempts}" ]]; then
      echo "SSH port ${SSH_PORT} did not become available after $((max_attempts * 2)) seconds." >&2
      exit 1
    fi
    sleep 2
  done
}

wait_for_ssh

REMOTE_APPIMAGE_PATH="${REMOTE_APP_PATH}"

host_epoch="$(date -u '+%s')"
remote_ssh \
  "$(remote_assign HOST_EPOCH "${host_epoch}")" \
  bash <<'EOF'
set -euo pipefail
sudo date -u -s "@${HOST_EPOCH}" >/dev/null 2>&1 || true
sudo hwclock -w >/dev/null 2>&1 || true
sudo timedatectl set-ntp true >/dev/null 2>&1 || true
sudo systemctl restart systemd-timesyncd >/dev/null 2>&1 || true
EOF

if [[ -n "${APP_PATH}" ]]; then
  echo "Copying Linux AppImage to ${SSH_TARGET}:${REMOTE_APP_PATH}..."
  remote_ssh \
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
    re.compile(r"cloudflared tunnel .*--token"),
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
  remote_scp "${APP_PATH}" "${SSH_TARGET}:${REMOTE_APP_PATH}.incoming"
  remote_ssh \
    "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
    bash -c "'mv \"\${REMOTE_APP_PATH}.incoming\" \"\${REMOTE_APP_PATH}\" && chmod +x \"\${REMOTE_APP_PATH}\"'"
  remote_ssh \
    "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
    bash <<'EOF'
set -euo pipefail

app_parent="$(dirname "${REMOTE_APP_PATH}")"
app_name="$(basename "${REMOTE_APP_PATH}")"
app_dir="${app_parent}/squashfs-root"
extract_log="${app_parent}/appimage-extract.log"

rm -rf "${app_dir}" "${app_dir}.next" "${app_dir}.previous"
(
  cd "${app_parent}"
  "./${app_name}" --appimage-extract >"${extract_log}" 2>&1
)
if [[ ! -d "${app_dir}/resources" ]]; then
  echo "Linux AppImage extraction did not produce ${app_dir}/resources" >&2
  tail -80 "${extract_log}" >&2 || true
  exit 1
fi
chmod +x "${app_dir}/@aglit-aidesktop-app" 2>/dev/null || true
chmod +x "${app_dir}/AppRun" 2>/dev/null || true
EOF
  REMOTE_APPDIR="${REMOTE_APP_PATH%/*}/squashfs-root"
  REMOTE_APP_PATH="${REMOTE_APPDIR}/@aglit-aidesktop-app"
else
  if [[ -n "${AGLIT_REMOTE_APP_PATH:-}" ]]; then
    REMOTE_APP_PATH="${AGLIT_REMOTE_APP_PATH}"
  fi
fi

if [[ -n "${DELTA_ARCHIVE}" ]]; then
  echo "Applying Linux fast delta to existing guest AppDir..."
  remote_delta_path="/home/${SSH_USER}/artifacts/managed-linux-delta.tar"
  remote_ssh "mkdir -p \"/home/${SSH_USER}/artifacts\""
  remote_scp "${DELTA_ARCHIVE}" "${SSH_TARGET}:${remote_delta_path}.incoming"
  remote_ssh \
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
    re.compile(r"cloudflared tunnel .*--token"),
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

if [[ -z "${REMOTE_APPDIR}" ]]; then
  remote_appdir_candidate="${REMOTE_APP_PATH%/*}/squashfs-root"
  if remote_ssh \
    "$(remote_assign REMOTE_APPDIR_CANDIDATE "${remote_appdir_candidate}")" \
    bash -c "'test -d \"\${REMOTE_APPDIR_CANDIDATE}/resources\"'"; then
    REMOTE_APPDIR="${remote_appdir_candidate}"
    if remote_ssh \
      "$(remote_assign REMOTE_APPDIR "${REMOTE_APPDIR}")" \
      bash -c "'test -x \"\${REMOTE_APPDIR}/@aglit-aidesktop-app\"'"; then
      REMOTE_APP_PATH="${REMOTE_APPDIR}/@aglit-aidesktop-app"
    elif remote_ssh \
      "$(remote_assign REMOTE_APPDIR "${REMOTE_APPDIR}")" \
      bash -c "'test -x \"\${REMOTE_APPDIR}/AppRun\"'"; then
      REMOTE_APP_PATH="${REMOTE_APPDIR}/AppRun"
    fi
  fi
fi

if [[ -n "${REMOTE_APPDIR}" ]]; then
  remote_ssh \
    "$(remote_assign REMOTE_APPDIR "${REMOTE_APPDIR}")" \
    "$(remote_assign REMOTE_APPIMAGE_PATH "${REMOTE_APPIMAGE_PATH}")" \
    bash <<'EOF'
set -euo pipefail

required_root_files=(
  resources.pak
  snapshot_blob.bin
  v8_context_snapshot.bin
)
missing=0
for file_name in "${required_root_files[@]}"; do
  if [[ ! -s "${REMOTE_APPDIR}/${file_name}" ]]; then
    missing=1
    break
  fi
done
if [[ "${missing}" != "1" ]]; then
  exit 0
fi
if [[ ! -x "${REMOTE_APPIMAGE_PATH}" ]]; then
  echo "Linux AppDir is missing Electron root files, and AppImage repair source is unavailable: ${REMOTE_APPIMAGE_PATH}" >&2
  exit 1
fi

repair_dir="$(mktemp -d /tmp/aglit-appimage-root-repair.XXXXXX)"
trap 'rm -rf "${repair_dir}"' EXIT
(
  cd "${repair_dir}"
  "${REMOTE_APPIMAGE_PATH}" --appimage-extract >/tmp/aglit-appimage-root-repair.log 2>&1
)
repair_root="${repair_dir}/squashfs-root"
for file_name in \
  resources.pak \
  snapshot_blob.bin \
  v8_context_snapshot.bin \
  vk_swiftshader_icd.json \
  libEGL.so \
  libGLESv2.so \
  libffmpeg.so \
  libvk_swiftshader.so \
  libvulkan.so.1 \
  chrome_crashpad_handler \
  chrome_100_percent.pak \
  chrome_200_percent.pak \
  icudtl.dat; do
  if [[ -e "${repair_root}/${file_name}" ]]; then
    cp -a "${repair_root}/${file_name}" "${REMOTE_APPDIR}/${file_name}"
  fi
done
if [[ -d "${repair_root}/locales" ]]; then
  rm -rf "${REMOTE_APPDIR}/locales"
  cp -a "${repair_root}/locales" "${REMOTE_APPDIR}/locales"
fi
chmod +x "${REMOTE_APPDIR}/chrome_crashpad_handler" 2>/dev/null || true
for file_name in "${required_root_files[@]}"; do
  if [[ ! -s "${REMOTE_APPDIR}/${file_name}" ]]; then
    echo "Linux AppDir repair did not restore required root file: ${file_name}" >&2
    exit 1
  fi
done
EOF
fi

if [[ -n "${MANAGED_PRIVATE_KEY_PATH}" ]]; then
  if [[ ! -f "${MANAGED_PRIVATE_KEY_PATH}" ]]; then
    echo "Managed private key not found: ${MANAGED_PRIVATE_KEY_PATH}" >&2
    exit 1
  fi
  echo "Copying managed private key into the guest runtime profile..."
  remote_ssh "mkdir -p \"/home/${SSH_USER}/.config/Aglit AI\""
  remote_scp "${MANAGED_PRIVATE_KEY_PATH}" "${SSH_TARGET}:/home/${SSH_USER}/.config/Aglit AI/app-rsa-key.pem"
  remote_ssh "chmod 600 \"/home/${SSH_USER}/.config/Aglit AI/app-rsa-key.pem\""
fi

if [[ -n "${APP_ENV_FILE}" ]]; then
  if [[ ! -f "${APP_ENV_FILE}" ]]; then
    echo "Runtime env file not found: ${APP_ENV_FILE}" >&2
    exit 1
  fi
  echo "Copying managed runtime env file into the guest profile..."
  remote_ssh "mkdir -p \"$(dirname "${REMOTE_APP_ENV_FILE}")\""
  remote_scp "${APP_ENV_FILE}" "${SSH_TARGET}:${REMOTE_APP_ENV_FILE}"
  remote_ssh "chmod 600 \"${REMOTE_APP_ENV_FILE}\""
fi

echo "Configuring and launching managed Linux app..."
remote_ssh \
  "$(remote_assign REMOTE_APP_PATH "${REMOTE_APP_PATH}")" \
  "$(remote_assign REMOTE_APPDIR "${REMOTE_APPDIR}")" \
  "$(remote_assign REMOTE_LOG_DIR "${REMOTE_LOG_DIR}")" \
  "$(remote_assign MANAGED_DEVICE_ID "${MANAGED_DEVICE_ID}")" \
  "$(remote_assign MANAGED_DEVICE_NAME "${MANAGED_DEVICE_NAME}")" \
  "$(remote_assign MANAGED_WORKSPACE_IDS "${MANAGED_WORKSPACE_IDS}")" \
  "$(remote_assign REMOTE_APP_ENV_FILE "${REMOTE_APP_ENV_FILE}")" \
  "$(remote_assign INSTALL_RUNTIME_DEPS "${INSTALL_RUNTIME_DEPS}")" \
  "$(remote_assign WAIT_FOR_HEALTH "${WAIT_FOR_HEALTH}")" \
  "$(remote_assign ENSURE_CHROMIUM_EXTENSION "${ENSURE_CHROMIUM_EXTENSION}")" \
  "$(remote_assign REQUIRE_CHROMIUM_EXTENSION "${REQUIRE_CHROMIUM_EXTENSION}")" \
  "$(remote_assign AGLIT_CHROME_EXTENSION_IDS "${AGLIT_CHROME_EXTENSION_IDS}")" \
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
SERVICE_ONLY="${AGLIT_MANAGED_LINUX_SERVICE_ONLY:-0}"
FALLBACK_TO_ELECTRON="${AGLIT_MANAGED_LINUX_FALLBACK_ELECTRON:-0}"
STARTUP_CHROMIUM_CHECK="${AGLIT_LINUX_CHROMIUM_EXTENSION_STARTUP_CHECK:-0}"

mkdir -p "$(dirname "${APP}")" "${LOG_DIR}" "${CONFIG_DIR}"
chmod +x "${APP}"
if [[ -z "${APPDIR_VALUE}" && "${APP}" == */squashfs-root/* ]]; then
  APPDIR_VALUE="${APP%%/squashfs-root/*}/squashfs-root"
fi
if [[ -n "${APPDIR_VALUE}" ]]; then
  RUNTIME_NODE_PATH="${APPDIR_VALUE}/resources/app.asar.unpacked/dist-electron/runtime/node"
fi

if [[ "${INSTALL_RUNTIME_DEPS}" == "1" ||
      ! -x "$(command -v Xvfb || true)" ||
      ! -x "$(command -v xdotool || true)" ||
      ! -x "$(command -v wmctrl || true)" ||
      ( ! -e /usr/lib/aarch64-linux-gnu/libz.so && ! -e /usr/lib/x86_64-linux-gnu/libz.so ) ]]; then
  sudo rm -rf /var/lib/apt/lists/*
  sudo mkdir -p /var/lib/apt/lists/partial
  sudo apt-get clean
  sudo apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
    libfuse2 \
    zlib1g \
    zlib1g-dev \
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
    xdotool \
    wmctrl \
    xvfb \
    chromium-browser \
    snapd \
    xdg-utils \
    curl
fi

is_playwright_browser_path() {
  local candidate="${1:-}"
  local resolved=""
  if [[ -n "${candidate}" ]]; then
    resolved="$(readlink -f "${candidate}" 2>/dev/null || printf '%s' "${candidate}")"
  fi
  [[ "${candidate}" == *"/.cache/ms-playwright/"* || "${candidate}" == *"/ms-playwright/"* ||
     "${resolved}" == *"/.cache/ms-playwright/"* || "${resolved}" == *"/ms-playwright/"* ]]
}

is_usable_chromium_bin() {
  local candidate="${1:-}"
  if [[ -z "${candidate}" || ! -x "${candidate}" ]]; then
    return 1
  fi
  if is_playwright_browser_path "${candidate}"; then
    return 1
  fi

  local version_output=""
  version_output="$(timeout 8s "${candidate}" --version 2>&1 || true)"
  if [[ "${version_output}" != *"Google Chrome"* && "${version_output}" != *"Chromium"* ]]; then
    return 1
  fi
  if [[ "${version_output}" == *"requires the chromium snap"* ||
        "${version_output}" == *"cannot communicate with server"* ]]; then
    return 1
  fi

  local launch_output=""
  launch_output="$(timeout 12s "${candidate}" --headless --no-sandbox --disable-gpu --dump-dom about:blank 2>&1 || true)"
  if [[ "${launch_output}" == *"cannot communicate with server"* ||
        "${launch_output}" == *"not connected to the gnome"* ||
        "${launch_output}" == *"requires the chromium snap"* ||
        "${launch_output}" == *"snapctl"* ]]; then
    return 1
  fi
  return 0
}

find_usable_chromium_bin() {
  local candidate=""
  local resolved=""
  for candidate in google-chrome google-chrome-stable /snap/bin/chromium /var/lib/snapd/snap/bin/chromium chromium chromium-browser; do
    if [[ "${candidate}" == /* ]]; then
      resolved="${candidate}"
    elif command -v "${candidate}" >/dev/null 2>&1; then
      resolved="$(command -v "${candidate}")"
    else
      continue
    fi
    if is_usable_chromium_bin "${resolved}"; then
      printf '%s\n' "${resolved}"
      return 0
    fi
  done
  return 1
}

ensure_linux_browser_runtime() {
  if [[ "${ENSURE_CHROMIUM_EXTENSION}" != "1" ]]; then
    return 0
  fi
  if find_usable_chromium_bin >/dev/null 2>&1; then
    return 0
  fi

  if [[ "$(uname -m)" == "x86_64" ]]; then
    chrome_deb="/tmp/google-chrome-stable_current_amd64.deb"
    if curl -fsSL -o "${chrome_deb}" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb; then
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y "${chrome_deb}" || true
    fi
    if find_usable_chromium_bin >/dev/null 2>&1; then
      return 0
    fi
  fi

  if ! command -v snap >/dev/null 2>&1; then
    sudo apt-get update
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y snapd
  fi
  sudo systemctl enable --now snapd.socket >/dev/null 2>&1 || true
  sudo systemctl start snapd.service >/dev/null 2>&1 || true
  if ! timeout 300s sudo snap install chromium >/tmp/aglit-chromium-snap-install.log 2>&1; then
    cat /tmp/aglit-chromium-snap-install.log >&2 || true
  fi

  for _ in $(seq 1 60); do
    sudo systemctl start snapd.socket snapd.service >/dev/null 2>&1 || true
    if find_usable_chromium_bin >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done

  if find_usable_chromium_bin >/dev/null 2>&1; then
    return 0
  fi

  echo "No usable real Chrome/Chromium executable found for Linux managed browser bootstrap." >&2
  echo "Rejected Playwright-managed Chromium and Ubuntu chromium-browser snap placeholders." >&2
  [[ "${REQUIRE_CHROMIUM_EXTENSION}" == "1" ]] && return 1
  return 0
}

ensure_linux_browser_runtime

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

repair_linux_better_sqlite3_native() {
  if [[ -z "${APPDIR_VALUE}" ]]; then
    return 0
  fi

  local native_path="${APPDIR_VALUE}/resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
  local cache_path="${AGLIT_LINUX_BETTER_SQLITE3_NATIVE_PATH:-}"
  local native_description=""

  if [[ -f "${native_path}" ]]; then
    native_description="$(file -b "${native_path}" 2>/dev/null || true)"
  fi
  if [[ "${native_description}" == ELF* && "${native_description}" == *"aarch64"* ]]; then
    return 0
  fi

  if [[ -z "${cache_path}" ]]; then
    cache_path="$(
      find "${HOME}/.cache/aglit/native/better-sqlite3" \
        -path '*/better_sqlite3.node' \
        -type f \
        -print 2>/dev/null | sort -r | head -1
    )"
  fi

  if [[ -n "${cache_path}" && -f "${cache_path}" ]]; then
    echo "Repairing Linux better-sqlite3 native module from managed cache..."
    mkdir -p "$(dirname "${native_path}")"
    cp "${cache_path}" "${native_path}"
    chmod 755 "${native_path}"
    return 0
  fi

  echo "Linux better-sqlite3 native module is missing or not a Linux aarch64 binary; conversation search indexing may be unavailable until the native module is repaired." >&2
}

repair_linux_better_sqlite3_native

linux_native_description_matches_arch() {
  local description="${1:-}"
  local machine_arch
  machine_arch="$(uname -m)"
  if [[ "${description}" != ELF* ]]; then
    return 1
  fi
  case "${machine_arch}" in
    aarch64|arm64)
      [[ "${description}" == *"aarch64"* || "${description}" == *"ARM aarch64"* ]]
      ;;
    x86_64|amd64)
      [[ "${description}" == *"x86-64"* || "${description}" == *"x86_64"* ]]
      ;;
    *)
      return 0
      ;;
  esac
}

copy_linux_node_pty_cache_file() {
  local cache_root="${1:-}"
  local file_name="${2:-}"
  local target_path="${3:-}"
  local cache_path=""
  if [[ -z "${cache_root}" || -z "${file_name}" || -z "${target_path}" ]]; then
    return 1
  fi

  cache_path="$(
    find "${cache_root}" \
      -path "*/${file_name}" \
      -type f \
      -print 2>/dev/null | sort -r | head -1
  )"
  if [[ -z "${cache_path}" || ! -f "${cache_path}" ]]; then
    return 1
  fi

  mkdir -p "$(dirname "${target_path}")"
  cp "${cache_path}" "${target_path}"
  chmod 755 "${target_path}"
}

assert_linux_node_pty_native() {
  if [[ -z "${APPDIR_VALUE}" ]]; then
    return 0
  fi

  local release_dir="${APPDIR_VALUE}/resources/app.asar.unpacked/node_modules/node-pty/build/Release"
  local pty_path="${release_dir}/pty.node"
  local spawn_helper_path="${release_dir}/spawn-helper"
  local cache_root="${AGLIT_LINUX_NODE_PTY_NATIVE_CACHE_DIR:-${HOME}/.cache/aglit/native/node-pty}"
  local packaged_prebuild_root="${APPDIR_VALUE}/resources/app.asar.unpacked/node_modules"
  local packaged_prebuild_path=""
  local pty_description=""
  local spawn_description=""

  if [[ -f "${pty_path}" ]]; then
    pty_description="$(file -b "${pty_path}" 2>/dev/null || true)"
  fi
  if ! linux_native_description_matches_arch "${pty_description}"; then
    packaged_prebuild_path="$(
      find "${packaged_prebuild_root}" \
        -path '*/@lydell/node-pty-linux-*/pty.node' \
        -type f \
        -print 2>/dev/null | sort -r | head -1
    )"
    if [[ -n "${packaged_prebuild_path}" && -f "${packaged_prebuild_path}" ]]; then
      local packaged_description
      packaged_description="$(file -b "${packaged_prebuild_path}" 2>/dev/null || true)"
      if linux_native_description_matches_arch "${packaged_description}"; then
        mkdir -p "${release_dir}"
        cp "${packaged_prebuild_path}" "${pty_path}"
        chmod 755 "${pty_path}"
        echo "Repaired Linux node-pty pty.node from packaged @lydell prebuild."
        pty_description="${packaged_description}"
      fi
    fi
  fi
  if ! linux_native_description_matches_arch "${pty_description}"; then
    if copy_linux_node_pty_cache_file "${cache_root}" "pty.node" "${pty_path}"; then
      echo "Repaired Linux node-pty pty.node from managed native cache."
      pty_description="$(file -b "${pty_path}" 2>/dev/null || true)"
    fi
  fi

  if [[ -f "${spawn_helper_path}" ]]; then
    spawn_description="$(file -b "${spawn_helper_path}" 2>/dev/null || true)"
  fi
  if ! linux_native_description_matches_arch "${spawn_description}"; then
    if copy_linux_node_pty_cache_file "${cache_root}" "spawn-helper" "${spawn_helper_path}"; then
      echo "Repaired Linux node-pty spawn-helper from managed native cache."
      spawn_description="$(file -b "${spawn_helper_path}" 2>/dev/null || true)"
    fi
  fi

  if ! linux_native_description_matches_arch "${pty_description}"; then
    cat >&2 <<EOF_NATIVE
Linux node-pty native module is missing or not a Linux binary for this VM.
  pty.node: ${pty_description:-missing}

Terminal sessions require a Linux-built node-pty baseline. Deploy a full Linux-built AppImage/AppDir first, or seed ${cache_root} with Linux node-pty build/Release artifacts before applying fast deltas.
EOF_NATIVE
    exit 1
  fi

  if ! linux_native_description_matches_arch "${spawn_description}"; then
    echo "Linux node-pty spawn-helper is not present; continuing because the packaged Linux @lydell node-pty prebuild does not use spawn-helper."
  fi
}

assert_linux_node_pty_native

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
settings["runInVirtualMachine"] = True
settings["managedStartHidden"] = True
settings["toolApprovalMode"] = "intelligent"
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
    re.compile(r"aglit-managed-node-server"),
    re.compile(r"@aglit-aidesktop-app"),
    re.compile(r"Aglit\.AppImage"),
    re.compile(r"Aglit\.AI-.*linux.*AppImage"),
    re.compile(r"/tmp/\.mount_Aglit\."),
    re.compile(r"app\.asar.*desktop"),
    re.compile(r"cloudflared tunnel .*--url http://localhost:49118"),
    re.compile(r"cloudflared tunnel .*--token"),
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

write_managed_service_runner() {
  cat >"${LOG_DIR}/aglit-managed-node-server.js" <<'JS'
process.title = 'aglit-managed-node-server';
const Module = require('module');
const originalLoad = Module._load;
const electronStub = {
  app: {
    isPackaged: true,
    getName: () => 'Aglit AI',
    getVersion: () => process.env.npm_package_version || '0.0.0',
    getPath: name => {
      if (name === 'userData') return '/home/aglit/.config/Aglit AI';
      if (name === 'temp') return '/tmp';
      if (name === 'logs') return '/home/aglit/artifacts';
      if (name === 'home') return '/home/aglit';
      return '/home/aglit';
    },
    whenReady: () => Promise.resolve(),
    on: () => undefined,
    once: () => undefined,
    off: () => undefined,
    quit: () => undefined,
  },
  BrowserWindow: Object.assign(function BrowserWindow() {}, {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
    fromWebContents: () => null,
  }),
  shell: {
    openExternal: async () => undefined,
    openPath: async () => '',
    showItemInFolder: () => undefined,
  },
  dialog: {
    showErrorBox: () => undefined,
    showMessageBox: async () => ({ response: 0 }),
  },
  session: {
    defaultSession: {
      cookies: { get: async () => [], set: async () => undefined, remove: async () => undefined },
      clearStorageData: async () => undefined,
      webRequest: { onHeadersReceived: () => undefined },
    },
  },
  ipcMain: {
    on: () => undefined,
    once: () => undefined,
    handle: () => undefined,
    removeHandler: () => undefined,
    removeAllListeners: () => undefined,
  },
  screen: {
    getPrimaryDisplay: () => ({ id: 0, bounds: { x: 0, y: 0, width: 1280, height: 800 }, scaleFactor: 1 }),
    getAllDisplays: () => [],
  },
};
Module._load = function managedElectronLoad(request, parent, isMain) {
  if (request === 'electron') {
    return electronStub;
  }
  return originalLoad.call(this, request, parent, isMain);
};
require('reflect-metadata');

const server = require('/home/aglit/Apps/squashfs-root/resources/app.asar.unpacked/dist-electron/desktop-app/api/src/server.js');
const remoteAccessServer = require('/home/aglit/Apps/squashfs-root/resources/app.asar.unpacked/dist-electron/desktop-app/api/src/remote-access-server.js');
const remoteWebhookServer = require('/home/aglit/Apps/squashfs-root/resources/app.asar.unpacked/dist-electron/desktop-app/api/src/remote-webhook-server.js');

(async () => {
  const main = await server.startServer({ skipWarmup: true });
  const remote = await remoteAccessServer.startRemoteAccessServer({
    port: Number(process.env.REMOTE_ACCESS_SERVER_PORT || 49118),
  });
  const webhook = await remoteWebhookServer
    .startRemoteWebhookServer({ port: Number(process.env.REMOTE_WEBHOOK_PORT || 49120) })
    .catch(error => {
      console.warn('[managed-node] remote webhook failed:', error?.message || error);
      return null;
    });

  console.log('[managed-node] ready');

  const closeServer = target =>
    new Promise(resolve => {
      if (!target) {
        resolve();
        return;
      }
      const candidate = target.server || target.httpServer || target;
      if (candidate && typeof candidate.close === 'function') {
        candidate.close(() => resolve());
        return;
      }
      if (typeof target.close === 'function') {
        Promise.resolve(target.close()).finally(resolve);
        return;
      }
      resolve();
    });

  const shutdown = async () => {
    await closeServer(webhook);
    await closeServer(remote);
    await Promise.resolve(main?.close?.()).catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})().catch(error => {
  console.error('[managed-node] failed:', error);
  process.exit(1);
});
JS
}

resolve_managed_app_cpu() {
  local configured_cpu="${AGLIT_MANAGED_APP_CPU:-}"
  if [[ -n "${configured_cpu}" && "${configured_cpu}" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "${configured_cpu}"
    return 0
  fi
  local cpu_count
  cpu_count="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || printf '1')"
  if [[ ! "${cpu_count}" =~ ^[0-9]+$ || "${cpu_count}" -le 1 ]]; then
    printf '0\n'
    return 0
  fi
  printf '%s\n' "$((cpu_count - 1))"
}

collect_process_tree_pids() {
  local root_pid="${1:-}"
  [[ -n "${root_pid}" ]] || return 0
  printf '%s\n' "${root_pid}"
  local child_pid
  while IFS= read -r child_pid; do
    [[ -n "${child_pid}" ]] || continue
    collect_process_tree_pids "${child_pid}"
  done < <(pgrep -P "${root_pid}" 2>/dev/null || true)
}

prioritize_aglit_process() {
  local app_pid="${1:-}"
  [[ -n "${app_pid}" ]] || return 0
  local target_cpu
  target_cpu="$(resolve_managed_app_cpu)"
  local pid
  while IFS= read -r pid; do
    [[ -n "${pid}" ]] || continue
    renice -n -20 -p "${pid}" >/dev/null 2>&1 || renice -n -10 -p "${pid}" >/dev/null 2>&1 || renice -n -5 -p "${pid}" >/dev/null 2>&1 || true
    if command -v taskset >/dev/null 2>&1; then
      taskset -pc "${target_cpu}" "${pid}" >/dev/null 2>&1 || true
    fi
  done < <(collect_process_tree_pids "${app_pid}" | sort -u)
  if [[ -w "/proc/${app_pid}/oom_score_adj" ]]; then
    printf '%s\n' -800 >"/proc/${app_pid}/oom_score_adj" 2>/dev/null || true
  elif command -v sudo >/dev/null 2>&1; then
    printf '%s\n' -800 | sudo -n tee "/proc/${app_pid}/oom_score_adj" >/dev/null 2>&1 || true
  fi
}

launch_service_only() {
  if [[ -z "${APPDIR_VALUE}" ]]; then
    echo "Managed service-only mode requires an extracted AppDir." >&2
    return 1
  fi

  local service_node_path
  local service_app
  service_node_path="${APPDIR_VALUE}/resources/app.asar/node_modules:${APPDIR_VALUE}/resources/app.asar.unpacked/node_modules:${APPDIR_VALUE}/resources/app.asar.unpacked/node_modules/chromium-bidi/node_modules"
  service_app="${APP}"
  if [[ -x "${APPDIR_VALUE}/@aglit-aidesktop-app" ]]; then
    service_app="${APPDIR_VALUE}/@aglit-aidesktop-app"
  elif [[ -x "${APPDIR_VALUE}/AppRun" ]]; then
    service_app="${APPDIR_VALUE}/AppRun"
  fi

  write_managed_service_runner
  DISPLAY="${DISPLAY_VALUE}" \
  APPDIR="${APPDIR_VALUE}" \
  NODE_ENV=production \
  AGLIT_RUNTIME_MODE=production \
  AGLIT_IS_PACKAGED=1 \
  AGLIT_MANAGED_DEVICE=1 \
  AGLIT_MANAGED_START_HIDDEN=1 \
  AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1 \
  AGLIT_SKIP_STARTUP_RUNTIME_ENSURE="${AGLIT_SKIP_STARTUP_RUNTIME_ENSURE:-1}" \
  AGLIT_DISABLE_AUTO_UPDATER="${AGLIT_DISABLE_AUTO_UPDATER:-1}" \
  AGLIT_BACKGROUND_DEPENDENCY_INSTALL="${AGLIT_BACKGROUND_DEPENDENCY_INSTALL:-0}" \
  AGLIT_KOKORO_BACKGROUND_WARMUP="${AGLIT_KOKORO_BACKGROUND_WARMUP:-0}" \
  AGLIT_KOKORO_BOOTSTRAP_VENV="${AGLIT_KOKORO_BOOTSTRAP_VENV:-0}" \
  AGLIT_STT_BACKGROUND_WARMUP="${AGLIT_STT_BACKGROUND_WARMUP:-0}" \
  AGLIT_REMOTE_ACCESS_DEVICE_ID="${MANAGED_DEVICE_ID}" \
  AGLIT_REMOTE_ACCESS_DEVICE_NAME="${MANAGED_DEVICE_NAME}" \
  AGLIT_MANAGED_WORKSPACE_IDS="${MANAGED_WORKSPACE_IDS}" \
  NODE_PATH="${service_node_path}" \
  ELECTRON_RUN_AS_NODE=1 \
  ELECTRON_ENABLE_STACK_DUMPING=1 \
  nohup "${service_app}" "${LOG_DIR}/aglit-managed-node-server.js" >"${STDOUT_LOG}" 2>"${STDERR_LOG}" &
  local launched_pid="$!"
  prioritize_aglit_process "${launched_pid}"
  ( sleep 3; prioritize_aglit_process "${launched_pid}" ) >/dev/null 2>&1 &
}

launch_electron_app() {
  DISPLAY="${DISPLAY_VALUE}" \
  APPDIR="${APPDIR_VALUE}" \
  NODE_ENV=production \
  AGLIT_RUNTIME_MODE=production \
  AGLIT_IS_PACKAGED=1 \
  AGLIT_MANAGED_DEVICE=1 \
  AGLIT_MANAGED_START_HIDDEN=1 \
  AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1 \
  AGLIT_SKIP_STARTUP_RUNTIME_ENSURE="${AGLIT_SKIP_STARTUP_RUNTIME_ENSURE:-1}" \
  AGLIT_DISABLE_AUTO_UPDATER="${AGLIT_DISABLE_AUTO_UPDATER:-1}" \
  AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN="${AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN:-1}" \
  AGLIT_MANAGED_CREATE_LOCAL_WINDOW="${AGLIT_MANAGED_CREATE_LOCAL_WINDOW:-1}" \
  AGLIT_BACKGROUND_DEPENDENCY_INSTALL="${AGLIT_BACKGROUND_DEPENDENCY_INSTALL:-0}" \
  AGLIT_KOKORO_BACKGROUND_WARMUP="${AGLIT_KOKORO_BACKGROUND_WARMUP:-0}" \
  AGLIT_KOKORO_BOOTSTRAP_VENV="${AGLIT_KOKORO_BOOTSTRAP_VENV:-0}" \
  AGLIT_STT_BACKGROUND_WARMUP="${AGLIT_STT_BACKGROUND_WARMUP:-0}" \
  AGLIT_REMOTE_ACCESS_DEVICE_ID="${MANAGED_DEVICE_ID}" \
  AGLIT_REMOTE_ACCESS_DEVICE_NAME="${MANAGED_DEVICE_NAME}" \
  AGLIT_MANAGED_WORKSPACE_IDS="${MANAGED_WORKSPACE_IDS}" \
  ELECTRON_ENABLE_LOGGING=1 \
  ELECTRON_ENABLE_STACK_DUMPING=1 \
  nohup "${APP}" --enable-logging --v=1 --aglit-managed-start-hidden >"${STDOUT_LOG}" 2>"${STDERR_LOG}" &
  local launched_pid="$!"
  prioritize_aglit_process "${launched_pid}"
  ( sleep 3; prioritize_aglit_process "${launched_pid}" ) >/dev/null 2>&1 &
}

if [[ "${SERVICE_ONLY}" == "1" ]]; then
  echo "Launching managed Linux app in service-only mode."
  if ! launch_service_only; then
    if [[ "${FALLBACK_TO_ELECTRON}" == "1" ]]; then
      echo "Service-only launch setup failed; falling back to Electron app mode." >&2
      launch_electron_app
    else
      exit 1
    fi
  fi
else
  launch_electron_app
fi

echo $! >"${LOG_DIR}/aglit-linux-managed.pid"

ensure_chromium_extension() {
  if [[ "${ENSURE_CHROMIUM_EXTENSION}" != "1" ]]; then
    return 0
  fi

  local chrome_bin=""
  chrome_bin="$(find_usable_chromium_bin || true)"
  if [[ -z "${chrome_bin}" ]]; then
    echo "Usable Chromium/Chrome executable not found for Linux managed extension bootstrap." >&2
    [[ "${REQUIRE_CHROMIUM_EXTENSION}" == "1" ]] && return 1
    return 0
  fi

  sudo env AGLIT_CHROME_EXTENSION_IDS="${AGLIT_CHROME_EXTENSION_IDS}" python3 - <<'PY'
import json
import os

known_ids = [
    value.strip()
    for value in os.environ.get("AGLIT_CHROME_EXTENSION_IDS", "").split(",")
    if value.strip()
]

def discover_ids():
    roots = [
        os.path.expanduser("~/.config/google-chrome"),
        os.path.expanduser("~/.config/chromium"),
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
for directory in (
    "/etc/opt/chrome/policies/managed",
    "/etc/chromium/policies/managed",
    "/etc/chromium-browser/policies/managed",
    "/var/snap/chromium/common/chromium/policies/managed",
):
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, "aglit-extension-file-url-policy.json")
    # Merge each existing policy file independently; preserve other installs/settings.
    policy = {}
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as handle:
            policy = json.load(handle)
        if not isinstance(policy, dict):
            raise ValueError("Existing managed Chrome policy must be an object")
    settings = policy.setdefault("ExtensionSettings", {})
    if not isinstance(settings, dict):
        raise ValueError("Existing ExtensionSettings must be an object")
    for extension_id in extension_ids:
        record = settings.setdefault(extension_id, {})
        if not isinstance(record, dict):
            raise ValueError("Existing extension settings must be an object")
        record["file_url_navigation_allowed"] = True
    # Default Store install stays outside Aglit's file URL permission set.
    default_store_ids = ["dknlfmjaanfblgfdfebhijalfmhmjjjo", "bbobmchijgohbkajmidhccpdgmdfinno"]
    force_list = policy.setdefault("ExtensionInstallForcelist", [])
    if not isinstance(force_list, list) or not all(isinstance(entry, str) for entry in force_list):
        raise ValueError("Existing ExtensionInstallForcelist must be a list of strings")
    # Existing Tampermonkey stays until this guest has replacement acceptance.
    receipt_path = os.path.expanduser("~/.config/Aglit AI/webauthn-proxy/replacement-accepted.json")
    replacement_ready = False
    try:
        if not os.path.islink(receipt_path) and os.path.getsize(receipt_path) <= 4096:
            with open(receipt_path, "r", encoding="utf-8") as handle:
                receipt = json.load(handle)
            replacement_ready = isinstance(receipt, dict) and receipt.get("version") == "1.2.67" and receipt.get("features") == ["userScripts", "webAuthenticationProxy"]
    except (OSError, ValueError):
        pass
    force_list[:] = [entry for entry in force_list if not replacement_ready or entry != "dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx"]
    aglit_record = settings.setdefault("bbobmchijgohbkajmidhccpdgmdfinno", {})
    if not isinstance(aglit_record, dict):
        raise ValueError("Existing Aglit extension settings must be an object")
    aglit_record.update({"installation_mode": "force_installed", "update_url": "https://clients2.google.com/service/update2/crx", "minimum_version_required": "1.2.67"})
    for extension_id in default_store_ids:
        if not any(entry.split(";", 1)[0] == extension_id for entry in force_list):
            force_list.append(extension_id + ";https://clients2.google.com/service/update2/crx")
    policy_json = json.dumps(policy, indent=2, sort_keys=True) + "\n"
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(policy_json)
    os.chmod(path, 0o644)
print("Installed Chrome/Chromium file URL policy for extension ids: " + ", ".join(extension_ids))
PY

  curl -fsS -X POST http://127.0.0.1:49117/system/chrome-extension-ensure >/dev/null 2>&1 || true
  curl -fsS -X POST http://127.0.0.1:49117/system/chrome-extension-install-native-host >/dev/null 2>&1 || true

  if [[ "${STARTUP_CHROMIUM_CHECK}" != "1" ]]; then
    echo "Linux Chromium extension native host is installed; startup browser warm check is disabled."
    return 0
  fi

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
