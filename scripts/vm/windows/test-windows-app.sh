#!/usr/bin/env bash

# Boot the Windows VM, copy the packaged installer, run a silent install, and validate --version.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
ARTIFACT_DIR="${SCRIPT_DIR}/artifacts"
mkdir -p "${ARTIFACT_DIR}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_cmd qemu-system-x86_64
require_cmd pwsh
require_cmd python3

INSTALLER_PATH="${AGLIT_WINDOWS_INSTALLER_PATH:-}"
if [[ -z "${INSTALLER_PATH}" ]]; then
  cat >&2 <<'EOF'
Set AGLIT_WINDOWS_INSTALLER_PATH to the packaged Windows installer (e.g., release/Aglit AI Setup.exe).
The file must live inside the repo so the VM can read it via \\10.0.2.4\qemu.
EOF
  exit 1
fi

if [[ ! -f "${INSTALLER_PATH}" ]]; then
  echo "Installer not found: ${INSTALLER_PATH}" >&2
  exit 1
fi

INSTALLER_ABS="$(cd -- "$(dirname "${INSTALLER_PATH}")" && pwd)/$(basename "${INSTALLER_PATH}")"
case "${INSTALLER_ABS}" in
  "${ROOT_DIR}"/*) ;;
  *)
    echo "Installer must reside inside ${ROOT_DIR} so it can be accessed via the SMB share (\\\\10.0.2.4\\qemu)." >&2
    exit 1
    ;;
esac

RELATIVE_PATH="${INSTALLER_ABS#${ROOT_DIR}/}"
RELATIVE_WIN="${RELATIVE_PATH//\//\\}"
INSTALLER_UNC="\\\\10.0.2.4\\qemu\\${RELATIVE_WIN}"

INSTALLER_ARGS="${AGLIT_WINDOWS_INSTALLER_ARGS:-/S}"
INSTALL_DIR="${AGLIT_WINDOWS_INSTALL_DIR:-C:\\Users\\WindowsDeveloper\\AppData\\Local\\Programs\\Aglit AI}"
APP_EXE="${AGLIT_WINDOWS_APP_EXE:-Aglit AI.exe}"
SMOKE_ARGS="${AGLIT_WINDOWS_SMOKE_ARGS:---version}"
INSTALLER_DEST="${AGLIT_WINDOWS_INSTALLER_DEST:-C:\\Users\\WindowsDeveloper\\Downloads\\aglit-ai-installer.exe}"
WINRM_USER="${WINRM_USER:-Aglit VM}"
WINRM_PASS="${WINRM_PASS:-REDACTED_GUEST_PASSWORD}"
SMB_USERNAME="${AGLIT_WINDOWS_SMB_USERNAME:-}"
SMB_PASSWORD="${AGLIT_WINDOWS_SMB_PASSWORD:-}"
WINRM_PORT="${WINRM_PORT:-55985}"
DISK_PATH="${SCRIPT_DIR}/artifacts/aglit-windows.qcow2"
VM_LOG="${ARTIFACT_DIR}/test-windows.log"

if [[ ! -f "${DISK_PATH}" ]]; then
  echo "Windows disk image not found; running create-image.sh (this downloads ~20GB)." >&2
  (cd "${SCRIPT_DIR}" && bash create-image.sh)
fi

cleanup() {
  if [[ -n "${VM_PID:-}" ]]; then
    kill "${VM_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "Starting Windows VM (logs: ${VM_LOG})..."
"${SCRIPT_DIR}/run-vm.sh" -display none >"${VM_LOG}" 2>&1 &
VM_PID=$!

wait_for_port() {
  python3 - "$@" <<'PY'
import socket, sys, time
args = sys.argv[1:]
if len(args) < 2:
    sys.exit(1)
host = args[0]
port = int(args[1])
timeout = int(args[2]) if len(args) > 2 else 600
deadline = time.time() + timeout
while time.time() < deadline:
    s = socket.socket()
    s.settimeout(2)
    try:
        s.connect((host, port))
    except OSError:
        time.sleep(2)
        continue
    else:
        s.close()
        sys.exit(0)
print(f"Timed out waiting for {host}:{port}")
sys.exit(1)
PY
}

echo "Waiting for WinRM on localhost:${WINRM_PORT}..."
wait_for_port "127.0.0.1" "${WINRM_PORT}" 600

PS_SCRIPT=$(cat <<'EOF'
param(
  [int]$WinrmPort,
  [string]$WinrmUser,
  [string]$WinrmPass,
  [string]$InstallerSharePath,
  [string]$InstallerArguments,
  [string]$InstallDir,
  [string]$ExecutableName,
  [string]$SmokeArguments,
  [string]$InstallerCopyPath,
  [string]$ShareUsername,
  [string]$SharePassword
)
$ErrorActionPreference = 'Stop'
$secure = ConvertTo-SecureString $WinrmPass -AsPlainText -Force
$credential = [System.Management.Automation.PSCredential]::new($WinrmUser, $secure)
$provisionScript = '\\10.0.2.4\qemu\scripts\vm\windows\provision.ps1'
Invoke-Command -ComputerName 'localhost' -Port $WinrmPort -Authentication Negotiate -Credential $credential -ScriptBlock {
  param($scriptPath, $sharePath, $installerArgs, $installDir, $exeName, $smokeArgs, $installerCopyPath, $shareUser, $sharePass)
  & pwsh -File $scriptPath `
    -RunInstallerSmoke `
    -InstallerSharePath $sharePath `
    -InstallerArguments $installerArgs `
    -InstalledAppPath (Join-Path $installDir $exeName) `
    -SmokeArguments $smokeArgs `
    -InstallerCopyPath $installerCopyPath `
    -ShareUsername $shareUser `
    -SharePassword $sharePass
} -ArgumentList $provisionScript, $InstallerSharePath, $InstallerArguments, $InstallDir, $ExecutableName, $SmokeArguments, $InstallerCopyPath, $ShareUsername, $SharePassword
try {
  Invoke-Command -ComputerName 'localhost' -Port $WinrmPort -Authentication Negotiate -Credential $credential -ScriptBlock { Stop-Computer -Force } | Out-Null
} catch {
  Write-Host "Stop-Computer returned: $($_.Exception.Message)"
}
EOF
)

pwsh -NoLogo -NoProfile -NonInteractive -Command "$PS_SCRIPT" \
  -WinrmPort "${WINRM_PORT}" \
  -WinrmUser "${WINRM_USER}" \
  -WinrmPass "${WINRM_PASS}" \
  -InstallerSharePath "${INSTALLER_UNC}" \
  -InstallerArguments "${INSTALLER_ARGS}" \
  -InstallDir "${INSTALL_DIR}" \
  -ExecutableName "${APP_EXE}" \
  -SmokeArguments "${SMOKE_ARGS}" \
  -InstallerCopyPath "${INSTALLER_DEST}" \
  -ShareUsername "${SMB_USERNAME}" \
  -SharePassword "${SMB_PASSWORD}"

echo "Smoke test completed. Waiting for VM shutdown..."
wait "${VM_PID}" >/dev/null 2>&1 || true
VM_PID=
echo "Windows installer smoke test passed."
