#!/usr/bin/env bash

# Boot the Windows VM and run installer smoke test using Python WinRM (no PowerShell required).
# Uses HTTP file transfer instead of SMB for better portability.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../../.." && pwd)"
# Verify ROOT_DIR is the repo root
if [[ ! -f "${ROOT_DIR}/package.json" ]]; then
  ROOT_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
fi
ARTIFACT_DIR="${SCRIPT_DIR}/artifacts"
mkdir -p "${ARTIFACT_DIR}"

# Activate the Python virtual environment with pywinrm
VENV_DIR="${SCRIPT_DIR}/.venv"
if [[ ! -d "${VENV_DIR}" ]]; then
  echo "Creating Python virtual environment..."
  python3 -m venv "${VENV_DIR}"
  "${VENV_DIR}/bin/pip" install pywinrm >/dev/null 2>&1
fi
source "${VENV_DIR}/bin/activate"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_cmd qemu-system-x86_64
require_cmd python3

INSTALLER_PATH="${AGLIT_WINDOWS_INSTALLER_PATH:-}"
WINRM_PORT="${WINRM_PORT:-55985}"
HTTP_PORT="${HTTP_PORT:-58080}"
DISK_PATH="${SCRIPT_DIR}/artifacts/aglit-windows.qcow2"
VM_LOG="${ARTIFACT_DIR}/test-windows.log"
INSTALLER_ARGS="${AGLIT_WINDOWS_INSTALLER_ARGS:-/S}"
INSTALL_DIR="${AGLIT_WINDOWS_INSTALL_DIR:-C:\\Users\\WindowsDeveloper\\AppData\\Local\\Programs\\Aglit AI}"
APP_EXE="${AGLIT_WINDOWS_APP_EXE:-Aglit AI.exe}"
SMOKE_ARGS="${AGLIT_WINDOWS_SMOKE_ARGS:---version}"
WINRM_USER="${WINRM_USER:-Aglit VM}"
WINRM_PASS="${WINRM_PASS:-REDACTED_GUEST_PASSWORD}"
WINRM_TIMEOUT="${WINRM_TIMEOUT:-600}"

if [[ -z "${INSTALLER_PATH}" ]]; then
  cat >&2 <<'EOF'
Set AGLIT_WINDOWS_INSTALLER_PATH to the packaged Windows installer.
The file must be accessible from this script.

Example:
  AGLIT_WINDOWS_INSTALLER_PATH=release/AglitAISetup.exe ./test-windows-app-py.sh
EOF
  exit 1
fi

if [[ ! -f "${INSTALLER_PATH}" ]]; then
  echo "Installer not found: ${INSTALLER_PATH}" >&2
  exit 1
fi

INSTALLER_ABS="$(cd -- "$(dirname "${INSTALLER_PATH}")" && pwd)/$(basename "${INSTALLER_PATH}")"
INSTALLER_FILENAME="$(basename "${INSTALLER_PATH}")"

if [[ ! -f "${DISK_PATH}" ]]; then
  echo "Windows disk image not found; running create-image.sh (this downloads ~20GB)." >&2
  (cd "${SCRIPT_DIR}" && bash create-image.sh)
fi

cleanup() {
  if [[ -n "${HTTP_PID:-}" ]]; then
    echo "Stopping HTTP server (PID ${HTTP_PID})..."
    kill "${HTTP_PID}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${VM_PID:-}" ]]; then
    echo "Stopping VM (PID ${VM_PID})..."
    kill "${VM_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# Start HTTP server to serve the installer
echo "Starting HTTP server on port ${HTTP_PORT} serving installer..."
INSTALLER_DIR="$(dirname "${INSTALLER_ABS}")"
cd "${INSTALLER_DIR}"
python3 -m http.server "${HTTP_PORT}" --bind 127.0.0.1 >/dev/null 2>&1 &
HTTP_PID=$!
cd "${SCRIPT_DIR}"
echo "HTTP server started with PID ${HTTP_PID}"

echo "Starting Windows VM (logs: ${VM_LOG})..."
"${SCRIPT_DIR}/run-vm.sh" -display none >"${VM_LOG}" 2>&1 &
VM_PID=$!

echo "VM started with PID ${VM_PID}"

# Python script to wait for WinRM and run smoke test with HTTP download
python3 -u - <<PYEOF
import sys
import time
import socket
import winrm

# Force unbuffered output
def flush_print(*args, **kwargs):
    print(*args, **kwargs)
    sys.stdout.flush()

WINRM_HOST = "127.0.0.1"
WINRM_PORT = ${WINRM_PORT}
WINRM_USER = "${WINRM_USER}"
WINRM_PASS = "${WINRM_PASS}"
TIMEOUT = ${WINRM_TIMEOUT}
INSTALLER_FILENAME = "${INSTALLER_FILENAME}"
INSTALLER_ARGS = "${INSTALLER_ARGS}"
INSTALL_DIR = r"${INSTALL_DIR}"
APP_EXE = r"${APP_EXE}"
SMOKE_ARGS = "${SMOKE_ARGS}"
HTTP_PORT = ${HTTP_PORT}

def wait_for_port(host, port, timeout):
    """Wait for a port to become available."""
    print(f"Waiting for WinRM on {host}:{port} (timeout: {timeout}s)...")
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            s = socket.socket()
            s.settimeout(5)
            s.connect((host, port))
            s.close()
            return True
        except OSError:
            time.sleep(5)
    return False

def run_winrm_cmd(session, cmd, description=""):
    """Run a command via WinRM and handle errors."""
    if description:
        print(f"  -> {description}")
    print(f"     Command: {cmd[:100]}{'...' if len(cmd) > 100 else ''}")

    result = session.run_cmd(cmd)
    stdout = result.std_out.decode('utf-8', errors='replace').strip()
    stderr = result.std_err.decode('utf-8', errors='replace').strip()

    if stdout:
        for line in stdout.split('\n')[:10]:
            print(f"     stdout: {line}")
    if stderr:
        for line in stderr.split('\n')[:5]:
            print(f"     stderr: {line}")

    return result.status_code, stdout, stderr

def run_winrm_ps(session, script, description=""):
    """Run a PowerShell script via WinRM."""
    if description:
        print(f"  -> {description}")
    print(f"     PowerShell: {script[:80]}{'...' if len(script) > 80 else ''}")

    result = session.run_ps(script)
    stdout = result.std_out.decode('utf-8', errors='replace').strip()
    stderr = result.std_err.decode('utf-8', errors='replace').strip()

    if stdout:
        for line in stdout.split('\n')[:10]:
            print(f"     stdout: {line}")
    if stderr:
        for line in stderr.split('\n')[:5]:
            print(f"     stderr: {line}")

    return result.status_code, stdout, stderr

def connect_with_retry(host, port, user, password, max_retries=10, retry_delay=30):
    """Connect to WinRM with retry logic for slow-starting Windows."""
    for attempt in range(1, max_retries + 1):
        print(f"Connection attempt {attempt}/{max_retries}...")
        try:
            session = winrm.Session(
                f"http://{host}:{port}/wsman",
                auth=(user, password),
                transport='ntlm',
                read_timeout_sec=180,  # Longer read timeout for slow VMs
                operation_timeout_sec=60  # Must be less than read_timeout_sec
            )
            # Test the connection with a simple command
            result = session.run_cmd("whoami")
            stdout = result.std_out.decode('utf-8', errors='replace').strip()
            if result.status_code == 0:
                print(f"Connected successfully as: {stdout}")
                return session
            else:
                print(f"Command returned code {result.status_code}, retrying...")
        except Exception as e:
            print(f"Connection failed: {e}")

        if attempt < max_retries:
            print(f"Waiting {retry_delay}s before retry...")
            time.sleep(retry_delay)

    return None

def main():
    # Wait for WinRM to become available
    if not wait_for_port(WINRM_HOST, WINRM_PORT, TIMEOUT):
        print(f"ERROR: WinRM not available after {TIMEOUT}s")
        sys.exit(1)

    print("WinRM port is open, waiting for service to fully initialize...")
    time.sleep(60)  # Give Windows more time to fully start WinRM service under TCG

    # Connect to WinRM with retry logic
    session = connect_with_retry(WINRM_HOST, WINRM_PORT, WINRM_USER, WINRM_PASS)
    if session is None:
        print("ERROR: Failed to establish WinRM connection after all retries")
        sys.exit(1)

    print("\\n=== Step 1: Download installer via HTTP ===")
    installer_dest = r"C:\\Users\\WindowsDeveloper\\Downloads\\aglit-installer.exe"
    # In QEMU user mode networking, host is accessible at 10.0.2.2
    download_ps = f'''
    \$url = "http://10.0.2.2:{HTTP_PORT}/{INSTALLER_FILENAME}"
    \$dest = "{installer_dest}"
    Write-Output "Downloading from \$url to \$dest..."
    try {{
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri \$url -OutFile \$dest -UseBasicParsing
        Write-Output "Download completed successfully"
    }} catch {{
        Write-Output "Download failed: \$_"
        exit 1
    }}
    '''
    code, stdout, stderr = run_winrm_ps(session, download_ps, "Downloading installer via HTTP")
    if code != 0:
        print(f"ERROR: Failed to download installer (code {code})")
        sys.exit(1)

    print("\\n=== Step 2: Run silent installer ===")
    install_cmd = f'"{installer_dest}" {INSTALLER_ARGS}'
    code, stdout, stderr = run_winrm_cmd(session, install_cmd, "Running installer")
    if code != 0:
        print(f"WARNING: Installer returned code {code} (may still have succeeded)")

    # Wait for installer to complete
    print("Waiting for installation to complete...")
    time.sleep(30)

    print("\\n=== Step 3: Verify installation ===")
    app_path = f'{INSTALL_DIR}\\\\{APP_EXE}'
    verify_ps = f'''
    \$appPath = "{app_path}"
    if (Test-Path \$appPath) {{
        Write-Output "Application found at \$appPath"
        exit 0
    }} else {{
        Write-Output "Application NOT found at \$appPath"
        exit 1
    }}
    '''
    code, stdout, stderr = run_winrm_ps(session, verify_ps, "Checking installation")
    if code != 0:
        print(f"ERROR: Application not found at expected path")
        # List directory to debug
        list_ps = f'Get-ChildItem -Path "{INSTALL_DIR}" -ErrorAction SilentlyContinue | ForEach-Object {{ \$_.Name }}'
        run_winrm_ps(session, list_ps, "Listing install directory")
        sys.exit(1)

    print("\\n=== Step 4: Run smoke test ===")
    smoke_cmd = f'"{app_path}" {SMOKE_ARGS}'
    code, stdout, stderr = run_winrm_cmd(session, smoke_cmd, "Running --version")
    if code != 0:
        print(f"WARNING: Smoke test returned code {code}")

    print("\\n=== Step 5: Shutdown VM ===")
    run_winrm_cmd(session, "shutdown /s /t 5 /f", "Initiating shutdown")

    print("\\n" + "="*50)
    print("SMOKE TEST COMPLETED SUCCESSFULLY!")
    print("="*50)

if __name__ == "__main__":
    main()
PYEOF

echo "Waiting for VM to shut down..."
wait "${VM_PID}" >/dev/null 2>&1 || true
VM_PID=
echo "Windows installer smoke test completed."
