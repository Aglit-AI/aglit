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
                                  With --full-app-bundle: complete native win-unpacked directory
                                  Default: release/win-unpacked/resources
  --full-app-bundle              Install a complete native win-unpacked directory, including executable/DLLs
  --shared-installer-sha256 <hash> Pin the reviewed shared release archive in the native receipt
  --full-app-source-commit <sha>   Verify that shared artifact's frozen source revision
  --allow-unsigned-windows        Retain an explicitly authorized unsigned shared release policy
  --host-staging-path <path>      Host-local staging path on the Windows host
                                  Default: C:\Users\<host-user>\app.asar.new
  --allow-disruptive-cutover      Permit the brief guest app stop needed to switch validated
                                  resources; preserve Chrome and shared tunnel processes
  --help                          Show this help

Environment:
  AGLIT_MANAGED_WINDOWS_PASSWORD  Optional Windows host SSH password for ssh/scp
  AGLIT_MANAGED_WINDOWS_ALLOW_DISRUPTIVE_CUTOVER=1
                                  Permit the legacy Windows app/tunnel restart path
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/public-api/src/worker/managed-device-registry.json"
REMOTE_INSTALL_SCRIPT="$ROOT_DIR/scripts/deploy/install-managed-windows-app.ps1"
REMOTE_HOST_RUNTIME_INSTALL_SCRIPT="$ROOT_DIR/scripts/deploy/install-managed-windows-host-runtime.ps1"
REMOTE_HOST_READINESS_SCRIPT="$ROOT_DIR/scripts/deploy/managed-windows-host-readiness.cjs"
REMOTE_HOST_RUNNER_SCRIPT="$ROOT_DIR/scripts/deploy/run-managed-windows-install-host.ps1"
REMOTE_HOST_SSH_SCRIPT="$ROOT_DIR/scripts/deploy/ensure-managed-windows-host-ssh.ps1"
HOST_ID=""
TARGET_DEVICE_ID=""
SOURCE_APP="$ROOT_DIR/release/win-unpacked/resources"
CHROME_EXTENSION_SOURCE="$ROOT_DIR/packages/chrome-extension"
REPAIR_PACKAGE_ARCHIVE=""
HOST_STAGING_PATH="${AGLIT_MANAGED_WINDOWS_HOST_STAGING_PATH:-}"
HOST_CHROME_EXTENSION_PATH=""
HOST_REPAIR_PACKAGE_PATH=""
HOST_INSTALL_SCRIPT_PATH=""
HOST_RUNNER_SCRIPT_PATH=""
GUEST_USER="${AGLIT_MANAGED_WINDOWS_GUEST_USER:-aglit}"
GUEST_PASSWORD="${AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-}"
UNPACKED_RUNTIME_ONLY=0
FULL_APP_BUNDLE=0
SHARED_INSTALLER_SHA256=""
SHARED_INSTALLER_ARCHIVE=""
FULL_APP_SOURCE_COMMIT=""
ALLOW_UNSIGNED_WINDOWS=0
FULL_APP_RECEIPT_SHA256=""
INSTALL_TIMEOUT_SECONDS="${AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS:-5400}"
GUEST_HEALTH_WAIT_SECONDS="${AGLIT_MANAGED_WINDOWS_GUEST_HEALTH_WAIT_SECONDS:-180}"
POLL_INTERVAL_SECONDS="${AGLIT_MANAGED_WINDOWS_INSTALL_POLL_SECONDS:-2}"
SSH_RETRY_COUNT="${AGLIT_MANAGED_WINDOWS_SSH_RETRY_COUNT:-5}"
SSH_RETRY_DELAY_SECONDS="${AGLIT_MANAGED_WINDOWS_SSH_RETRY_DELAY_SECONDS:-2}"
SKIP_ARTIFACT_UPLOAD="${AGLIT_MANAGED_WINDOWS_SKIP_ARTIFACT_UPLOAD:-0}"
ALLOW_DISRUPTIVE_CUTOVER="${AGLIT_MANAGED_WINDOWS_ALLOW_DISRUPTIVE_CUTOVER:-0}"
RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
SSH_CONTROL_PATH="/tmp/aglit-iris-${RUN_ID}.sock"
DEPLOY_STARTED_AT="$(date +%s)"

now_epoch() {
  date +%s
}

log_timing() {
  local name="$1"
  local started_at="$2"
  local ended_at
  ended_at="$(now_epoch)"
  echo "[windows-deploy timing] name=${name} elapsedSeconds=$((ended_at - started_at)) totalSeconds=$((ended_at - DEPLOY_STARTED_AT))"
}

run_timed() {
  local name="$1"
  shift
  local started_at
  started_at="$(now_epoch)"
  "$@"
  log_timing "$name" "$started_at"
}

if ! [[ "$INSTALL_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]]; then
  echo 'AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS must be an integer.' >&2
  exit 1
fi
if ! [[ "$GUEST_HEALTH_WAIT_SECONDS" =~ ^[0-9]+$ ]] || (( GUEST_HEALTH_WAIT_SECONDS < 5 || GUEST_HEALTH_WAIT_SECONDS > 900 )); then
  echo 'AGLIT_MANAGED_WINDOWS_GUEST_HEALTH_WAIT_SECONDS must be between 5 and 900.' >&2
  exit 1
fi
GUEST_INSTALL_BUDGET_SECONDS=$((45 + 2 * GUEST_HEALTH_WAIT_SECONDS + 1200))
if (( GUEST_INSTALL_BUDGET_SECONDS < 3600 )); then
  GUEST_INSTALL_BUDGET_SECONDS=3600
fi
MINIMUM_INSTALL_TIMEOUT_SECONDS=$((900 + GUEST_INSTALL_BUDGET_SECONDS + 300))
if (( INSTALL_TIMEOUT_SECONDS < MINIMUM_INSTALL_TIMEOUT_SECONDS )); then
  echo "AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS must be at least $MINIMUM_INSTALL_TIMEOUT_SECONDS to cover preparation, both readiness windows, and rollback." >&2
  exit 1
fi
if ! [[ "$POLL_INTERVAL_SECONDS" =~ ^[0-9]+$ ]] || (( POLL_INTERVAL_SECONDS < 1 )); then
  POLL_INTERVAL_SECONDS=2
fi
if [[ "$ALLOW_DISRUPTIVE_CUTOVER" != "1" ]]; then
  ALLOW_DISRUPTIVE_CUTOVER=0
fi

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

scp_remote_to_windows_path() {
  local remote_path="$1"
  if [[ "$remote_path" =~ ^/([A-Za-z]):/(.*)$ ]]; then
    local drive="${BASH_REMATCH[1]}"
    local rest="${BASH_REMATCH[2]}"
    printf '%s:\\%s' "$drive" "${rest//\//\\}"
    return 0
  fi
  printf '%s' "${remote_path//\//\\}"
}

stream_upload_file_over_ssh() {
  local local_path="$1"
  local remote_spec="$2"
  if [[ ! -f "$local_path" || "$remote_spec" != *:* ]]; then
    return 1
  fi

  local remote_path="${remote_spec#*:}"
  local windows_path
  windows_path="$(scp_remote_to_windows_path "$remote_path")"

  cat "$local_path" | run_with_retries "${SSH_CMD[@]}" \
    "powershell -NoProfile -Command \"\$target = $(powershell_single_quote "$windows_path"); \$dir = [System.IO.Path]::GetDirectoryName(\$target); if (-not [string]::IsNullOrWhiteSpace(\$dir) -and -not (Test-Path -LiteralPath \$dir)) { New-Item -ItemType Directory -Path \$dir -Force | Out-Null }; \$out = [System.IO.File]::Open(\$target, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None); try { \$stdin = [Console]::OpenStandardInput(); \$buffer = New-Object byte[] 65536; while ((\$read = \$stdin.Read(\$buffer, 0, \$buffer.Length)) -gt 0) { \$out.Write(\$buffer, 0, \$read) } } finally { \$out.Dispose() }\""
}

run_scp() {
  if run_with_retries "${SCP_CMD[@]}" "$@"; then
    return 0
  fi

  if [[ $# -eq 2 && "$1" != "-r" && -f "$1" ]]; then
    echo "scp failed; retrying upload via SSH byte stream..." >&2
    stream_upload_file_over_ssh "$1" "$2"
    return $?
  fi

  return 1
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

capture_guest_remote_user_access_status() {
  local vm_name="$1"
  local guest_user="$2"
  local guest_password="$3"
  local vm_q guest_user_q guest_password_q
  vm_q="$(powershell_single_quote "$vm_name")"
  guest_user_q="$(powershell_single_quote "$guest_user")"
  guest_password_q="((Get-Content -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Raw | ConvertFrom-Json).guestPassword)"
  capture_ssh "powershell -NoProfile -Command \"\$ProgressPreference = 'SilentlyContinue'; \$pw = ConvertTo-SecureString $guest_password_q -AsPlainText -Force; \$cred = [pscredential]::new($guest_user_q, \$pw); Invoke-Command -VMName $vm_q -Credential \$cred -ScriptBlock { \$ProgressPreference = 'SilentlyContinue'; \$listener = Get-NetTCPConnection -LocalPort 49118 -State Listen -ErrorAction Stop | Select-Object -First 1; \$runtimeProcess = Get-CimInstance Win32_Process | Where-Object { \$_.ProcessId -eq \$listener.OwningProcess } | Select-Object -First 1; \$runtimeOwner = Invoke-CimMethod -InputObject \$runtimeProcess -MethodName GetOwnerSid; \$runtimeProfile = Get-CimInstance Win32_UserProfile | Where-Object { \$_.SID -eq \$runtimeOwner.Sid } | Select-Object -First 1; if (-not \$runtimeProfile.LocalPath) { throw 'SDK listener owner profile unavailable' }; \$sdkConfig = Get-Content -LiteralPath (Join-Path \$runtimeProfile.LocalPath 'AppData\\Roaming\\Aglit AI\\ipc\\sdk-ipc.json') -Raw | ConvertFrom-Json; (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -Headers @{'x-aglit-sdk-authorization'=[string]\$sdkConfig.token} -TimeoutSec 10).Content }\""
}

capture_guest_cloudflared_process_count() {
  local vm_name="$1"
  local guest_user="$2"
  local guest_password="$3"
  local vm_q guest_user_q guest_password_q
  vm_q="$(powershell_single_quote "$vm_name")"
  guest_user_q="$(powershell_single_quote "$guest_user")"
  guest_password_q="((Get-Content -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Raw | ConvertFrom-Json).guestPassword)"
  capture_ssh "powershell -NoProfile -Command \"\$pw = ConvertTo-SecureString $guest_password_q -AsPlainText -Force; \$cred = [pscredential]::new($guest_user_q, \$pw); Invoke-Command -VMName $vm_q -Credential \$cred -ScriptBlock { @((Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue)).Count }\"" | tr -d '\r\n[:space:]'
}

sync_managed_guest_time() {
  local vm_name="$1"
  local guest_user="$2"
  local guest_password="$3"
  local vm_q guest_user_q guest_password_q host_utc_q
  vm_q="$(powershell_single_quote "$vm_name")"
  guest_user_q="$(powershell_single_quote "$guest_user")"
  guest_password_q="((Get-Content -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Raw | ConvertFrom-Json).guestPassword)"
  host_utc_q="$(powershell_single_quote "$(date -u '+%Y-%m-%dT%H:%M:%SZ')")"
  capture_ssh "powershell -NoProfile -Command \"\$ProgressPreference = 'SilentlyContinue'; \$pw = ConvertTo-SecureString $guest_password_q -AsPlainText -Force; \$cred = [pscredential]::new($guest_user_q, \$pw); Invoke-Command -VMName $vm_q -Credential \$cred -ArgumentList $host_utc_q -ScriptBlock { param(\$HostUtc); try { Set-Service -Name W32Time -StartupType Automatic -ErrorAction SilentlyContinue; Start-Service -Name W32Time -ErrorAction SilentlyContinue; w32tm /resync /force | Out-Null } catch {}; try { \$hostTime = [DateTime]::Parse(\$HostUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal); Set-Date -Date \$hostTime.ToLocalTime() | Out-Null } catch {} }\"" >/dev/null 2>&1 || true
}

disable_physical_host_runtime() {
  local host_user="$1"
  local runtime_root="C:\\Users\\${host_user}\\Apps\\Aglit AI Prod"
  local runtime_root_q
  runtime_root_q="$(powershell_single_quote "$runtime_root")"
  capture_ssh "powershell -NoProfile -Command \"\$root = $runtime_root_q; \$taskNames = @('Aglit AI Eglit Node Runtime','Aglit AI Eglit Startup','Aglit AI Prod Startup'); foreach (\$taskName in \$taskNames) { \$task = Get-ScheduledTask -TaskName \$taskName -ErrorAction SilentlyContinue; if (\$task) { Disable-ScheduledTask -InputObject \$task | Out-Null } }; \$stopped = @(); Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { \$_.ExecutablePath -and \$_.ExecutablePath.StartsWith(\$root, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { \$stopped += \$_.ProcessId; Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }; [ordered]@{ disabledTasks = @(\$taskNames | Where-Object { (Get-ScheduledTask -TaskName \$_ -ErrorAction SilentlyContinue).State -eq 'Disabled' }); stoppedProcessIds = \$stopped; runtimeRoot = \$root } | ConvertTo-Json -Compress\""
}

public_remote_access_health_ready() {
  local device_id="$1"
  local expected_runtime_user="${2:-}"
  local health_url="https://$device_id-api.aglit.ai/remote-access/api/health"
  local health_raw
  health_raw="$(curl -fsS --max-time 12 "$health_url" 2>/dev/null || true)"
  printf '%s' "$health_raw" | EXPECTED_DEVICE_ID="$device_id" EXPECTED_RUNTIME_USER="$expected_runtime_user" node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(1);
try {
  const parsed = JSON.parse(raw);
  const upstream = parsed && typeof parsed.upstreamHealth === "object" && parsed.upstreamHealth
    ? parsed.upstreamHealth
    : parsed;
  const runtime = upstream && typeof upstream.runtime === "object"
    ? upstream.runtime
    : parsed && typeof parsed.runtime === "object"
      ? parsed.runtime
      : null;
  const generationHealth = parsed && typeof parsed.generationHealth === "object"
    ? parsed.generationHealth
    : null;
  const supervisorHealth =
    parsed?.status === "ok" &&
    parsed?.server === "deploy-supervisor" &&
    generationHealth?.mainOk === true &&
    generationHealth?.remoteOk === true;
  const directHealth =
    parsed?.server !== "deploy-supervisor" &&
    parsed?.status === "ok" &&
    (upstream?.status === undefined || upstream.status === "ok");
  const expectedDeviceId = process.env.EXPECTED_DEVICE_ID || "";
  const expectedRuntimeUser = (process.env.EXPECTED_RUNTIME_USER || "").trim().toLowerCase();
  const reportedDeviceId = typeof runtime?.deviceId === "string" ? runtime.deviceId : "";
  const deviceOk = !reportedDeviceId || !expectedDeviceId || reportedDeviceId === expectedDeviceId;
  const runtimeHome = typeof runtime?.home === "string" ? runtime.home.replace(/\\/g, "/") : "";
  const reportedRuntimeUser = runtimeHome.split("/").filter(Boolean).pop()?.toLowerCase() || "";
  const runtimeUserOk = !expectedRuntimeUser || reportedRuntimeUser === expectedRuntimeUser;
  if (deviceOk && runtimeUserOk && (supervisorHealth || directHealth)) process.exit(0);
} catch {}
process.exit(1);
' >/dev/null 2>&1
}

wait_for_public_remote_access_health() {
  local device_id="$1"
  local expected_runtime_user="${2:-}"
  local attempt=1
  local max_attempts="${AGLIT_MANAGED_WINDOWS_PUBLIC_HEALTH_ATTEMPTS:-90}"
  local delay_seconds="${AGLIT_MANAGED_WINDOWS_PUBLIC_HEALTH_DELAY_SECONDS:-3}"

  if ! [[ "$max_attempts" =~ ^[0-9]+$ ]] || (( max_attempts < 1 )); then
    max_attempts=90
  fi
  if ! [[ "$delay_seconds" =~ ^[0-9]+$ ]] || (( delay_seconds < 1 )); then
    delay_seconds=3
  fi

  while (( attempt <= max_attempts )); do
    if public_remote_access_health_ready "$device_id" "$expected_runtime_user"; then
      return 0
    fi
    if (( attempt < max_attempts )); then
      sleep "$delay_seconds"
    fi
    attempt=$((attempt + 1))
  done
  return 1
}

verify_managed_guest_anywhere_access() {
  local device_id="$1"
  local device_name="$2"
  local vm_name="$3"
  local guest_user="$4"
  local guest_password="$5"
  local attempt=1
  local max_attempts="${AGLIT_MANAGED_WINDOWS_ACCESS_READY_ATTEMPTS:-60}"
  local status_raw=""
  local is_ready=""
  local cloudflared_count="0"

  # The installer can select a valid fallback account. Authenticate the same
  # bounded candidate list once rather than retrying the rejected preferred login.
  local probe_q vm_q guest_user_q guest_password_q resolved_user
  probe_q="$(powershell_single_quote "${HOST_INSTALL_SCRIPT_PATH/install-managed-windows-app.ps1/probe-managed-windows-guest.ps1}")"
  vm_q="$(powershell_single_quote "$vm_name")"
  guest_user_q="$(powershell_single_quote "$guest_user")"
  guest_password_q="((Get-Content -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Raw | ConvertFrom-Json).guestPassword)"
  resolved_user="$(capture_ssh "powershell -NoProfile -Command \"& $probe_q -ResolveCredentialOnly -VmName $vm_q -GuestUser $guest_user_q -GuestPassword $guest_password_q\"")" || return 1
  resolved_user="$(printf '%s' "$resolved_user" | tr -d '\r\n')"
  if ! [[ "$resolved_user" =~ ^[A-Za-z0-9_.-]+$ ]]; then
    echo 'Managed Windows guest credential resolution returned no verified account.' >&2
    return 1
  fi
  guest_user="$resolved_user"

  sync_managed_guest_time "$vm_name" "$guest_user" "$guest_password"

  if ! [[ "$max_attempts" =~ ^[0-9]+$ ]] || (( max_attempts < 1 )); then
    max_attempts=12
  fi

  while (( attempt <= max_attempts )); do
    status_raw="$(capture_guest_remote_user_access_status "$vm_name" "$guest_user" "$guest_password" 2>/dev/null || true)"
    is_ready="$(printf '%s' "$status_raw" | extract_remote_access_ready)"
    cloudflared_count="$(capture_guest_cloudflared_process_count "$vm_name" "$guest_user" "$guest_password" 2>/dev/null || true)"
    if [[ "$is_ready" == "1" && "$cloudflared_count" =~ ^[1-9][0-9]*$ ]]; then
      break
    fi
    sleep 3
    attempt=$((attempt + 1))
  done

  if [[ "$is_ready" != "1" || ! "$cloudflared_count" =~ ^[1-9][0-9]*$ ]]; then
    echo "Managed Windows guest did not report ready Anywhere Access with its own cloudflared process for ${device_id}" >&2
    return 1
  fi

  echo "Managed Windows guest reports ready Anywhere Access with its own cloudflared process for ${device_id}."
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
    --repair-package-archive)
      REPAIR_PACKAGE_ARCHIVE="${2:-}"
      shift 2
      ;;
    --host-staging-path)
      HOST_STAGING_PATH="${2:-}"
      shift 2
      ;;
    --allow-disruptive-cutover)
      ALLOW_DISRUPTIVE_CUTOVER=1
      shift
      ;;
    --full-app-bundle)
      FULL_APP_BUNDLE=1
      shift
      ;;
    --shared-installer-archive)
      [[ -z "$SHARED_INSTALLER_ARCHIVE" && "${2:-}" == /* && "${2:-}" == *.zip && -f "${2:-}" && ! -L "${2:-}" ]] || { echo 'Invalid or duplicate shared installer archive' >&2; exit 1; }
      SHARED_INSTALLER_ARCHIVE="$2"
      shift 2
      ;;
    --shared-installer-sha256)
      [[ -z "$SHARED_INSTALLER_SHA256" && "${2:-}" =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid or duplicate shared installer hash' >&2; exit 1; }
      SHARED_INSTALLER_SHA256="$2"
      shift 2
      ;;
    --full-app-source-commit)
      [[ -z "$FULL_APP_SOURCE_COMMIT" && "${2:-}" =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid or duplicate full-app source commit' >&2; exit 1; }
      FULL_APP_SOURCE_COMMIT="$2"
      shift 2
      ;;
    --allow-unsigned-windows)
      [[ "$ALLOW_UNSIGNED_WINDOWS" == "0" ]] || { echo 'Duplicate unsigned policy option' >&2; exit 1; }
      ALLOW_UNSIGNED_WINDOWS=1
      shift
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
if [[ -n "$SHARED_INSTALLER_ARCHIVE" || -n "$SHARED_INSTALLER_SHA256" || -n "$FULL_APP_SOURCE_COMMIT" || "$ALLOW_UNSIGNED_WINDOWS" == "1" ]]; then
  if [[ "$FULL_APP_BUNDLE" != "1" || -z "$SHARED_INSTALLER_SHA256" || -z "$FULL_APP_SOURCE_COMMIT" ]]; then
    echo 'Shared installer policy requires full-app mode, an archive hash and its source commit.' >&2
    exit 1
  fi
fi
if [[ -n "$SHARED_INSTALLER_ARCHIVE" ]]; then
  observed_archive_sha="$(node -e 'const fs=require("fs"),crypto=require("crypto");const h=crypto.createHash("sha256");fs.createReadStream(process.argv[1]).on("data",d=>h.update(d)).on("error",()=>process.exit(1)).on("end",()=>process.stdout.write(h.digest("hex")));' "$SHARED_INSTALLER_ARCHIVE")"
  [[ "$observed_archive_sha" == "$SHARED_INSTALLER_SHA256" ]] || { echo 'Shared installer archive changed before transfer' >&2; exit 1; }
fi
if [[ "$FULL_APP_BUNDLE" == "1" ]]; then
  if [[ "$UNPACKED_RUNTIME_ONLY" == "1" || ! -d "$SOURCE_APP" ]]; then
    echo 'Full-app mode requires a complete directory and cannot use runtime-only mode.' >&2
    exit 1
  fi
  full_bundle_args=("$SOURCE_APP" "${FULL_APP_SOURCE_COMMIT:-${AGLIT_DEPLOY_SOURCE_REVISION:-$(git -C "$ROOT_DIR" rev-parse HEAD)}}")
  if [[ -n "$SHARED_INSTALLER_SHA256" ]]; then
    full_bundle_args+=(--shared-installer-sha256 "$SHARED_INSTALLER_SHA256")
  fi
  if [[ "$ALLOW_UNSIGNED_WINDOWS" == "1" ]]; then
    full_bundle_args+=(--allow-unsigned-windows)
  fi
  node "$ROOT_DIR/scripts/deploy/managed-windows-full-bundle.cjs" "${full_bundle_args[@]}"
  FULL_APP_RECEIPT_SHA256="$(node -e 'const fs=require("node:fs"),crypto=require("node:crypto");process.stdout.write(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$SOURCE_APP/managed-full-windows-app.json")"
fi
if [[ -n "$REPAIR_PACKAGE_ARCHIVE" && ! -f "$REPAIR_PACKAGE_ARCHIVE" ]]; then
  echo "Repair package archive not found: $REPAIR_PACKAGE_ARCHIVE" >&2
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
if [[ ! -f "$REMOTE_HOST_RUNTIME_INSTALL_SCRIPT" ]]; then
  echo "Managed Windows host-runtime install helper not found: $REMOTE_HOST_RUNTIME_INSTALL_SCRIPT" >&2
  exit 1
fi
if [[ ! -f "$REMOTE_HOST_RUNNER_SCRIPT" ]]; then
  echo "Managed Windows host runner not found: $REMOTE_HOST_RUNNER_SCRIPT" >&2
  exit 1
fi
if [[ ! -f "$REMOTE_HOST_SSH_SCRIPT" ]]; then
  echo "Managed Windows host SSH hardening helper not found: $REMOTE_HOST_SSH_SCRIPT" >&2
  exit 1
fi

resolve_args=(resolve-windows --registry "$MANAGED_DEVICE_REGISTRY_PATH")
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
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.sshHost);'
)"
HOST_USER="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.hostUser);'
)"
VM_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.vmName || "");'
)"
RUNTIME_TARGET="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.runtimeTarget || "vm");'
)"
MANAGED_DEVICE_ID="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDeviceId || "");'
)"
MANAGED_DEVICE_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDeviceName || "");'
)"
MANAGED_RUNTIME_CONFIGURATION_BASE64=""
if [[ "$RUNTIME_TARGET" == "host" ]]; then
  # A missing/ambiguous team or stale signing-key roster blocks before uploads,
  # identity writes, or stopping the existing runtime. This never publishes a gateway.
  MANAGED_RUNTIME_CONFIGURATION_BASE64="$(node "$REMOTE_HOST_READINESS_SCRIPT" configuration \
    "$MANAGED_DEVICE_REGISTRY_PATH" "$ROOT_DIR/packages/public-api/src/worker/generated-enterprise-workspaces.json" "$MANAGED_DEVICE_ID")"
fi
MANAGED_WORKSPACE_IDS="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(Array.isArray(data.managedWorkspaceIds) ? data.managedWorkspaceIds.filter(Boolean).join(",") : "");'
)"
MANAGED_EMAIL_TASK_TRIGGERS_ENABLED="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.emailTaskTriggersEnabled === true ? "1" : "0");'
)"
MANAGED_DEVICE_PRIVATE_KEY_BASE64="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDevicePrivateKeyBase64 || "");'
)"
MANAGED_DEVICE_ACCOUNTS_BASE64=""
managed_account_json="$(node --input-type=module - "$ROOT_DIR" "$MANAGED_DEVICE_ID" <<'NODE'
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const [root, deviceId] = process.argv.slice(2);
const { resolveAccountsPath } = await import(pathToFileURL(`${root}/scripts/deploy/managed-device-identity-secrets.mjs`));
const accountPath = resolveAccountsPath(deviceId);
let guest = null;
if (fs.existsSync(accountPath)) {
  let payload;
  try { payload = JSON.parse(fs.readFileSync(accountPath, 'utf8')); }
  catch { throw new Error('Managed Windows account envelope is invalid'); }
  if (payload.deviceId !== deviceId) throw new Error('Managed Windows account device identity mismatch');
  const system = payload.accounts?._localSystem?.providers?.system;
  if (system !== undefined) {
    if (typeof system.username !== 'string' || !system.username.trim() ||
        typeof system.password !== 'string' || !system.password) {
      throw new Error('Managed Windows assigned system credential is incomplete');
    }
    guest = { username: system.username.trim(), password: system.password };
  }
}
// Captured by the deploy shell only; never log this credential envelope.
process.stdout.write(JSON.stringify({ accountPath, guest }));
NODE
)"
MANAGED_ACCOUNT_PATH="$(printf '%s' "$managed_account_json" | node -e 'const fs=require("fs"); process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8")).accountPath)')"
if [[ "$RUNTIME_TARGET" == "vm" && -z "${AGLIT_MANAGED_WINDOWS_GUEST_USER:-}" && -z "${AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-}" ]]; then
  assigned_guest_user="$(printf '%s' "$managed_account_json" | node -e 'const fs=require("fs"); process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8")).guest?.username || "")')"
  if [[ -n "$assigned_guest_user" ]]; then
    GUEST_USER="$assigned_guest_user"
    GUEST_PASSWORD="$(printf '%s' "$managed_account_json" | node -e 'const fs=require("fs"); process.stdout.write(JSON.parse(fs.readFileSync(0,"utf8")).guest.password)')"
  fi
fi
unset managed_account_json assigned_guest_user
if [[ "$RUNTIME_TARGET" == "vm" && -z "$GUEST_PASSWORD" ]]; then
  echo 'VM installation requires a protected assigned guest credential or AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD.' >&2
  exit 1
fi
if [[ -f "$MANAGED_ACCOUNT_PATH" ]]; then
  MANAGED_DEVICE_ACCOUNTS_BASE64="$(base64 < "$MANAGED_ACCOUNT_PATH" | tr -d '\n')"
fi

CODEX_PROXY_WRAPPER_PS1_BASE64="$(base64 < "$ROOT_DIR/scripts/tools/codex-proxy-wrapper.ps1" | tr -d '\n')"
CODEX_SIGNED_PROXY_JS_BASE64="$(base64 < "$ROOT_DIR/scripts/tools/aglit-codex-signed-proxy.js" | tr -d '\n')"

CHROME_EXTENSION_STAGE="$(mktemp -d)"
trap 'rm -rf "$CHROME_EXTENSION_STAGE"' EXIT
if [[ -n "$SHARED_INSTALLER_SHA256" ]]; then
  # Preserve the released bytes/version; the checkout may be newer than the app.
  CHROME_EXTENSION_SOURCE="$SOURCE_APP/resources/chrome-extension"
else
  node "$ROOT_DIR/scripts/deploy/managed-chrome-extension-version.cjs" "$ROOT_DIR" "$CHROME_EXTENSION_STAGE/chrome-extension"
  CHROME_EXTENSION_SOURCE="$CHROME_EXTENSION_STAGE/chrome-extension"
fi
CHROME_EXTENSION_MANIFEST="$CHROME_EXTENSION_SOURCE/manifest.json"
if [[ ! -f "$CHROME_EXTENSION_MANIFEST" ]]; then
  echo "Canonical Chrome extension manifest is missing: $CHROME_EXTENSION_MANIFEST" >&2
  exit 1
fi
EXPECTED_CHROME_EXTENSION_VERSION="$(node -e 'const manifest=require(process.argv[1]); if (!manifest.version) process.exit(1); process.stdout.write(manifest.version)' "$CHROME_EXTENSION_MANIFEST")"

if [[ -z "$HOST_STAGING_PATH" ]]; then
  source_app_leaf="$(basename "$SOURCE_APP")"
  if [[ "$UNPACKED_RUNTIME_ONLY" -eq 1 && -f "$SOURCE_APP" ]]; then
    HOST_STAGING_PATH="__REMOTE_HOME__\\managed-fast-runtime-${RUN_ID}.tar"
  elif [[ -f "$SOURCE_APP" && "$source_app_leaf" == *.tar* ]]; then
    HOST_STAGING_PATH="__REMOTE_HOME__\\managed-fast-resources-${RUN_ID}.tar.gz"
  elif [[ -d "$SOURCE_APP" ]]; then
    HOST_STAGING_PATH="__REMOTE_HOME__\\managed-fast-resources-${RUN_ID}"
  else
    HOST_STAGING_PATH="__REMOTE_HOME__\\app-${RUN_ID}.asar.new"
  fi
fi
if [[ -n "$REPAIR_PACKAGE_ARCHIVE" && -z "$HOST_REPAIR_PACKAGE_PATH" ]]; then
  HOST_REPAIR_PACKAGE_PATH="__REMOTE_HOME__\\managed-fast-repair-${RUN_ID}.tar"
fi

if [[ -z "$HOST_INSTALL_SCRIPT_PATH" ]]; then
  HOST_INSTALL_SCRIPT_PATH="__REMOTE_HOME__\\install-managed-windows-app.ps1"
fi
HOST_CHROME_EXTENSION_PATH="__REMOTE_HOME__\\managed-chrome-extension-${RUN_ID}"
if [[ -z "$HOST_RUNNER_SCRIPT_PATH" ]]; then
  HOST_RUNNER_SCRIPT_PATH="__REMOTE_HOME__\\run-managed-windows-install-host.ps1"
fi
HOST_RUNTIME_INSTALL_SCRIPT_PATH="__REMOTE_HOME__\\install-managed-windows-host-runtime.ps1"
HOST_SSH_SCRIPT_PATH="__REMOTE_HOME__\\ensure-managed-windows-host-ssh.ps1"

PASSWORD_SOURCE="none"
if [[ -n "${AGLIT_MANAGED_WINDOWS_PASSWORD:-}" ]]; then
  PASSWORD="${AGLIT_MANAGED_WINDOWS_PASSWORD}"
  PASSWORD_SOURCE="AGLIT_MANAGED_WINDOWS_PASSWORD"
elif [[ -n "${AGLIT_MANAGED_WINDOWS_HOST_PASSWORD:-}" ]]; then
  PASSWORD="${AGLIT_MANAGED_WINDOWS_HOST_PASSWORD}"
  PASSWORD_SOURCE="AGLIT_MANAGED_WINDOWS_HOST_PASSWORD"
elif [[ -n "${IRIS_PASSWORD:-}" ]]; then
  PASSWORD="${IRIS_PASSWORD}"
  PASSWORD_SOURCE="IRIS_PASSWORD"
elif [[ "$RUNTIME_TARGET" == "host" ]]; then
  PASSWORD=""
  PASSWORD_SOURCE="publickey-host-runtime"
else
  PASSWORD="$GUEST_PASSWORD"
  PASSWORD_SOURCE="guest-password-fallback"
fi
# Runtime archives contain compressible JavaScript; reduce relay traffic without changing bytes.
SSH_BASE_ARGS=(
  -o Compression=yes
  -o StrictHostKeyChecking=no
  -o ConnectTimeout=8
  -o NumberOfPasswordPrompts=1
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=6
)
SSH_ARGS=(
  "${SSH_BASE_ARGS[@]}"
  -o ControlMaster=auto
  -o ControlPersist=600
  -o "ControlPath=${SSH_CONTROL_PATH}"
)
SCP_ARGS=("${SSH_BASE_ARGS[@]}" -o ControlMaster=no -o ControlPath=none)
SSH_HOSTNAME="${SSH_HOST#*@}"
if ssh -G "$SSH_HOSTNAME" 2>/dev/null | grep -qi '^warnweakcrypto '; then
  SSH_ARGS+=(-o WarnWeakCrypto=no)
  SCP_ARGS+=(-o WarnWeakCrypto=no)
fi
if [[ "$PASSWORD_SOURCE" == "guest-password-fallback" ]] &&
  ssh \
    -o BatchMode=yes \
    -o PreferredAuthentications=publickey \
    -o PasswordAuthentication=no \
    "${SSH_ARGS[@]}" \
    "$SSH_HOST" \
    "echo AGLIT_PUBLICKEY_READY" >/dev/null 2>&1; then
  PASSWORD=""
  PASSWORD_SOURCE="verified-publickey"
fi
if [[ -n "$PASSWORD" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required when AGLIT_MANAGED_WINDOWS_PASSWORD or IRIS_PASSWORD is set" >&2
    exit 1
  fi
  echo "Windows deploy SSH target: ${SSH_HOST} (vm=${VM_NAME}, device=${MANAGED_DEVICE_ID:-unknown})"
  echo "Windows deploy SSH auth: password via ${PASSWORD_SOURCE}"
  if [[ "$PASSWORD_SOURCE" == "guest-password-fallback" ]]; then
    echo "Windows deploy SSH note: using guest password fallback for host SSH; set AGLIT_MANAGED_WINDOWS_HOST_PASSWORD if the host password differs" >&2
  fi
  export SSHPASS="$PASSWORD"
  SSH_CMD=(sshpass -e ssh "${SSH_ARGS[@]}" "$SSH_HOST")
  SCP_CMD=(sshpass -e scp "${SCP_ARGS[@]}")
else
  echo "Windows deploy SSH target: ${SSH_HOST} (vm=${VM_NAME}, device=${MANAGED_DEVICE_ID:-unknown})"
  echo "Windows deploy SSH auth: publickey"
  SSH_CMD=(ssh "${SSH_ARGS[@]}" "$SSH_HOST")
  SCP_CMD=(scp "${SCP_ARGS[@]}")
fi

cleanup_ssh_control_socket() {
  rm -f "$SSH_CONTROL_PATH" 2>/dev/null || true
}
trap cleanup_ssh_control_socket EXIT

REMOTE_HOME_WINDOWS="C:\\Users\\${HOST_USER}"
REMOTE_HOME_WINDOWS="${REMOTE_HOME_WINDOWS//$'\r'/}"
REMOTE_HOME_WINDOWS="${REMOTE_HOME_WINDOWS//$'\n'/}"
remote_home_stderr="$(mktemp)"
remote_home_started_at="$(now_epoch)"
resolved_remote_home="$(
  run_ssh "powershell -NoProfile -Command \"[Console]::Out.Write(\$env:USERPROFILE)\"" 2>"$remote_home_stderr" || true
)"
log_timing "resolve-remote-home" "$remote_home_started_at"
resolved_remote_home="${resolved_remote_home//$'\r'/}"
resolved_remote_home="${resolved_remote_home//$'\n'/}"
if [[ -n "$resolved_remote_home" ]]; then
  REMOTE_HOME_WINDOWS="$resolved_remote_home"
else
  echo "Windows deploy SSH probe did not return USERPROFILE for ${SSH_HOST}" >&2
  if [[ -s "$remote_home_stderr" ]]; then
    sed 's/^/[ssh-probe] /' "$remote_home_stderr" >&2
  fi
fi
rm -f "$remote_home_stderr"
if [[ -z "$REMOTE_HOME_WINDOWS" ]]; then
  echo "Failed to resolve remote Windows home directory for ${SSH_HOST}" >&2
  exit 1
fi

HOST_STAGING_PATH="${HOST_STAGING_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_CHROME_EXTENSION_PATH="${HOST_CHROME_EXTENSION_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_REPAIR_PACKAGE_PATH="${HOST_REPAIR_PACKAGE_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_INSTALL_SCRIPT_PATH="${HOST_INSTALL_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_RUNNER_SCRIPT_PATH="${HOST_RUNNER_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_RUNTIME_INSTALL_SCRIPT_PATH="${HOST_RUNTIME_INSTALL_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"
HOST_SSH_SCRIPT_PATH="${HOST_SSH_SCRIPT_PATH/__REMOTE_HOME__/$REMOTE_HOME_WINDOWS}"

HOST_STAGING_BASENAME="$(windows_basename "$HOST_STAGING_PATH")"
HOST_INSTALL_SCRIPT_BASENAME="$(windows_basename "$HOST_INSTALL_SCRIPT_PATH")"
HOST_RUNNER_SCRIPT_BASENAME="$(windows_basename "$HOST_RUNNER_SCRIPT_PATH")"
HOST_RUNTIME_INSTALL_SCRIPT_BASENAME="$(windows_basename "$HOST_RUNTIME_INSTALL_SCRIPT_PATH")"
HOST_SSH_SCRIPT_BASENAME="$(windows_basename "$HOST_SSH_SCRIPT_PATH")"
HOST_STAGING_SCP_PATH="$(to_scp_remote_path "$HOST_STAGING_PATH")"
HOST_CHROME_EXTENSION_SCP_PATH="$(to_scp_remote_path "$HOST_CHROME_EXTENSION_PATH")"
HOST_REPAIR_PACKAGE_SCP_PATH="$(to_scp_remote_path "$HOST_REPAIR_PACKAGE_PATH")"
HOST_INSTALL_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_INSTALL_SCRIPT_PATH")"
HOST_RUNNER_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_RUNNER_SCRIPT_PATH")"
HOST_RUNTIME_INSTALL_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_RUNTIME_INSTALL_SCRIPT_PATH")"
HOST_SSH_SCRIPT_SCP_PATH="$(to_scp_remote_path "$HOST_SSH_SCRIPT_PATH")"
HOST_CONFIG_PATH="${REMOTE_HOME_WINDOWS}\\managed-install-config.json"
HOST_CONFIG_SCP_PATH="$(to_scp_remote_path "$HOST_CONFIG_PATH")"
HOST_INSTALL_STDOUT_PATH="${REMOTE_HOME_WINDOWS}\\managed-install-${RUN_ID}.stdout.log"
HOST_INSTALL_STDERR_PATH="${REMOTE_HOME_WINDOWS}\\managed-install-${RUN_ID}.stderr.log"
HOST_INSTALL_EXIT_PATH="${REMOTE_HOME_WINDOWS}\\managed-install-${RUN_ID}.exitcode"
LOCAL_CONFIG_PATH="$(mktemp)"
cleanup_install_config() {
  rm -f "$LOCAL_CONFIG_PATH"
  rm -rf "$CHROME_EXTENSION_STAGE"
  if [[ "${HOST_CONFIG_UPLOADED:-0}" == "1" ]]; then
    "${SSH_CMD[@]}" "powershell -NoProfile -Command \"Remove-Item -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Force -ErrorAction SilentlyContinue\"" >/dev/null 2>&1 || true
  fi
}
trap cleanup_install_config EXIT

if [[ "$RUNTIME_TARGET" == "host" ]]; then
  echo "Deploying managed Windows host runtime to ${SSH_HOST} (device=${MANAGED_DEVICE_ID:-unknown})"
  if [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
    echo "Skipping Windows managed artifact upload; reusing ${HOST_STAGING_PATH}"
    run_timed "verify-reused-artifact" run_ssh "powershell -NoProfile -Command \"if (-not (Test-Path -LiteralPath '${HOST_STAGING_PATH//\\/\\\\}')) { throw 'Missing reusable host artifact: ${HOST_STAGING_PATH//\\/\\\\}' }\""
  else
    run_timed "reset-host-runtime-staging-paths" run_ssh "powershell -NoProfile -Command \"\$paths = @('${HOST_STAGING_PATH//\\/\\\\}', '${HOST_RUNTIME_INSTALL_SCRIPT_PATH//\\/\\\\}'); foreach (\$path in \$paths) { if (-not [string]::IsNullOrWhiteSpace(\$path) -and (Test-Path -LiteralPath \$path)) { Remove-Item -LiteralPath \$path -Recurse -Force } }\""
    run_timed "ensure-host-runtime-staging-directories" run_ssh "powershell -NoProfile -Command \"\$dirs = @([System.IO.Path]::GetDirectoryName('${HOST_STAGING_PATH//\\/\\\\}'), [System.IO.Path]::GetDirectoryName('${HOST_RUNTIME_INSTALL_SCRIPT_PATH//\\/\\\\}')); foreach (\$dir in \$dirs | Select-Object -Unique) { if (-not [string]::IsNullOrWhiteSpace(\$dir) -and -not (Test-Path -LiteralPath \$dir)) { New-Item -ItemType Directory -Path \$dir -Force | Out-Null } }\""
    echo "Uploading Windows managed artifact to ${SSH_HOST}:${HOST_STAGING_PATH}"
    if [[ -d "$SOURCE_APP" ]]; then
      run_timed "upload-host-runtime-artifact-directory" run_scp -r "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
    else
      run_timed "upload-host-runtime-artifact-file" run_scp "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
    fi
  fi
  echo "Uploading managed Windows host-runtime installer to ${SSH_HOST}:${HOST_RUNTIME_INSTALL_SCRIPT_PATH}"
  run_timed "upload-host-runtime-installer" run_scp "$REMOTE_HOST_RUNTIME_INSTALL_SCRIPT" "${SSH_HOST}:${HOST_RUNTIME_INSTALL_SCRIPT_SCP_PATH}"
  HOST_RUNTIME_READINESS_SCRIPT_PATH="${REMOTE_HOME_WINDOWS}\\managed-windows-host-readiness.cjs"
  run_timed "upload-host-runtime-readiness" run_scp "$REMOTE_HOST_READINESS_SCRIPT" "${SSH_HOST}:$(to_scp_remote_path "$HOST_RUNTIME_READINESS_SCRIPT_PATH")"
  host_runtime_args=(
    "-ExecutionPolicy" "Bypass"
    "-NoProfile"
    "-File" "${HOST_RUNTIME_INSTALL_SCRIPT_PATH//\\/\\\\}"
    "-HostSource" "${HOST_STAGING_PATH//\\/\\\\}"
    "-HealthWaitSeconds" "$GUEST_HEALTH_WAIT_SECONDS"
    "-RuntimeReadinessScriptPath" "${HOST_RUNTIME_READINESS_SCRIPT_PATH//\\/\\\\}"
    "-ManagedRuntimeConfigurationBase64" "$MANAGED_RUNTIME_CONFIGURATION_BASE64"
  )
  if [[ -n "$MANAGED_DEVICE_ID" ]]; then
    host_runtime_args+=("-ManagedDeviceId" "$MANAGED_DEVICE_ID")
  fi
  if [[ -n "$MANAGED_DEVICE_NAME" ]]; then
    host_runtime_args+=("-ManagedDeviceName" "$MANAGED_DEVICE_NAME")
  fi
  if [[ -n "$MANAGED_WORKSPACE_IDS" ]]; then
    host_runtime_args+=("-ManagedWorkspaceIds" "$MANAGED_WORKSPACE_IDS")
  fi
  if [[ -n "$MANAGED_DEVICE_PRIVATE_KEY_BASE64" ]]; then
    host_runtime_args+=("-ManagedDevicePrivateKeyBase64" "$MANAGED_DEVICE_PRIVATE_KEY_BASE64")
  fi
  if [[ "$UNPACKED_RUNTIME_ONLY" == "1" ]]; then
    host_runtime_args+=("-UnpackedRuntimeOnly")
  fi
  if [[ "$FULL_APP_BUNDLE" == "1" ]]; then
    host_runtime_args+=("-FullAppBundle" "-FullAppReceiptSha256" "$FULL_APP_RECEIPT_SHA256")
  fi
  HOST_RUNTIME_ARG_JSON="$(
    node -e 'const args = process.argv.slice(1); process.stdout.write(JSON.stringify(args));' -- "${host_runtime_args[@]}"
  )"
  # Keep the SSH command below cmd.exe's limit as the reviewed roster/resource
  # configuration grows. The file stays in the runtime user's private profile
  # and is removed by PowerShell even when installation returns failure.
  HOST_RUNTIME_ARGS_PATH="${REMOTE_HOME_WINDOWS}\\managed-runtime-arguments-${RUN_ID}.json"
  HOST_RUNTIME_ARGS_PS="$(powershell_single_quote "$HOST_RUNTIME_ARGS_PATH")"
  printf '%s' "$HOST_RUNTIME_ARG_JSON" > "$LOCAL_CONFIG_PATH"
  chmod 600 "$LOCAL_CONFIG_PATH"
  run_timed "upload-host-runtime-arguments" run_scp "$LOCAL_CONFIG_PATH" "${SSH_HOST}:$(to_scp_remote_path "$HOST_RUNTIME_ARGS_PATH")"
  run_timed "run-host-runtime-installer" "${SSH_CMD[@]}" "powershell -NoProfile -Command \"\$result = 1; try { \$argList = Get-Content -LiteralPath $HOST_RUNTIME_ARGS_PS -Raw | ConvertFrom-Json; & powershell.exe @argList; \$result = \$LASTEXITCODE } finally { Remove-Item -LiteralPath $HOST_RUNTIME_ARGS_PS -Force -ErrorAction SilentlyContinue }; exit \$result\""
  if [[ -n "$MANAGED_DEVICE_ID" ]]; then
    if ! public_remote_access_health_ready "$MANAGED_DEVICE_ID"; then
      echo "Managed Windows public alias did not become healthy for host runtime $MANAGED_DEVICE_ID." >&2
      exit 1
    fi
  fi
  log_timing "windows-host-runtime-deploy-total" "$DEPLOY_STARTED_AT"
  echo "Managed Windows services passed via ${SSH_HOST}; bootstrap remains INCOMPLETE (awaiting-console-acceptance). Verify assigned team/device, advancing live video, a harmless click with a visible result, typing in a disposable field, and video/input after reconnect in authenticated Console. Verify a real model response and read-only tool. Record current results in the canonical task; health or pointer movement alone is insufficient."
  exit 0
fi

AGLIT_INSTALL_GUEST_PASSWORD="$GUEST_PASSWORD" \
AGLIT_INSTALL_DEVICE_KEY="$MANAGED_DEVICE_PRIVATE_KEY_BASE64" \
AGLIT_INSTALL_DEVICE_ACCOUNTS="$MANAGED_DEVICE_ACCOUNTS_BASE64" \
node -e '
const fs = require("fs");
const [
  outputPath,
  installScriptPath,
  vmName,
  hostSource,
  chromeExtensionSource,
  expectedChromeExtensionVersion,
  repairPackageSource,
  guestUser,
  guestPassword,
  managedDeviceId,
  managedDeviceName,
  managedWorkspaceIds,
  emailTaskTriggersEnabled,
  managedDevicePrivateKeyBase64,
  managedDeviceAccountsBase64,
  codexProxyWrapperPs1Base64,
  codexSignedProxyJsBase64,
  stdoutPath,
  stderrPath,
  exitCodePath,
  unpackedRuntimeOnly,
  fullAppBundle,
  fullAppReceiptSha256,
  installTimeoutSeconds,
  guestHealthWaitSeconds,
  allowDisruptiveCutover,
] = process.argv.slice(1);
fs.writeFileSync(outputPath, JSON.stringify({
  installScriptPath,
  vmName,
  hostSource,
  chromeExtensionSource,
  expectedChromeExtensionVersion,
  repairPackageSource,
  guestUser,
  expectedRuntimeUser: process.env.AGLIT_MANAGED_WINDOWS_RUNTIME_USER || "User",
  guestPassword: process.env.AGLIT_INSTALL_GUEST_PASSWORD,
  managedDeviceId,
  managedDeviceName,
  managedWorkspaceIds,
  emailTaskTriggersEnabled,
  managedDevicePrivateKeyBase64: process.env.AGLIT_INSTALL_DEVICE_KEY,
  managedDeviceAccountsBase64: process.env.AGLIT_INSTALL_DEVICE_ACCOUNTS,
  codexProxyWrapperPs1Base64,
  codexSignedProxyJsBase64,
  stdoutPath,
  stderrPath,
  exitCodePath,
  unpackedRuntimeOnly: unpackedRuntimeOnly === "1",
  fullAppBundle: fullAppBundle === "1",
  fullAppReceiptSha256,
  allowDisruptiveCutover: allowDisruptiveCutover === "1",
  installTimeoutSeconds: Number.parseInt(installTimeoutSeconds, 10) || 0,
  guestHealthWaitSeconds: Number.parseInt(guestHealthWaitSeconds, 10) || 0,
}, null, 2));
' "$LOCAL_CONFIG_PATH" "$HOST_INSTALL_SCRIPT_PATH" "$VM_NAME" "$HOST_STAGING_PATH" "$HOST_CHROME_EXTENSION_PATH" "$EXPECTED_CHROME_EXTENSION_VERSION" "$HOST_REPAIR_PACKAGE_PATH" "$GUEST_USER" "" "$MANAGED_DEVICE_ID" "$MANAGED_DEVICE_NAME" "$MANAGED_WORKSPACE_IDS" "$MANAGED_EMAIL_TASK_TRIGGERS_ENABLED" "" "" "$CODEX_PROXY_WRAPPER_PS1_BASE64" "$CODEX_SIGNED_PROXY_JS_BASE64" "$HOST_INSTALL_STDOUT_PATH" "$HOST_INSTALL_STDERR_PATH" "$HOST_INSTALL_EXIT_PATH" "$UNPACKED_RUNTIME_ONLY" "$FULL_APP_BUNDLE" "$FULL_APP_RECEIPT_SHA256" "$INSTALL_TIMEOUT_SECONDS" "$GUEST_HEALTH_WAIT_SECONDS" "$ALLOW_DISRUPTIVE_CUTOVER"

echo "Resetting host staging paths on ${SSH_HOST}"
if [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
  run_timed "reset-host-control-paths" run_ssh "powershell -NoProfile -Command \"\$paths = @('${HOST_INSTALL_SCRIPT_PATH//\\/\\\\}', '${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}', '${HOST_SSH_SCRIPT_PATH//\\/\\\\}', '${HOST_CONFIG_PATH//\\/\\\\}', '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}', '${HOST_INSTALL_STDERR_PATH//\\/\\\\}', '${HOST_INSTALL_EXIT_PATH//\\/\\\\}', '${HOST_REPAIR_PACKAGE_PATH//\\/\\\\}'); foreach (\$path in \$paths) { if (-not [string]::IsNullOrWhiteSpace(\$path) -and (Test-Path -LiteralPath \$path)) { Remove-Item -LiteralPath \$path -Recurse -Force } }\""
else
  run_timed "reset-host-staging-paths" run_ssh "powershell -NoProfile -Command \"\$paths = @('${HOST_STAGING_PATH//\\/\\\\}', '${HOST_INSTALL_SCRIPT_PATH//\\/\\\\}', '${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}', '${HOST_SSH_SCRIPT_PATH//\\/\\\\}', '${HOST_CONFIG_PATH//\\/\\\\}', '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}', '${HOST_INSTALL_STDERR_PATH//\\/\\\\}', '${HOST_INSTALL_EXIT_PATH//\\/\\\\}', '${HOST_REPAIR_PACKAGE_PATH//\\/\\\\}'); foreach (\$path in \$paths) { if (-not [string]::IsNullOrWhiteSpace(\$path) -and (Test-Path -LiteralPath \$path)) { Remove-Item -LiteralPath \$path -Recurse -Force } }\""
fi

echo "Ensuring host staging directories exist on ${SSH_HOST}"
run_timed "ensure-host-staging-directories" run_ssh "powershell -NoProfile -Command \"\$paths = @($(powershell_single_quote "$HOST_STAGING_PATH"), $(powershell_single_quote "$HOST_REPAIR_PACKAGE_PATH"), $(powershell_single_quote "$HOST_INSTALL_SCRIPT_PATH"), $(powershell_single_quote "$HOST_RUNNER_SCRIPT_PATH"), $(powershell_single_quote "$HOST_SSH_SCRIPT_PATH"), $(powershell_single_quote "$HOST_CONFIG_PATH")); \$dirs = @(\$paths | Where-Object { -not [string]::IsNullOrWhiteSpace(\$_) } | ForEach-Object { [System.IO.Path]::GetDirectoryName(\$_) }); foreach (\$dir in \$dirs | Select-Object -Unique) { if (-not [string]::IsNullOrWhiteSpace(\$dir) -and -not (Test-Path -LiteralPath \$dir)) { New-Item -ItemType Directory -Path \$dir -Force | Out-Null } }\""

echo "Uploading managed Windows install config to ${SSH_HOST}:${HOST_CONFIG_PATH}"
run_timed "upload-install-config" run_scp "$LOCAL_CONFIG_PATH" "${SSH_HOST}:${HOST_CONFIG_SCP_PATH}"
HOST_CONFIG_UPLOADED=1
run_ssh "powershell -NoProfile -Command \"\$p = $(powershell_single_quote "$HOST_CONFIG_PATH"); \$acl = New-Object System.Security.AccessControl.FileSecurity; \$acl.SetAccessRuleProtection(\$true, \$false); foreach (\$sid in @([System.Security.Principal.WindowsIdentity]::GetCurrent().User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'), [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) { \$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(\$sid, 'FullControl', 'Allow')) }; Set-Acl -LiteralPath \$p -AclObject \$acl\""


echo "Uploading managed Windows host SSH hardening helper to ${SSH_HOST}:${HOST_SSH_SCRIPT_PATH}"
run_timed "upload-host-ssh-helper" run_scp "$REMOTE_HOST_SSH_SCRIPT" "${SSH_HOST}:${HOST_SSH_SCRIPT_SCP_PATH}"
HOST_AUTHORIZED_PUBLIC_KEY="${AGLIT_MANAGED_WINDOWS_AUTHORIZED_PUBLIC_KEY:-}"
if [[ -z "$HOST_AUTHORIZED_PUBLIC_KEY" ]]; then
  HOST_AUTHORIZED_PUBLIC_KEY_PATH="${AGLIT_MANAGED_WINDOWS_AUTHORIZED_PUBLIC_KEY_PATH:-$HOME/.ssh/id_ed25519.pub}"
  if [[ -f "$HOST_AUTHORIZED_PUBLIC_KEY_PATH" ]]; then
    HOST_AUTHORIZED_PUBLIC_KEY="$(tr -d '\r\n' < "$HOST_AUTHORIZED_PUBLIC_KEY_PATH")"
  fi
fi
HOST_AUTHORIZED_PUBLIC_KEY_BASE64=""
if [[ -n "$HOST_AUTHORIZED_PUBLIC_KEY" ]]; then
  HOST_AUTHORIZED_PUBLIC_KEY_BASE64="$(printf '%s' "$HOST_AUTHORIZED_PUBLIC_KEY" | base64 | tr -d '\n')"
fi
echo "Hardening Windows host SSH service and key ACLs on ${SSH_HOST}"
run_timed "harden-host-ssh" run_ssh "powershell -NoProfile -ExecutionPolicy Bypass -Command \"& '${HOST_SSH_SCRIPT_PATH//\\/\\\\}' -HostUser $(powershell_single_quote "$HOST_USER") -AuthorizedPublicKeyBase64 $(powershell_single_quote "$HOST_AUTHORIZED_PUBLIC_KEY_BASE64")\""

REPAIR_PACKAGE_REQUIRED=0
if [[ -n "$REPAIR_PACKAGE_ARCHIVE" ]]; then
  REPAIR_PACKAGE_REQUIRED=1
  echo "Checking Windows guest preserved root package baseline before repair upload..."
  repair_check_started_at="$(now_epoch)"
  repair_status="$(
    capture_ssh "powershell -NoProfile -Command \"\$ProgressPreference = 'SilentlyContinue'; \$vm = $(powershell_single_quote "$VM_NAME"); \$user = $(powershell_single_quote "$GUEST_USER"); \$password = ((Get-Content -LiteralPath $(powershell_single_quote "$HOST_CONFIG_PATH") -Raw | ConvertFrom-Json).guestPassword); \$pw = ConvertTo-SecureString \$password -AsPlainText -Force; \$cred = [pscredential]::new(\$user, \$pw); \$required = @('package.json','node_modules\\@openai\\codex\\package.json','node_modules\\@openai\\codex-win32-x64\\package.json','node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe','node_modules\\debug\\package.json','node_modules\\long\\package.json','node_modules\\playwright\\package.json','node_modules\\playwright-core\\package.json'); \$forbidden = @('node_modules\\@hurdlegroup\\robotjs','node_modules\\electron','node_modules\\fsevents'); \$runtimeRequired = @('node_modules\\better-sqlite3\\package.json','node_modules\\better-sqlite3\\lib\\index.js','node_modules\\better-sqlite3\\build\\Release\\better_sqlite3.node','node_modules\\cloudflared\\bin\\cloudflared.exe','node_modules\\node-pty\\package.json','node_modules\\sharp\\package.json','node_modules\\@img\\sharp-win32-x64\\package.json','node_modules\\@img\\sharp-libvips-win32-x64\\package.json','node_modules\\ws\\package.json'); \$result = Invoke-Command -VMName \$vm -Credential \$cred -ScriptBlock { param(\$Required,\$Forbidden,\$RuntimeRequired); \$roots = Get-ChildItem -Path 'C:\\Users' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path \$_.FullName 'Apps\\Aglit AI Prod\\resources\\app.asar.unpacked' } | Where-Object { Test-Path -LiteralPath \$_ }; foreach (\$root in \$roots) { \$missing = @(\$Required | Where-Object { -not (Test-Path -LiteralPath (Join-Path \$root \$_)) }); \$runtimeMissing = @(\$RuntimeRequired | Where-Object { -not (Test-Path -LiteralPath (Join-Path \$root \$_)) }); \$presentForbidden = @(\$Forbidden | Where-Object { Test-Path -LiteralPath (Join-Path \$root \$_) }); if (\$missing.Count -eq 0 -and \$runtimeMissing.Count -eq 0 -and \$presentForbidden.Count -eq 0) { return @{ status='OK'; root=\$root } } }; return @{ status='MISSING'; roots=@(\$roots) } } -ArgumentList @(,\$required),@(,\$forbidden),@(,\$runtimeRequired); \$result | ConvertTo-Json -Compress\"" 2>/dev/null || true
  )"
  log_timing "preflight-root-package-baseline" "$repair_check_started_at"
  if ! printf '%s' "$repair_status" | grep -q '"status":"OK"'; then
    echo "Windows guest root package baseline is incomplete; uploading repair package archive."
  else
    echo "Windows guest root package baseline is complete; applying repair package anyway to prune stale host-native root packages."
  fi
fi

echo "Uploading Windows managed artifact to ${SSH_HOST}:${HOST_STAGING_PATH}"
if [[ "$SKIP_ARTIFACT_UPLOAD" == "1" ]]; then
  echo "Skipping Windows managed artifact upload; reusing ${HOST_STAGING_PATH}"
  run_timed "verify-reused-artifact" run_ssh "powershell -NoProfile -Command \"if (-not (Test-Path -LiteralPath '${HOST_STAGING_PATH//\\/\\\\}')) { throw 'Missing reusable host artifact: ${HOST_STAGING_PATH//\\/\\\\}' }\""
  if [[ -n "$SHARED_INSTALLER_SHA256" ]]; then
    run_timed "verify-reused-shared-receipt" run_ssh "powershell -NoProfile -Command \"\$ErrorActionPreference='Stop'; if ((Get-FileHash -LiteralPath $(powershell_single_quote "$HOST_STAGING_PATH\\managed-full-windows-app.json") -Algorithm SHA256).Hash -ine '$FULL_APP_RECEIPT_SHA256') { throw 'Reused shared installer receipt mismatch' }\""
  fi
else
  if [[ -n "$SHARED_INSTALLER_ARCHIVE" ]]; then
    archive_remote="${HOST_STAGING_PATH}.zip"
    receipt_remote="${HOST_STAGING_PATH}.receipt.json"
    run_timed "upload-shared-installer-zip" run_scp "$SHARED_INSTALLER_ARCHIVE" "${SSH_HOST}:$(to_scp_remote_path "$archive_remote")"
    run_timed "upload-shared-installer-receipt" run_scp "$SOURCE_APP/managed-full-windows-app.json" "${SSH_HOST}:$(to_scp_remote_path "$receipt_remote")"
    run_timed "verify-extract-shared-installer-zip" run_ssh "powershell -NoProfile -Command \"\$ErrorActionPreference='Stop'; \$zip=$(powershell_single_quote "$archive_remote"); \$receipt=$(powershell_single_quote "$receipt_remote"); \$root=$(powershell_single_quote "$HOST_STAGING_PATH"); if ((Get-FileHash -LiteralPath \$zip -Algorithm SHA256).Hash -ine '$SHARED_INSTALLER_SHA256' -or (Get-FileHash -LiteralPath \$receipt -Algorithm SHA256).Hash -ine '$FULL_APP_RECEIPT_SHA256') { throw 'Shared installer transfer hash mismatch' }; if (Test-Path -LiteralPath \$root) { throw 'Shared installer extraction target already exists' }; New-Item -ItemType Directory -Path \$root -ErrorAction Stop | Out-Null; & tar.exe -xf \$zip -C \$root; if (\$LASTEXITCODE -ne 0) { throw 'Shared installer extraction failed' }; Move-Item -LiteralPath \$receipt -Destination (Join-Path \$root 'managed-full-windows-app.json') -ErrorAction Stop; Remove-Item -LiteralPath \$zip -Force -ErrorAction Stop; Write-Output 'SHARED_WINDOWS_INSTALLER_TRANSFER_HASH_VERIFIED'\""
  elif [[ -d "$SOURCE_APP" ]]; then
    run_timed "upload-artifact-directory" run_scp -r "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
  else
    run_timed "upload-artifact-file" run_scp "$SOURCE_APP" "${SSH_HOST}:${HOST_STAGING_SCP_PATH}"
  fi
fi
echo "Uploading canonical Chrome extension ${EXPECTED_CHROME_EXTENSION_VERSION} to ${SSH_HOST}:${HOST_CHROME_EXTENSION_PATH}"
run_timed "reset-host-chrome-extension" run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_CHROME_EXTENSION_PATH//\\/\\\\}') { Remove-Item -LiteralPath '${HOST_CHROME_EXTENSION_PATH//\\/\\\\}' -Recurse -Force }\""
run_timed "upload-canonical-chrome-extension" run_scp -r "$CHROME_EXTENSION_SOURCE" "${SSH_HOST}:${HOST_CHROME_EXTENSION_SCP_PATH}"
if [[ "$REPAIR_PACKAGE_REQUIRED" == "1" ]]; then
  echo "Uploading Windows root package repair archive to ${SSH_HOST}:${HOST_REPAIR_PACKAGE_PATH}"
  run_timed "upload-repair-package-archive" run_scp "$REPAIR_PACKAGE_ARCHIVE" "${SSH_HOST}:${HOST_REPAIR_PACKAGE_SCP_PATH}"
fi

echo "Uploading managed Windows install helper to ${SSH_HOST}:${HOST_INSTALL_SCRIPT_PATH}"
run_timed "upload-install-helper" run_scp "$REMOTE_INSTALL_SCRIPT" "${SSH_HOST}:${HOST_INSTALL_SCRIPT_SCP_PATH}"
run_timed "upload-guest-probe" run_scp "$ROOT_DIR/scripts/deploy/probe-managed-windows-guest.ps1" "${SSH_HOST}:${HOST_INSTALL_SCRIPT_SCP_PATH/install-managed-windows-app.ps1/probe-managed-windows-guest.ps1}"
run_timed "upload-deployment-cleanup" run_scp "$ROOT_DIR/scripts/deploy/remove-managed-windows-deployments.ps1" "${SSH_HOST}:${HOST_INSTALL_SCRIPT_SCP_PATH/install-managed-windows-app.ps1/remove-managed-windows-deployments.ps1}"
echo "Uploading managed Windows host runner to ${SSH_HOST}:${HOST_RUNNER_SCRIPT_PATH}"
run_timed "upload-host-runner" run_scp "$REMOTE_HOST_RUNNER_SCRIPT" "${SSH_HOST}:${HOST_RUNNER_SCRIPT_SCP_PATH}"
for recovery_script in managed-vm-recovery.cjs install-managed-vm-recovery.cjs; do
  run_timed "upload-vm-recovery" run_scp "$ROOT_DIR/scripts/deploy/$recovery_script" "${SSH_HOST}:${HOST_RUNNER_SCRIPT_SCP_PATH/run-managed-windows-install-host.ps1/$recovery_script}"
done

echo "Starting managed Windows install in VM ${VM_NAME} via host ${SSH_HOST}"
RUN_CMD="powershell -NoProfile -Command \"\$argList = @('-ExecutionPolicy','Bypass','-NoProfile','-File','${HOST_RUNNER_SCRIPT_PATH//\\/\\\\}','-ConfigPath','${HOST_CONFIG_PATH//\\/\\\\}'); \$proc = Start-Process -FilePath 'powershell.exe' -ArgumentList \$argList -PassThru; while (-not \$proc.WaitForExit(10000)) { Write-Output ('[host-runner] still running pid=' + \$proc.Id) }; exit \$proc.ExitCode\""
install_started_at="$(now_epoch)"
INSTALL_RUNNER_FAILED=0
if ! "${SSH_CMD[@]}" "$RUN_CMD"; then
  INSTALL_RUNNER_FAILED=1
  echo "Managed Windows install runner reported a failure on host ${SSH_HOST}; collecting install output before failing this rollout." >&2
  run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Tail 200 }; if (Test-Path -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}') { Write-Host '--- STDERR ---'; Get-Content -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}' -Tail 200 }\"" >&2 || true
fi
log_timing "host-runner-install" "$install_started_at"
INSTALL_EXIT_CODE_RAW="$(capture_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_EXIT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_EXIT_PATH//\\/\\\\}' -Raw } else { Write-Output 'missing' }\"" || true)"
INSTALL_EXIT_CODE="$(printf '%s' "$INSTALL_EXIT_CODE_RAW" | tr -d '\r\n[:space:]')"
if [[ "$INSTALL_EXIT_CODE" == "missing" ]]; then
  echo "Managed Windows install finished without writing an exit marker" >&2
  run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Tail 200 }; if (Test-Path -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}') { Write-Host '--- STDERR ---'; Get-Content -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}' -Tail 200 }\"" >&2 || true
  INSTALL_RUNNER_FAILED=1
elif [[ "$INSTALL_EXIT_CODE" != "0" ]]; then
  echo "Managed Windows install failed with exit code ${INSTALL_EXIT_CODE:-unknown}" >&2
  run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' -Tail 200 }; if (Test-Path -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}') { Write-Host '--- STDERR ---'; Get-Content -LiteralPath '${HOST_INSTALL_STDERR_PATH//\\/\\\\}' -Tail 200 }\"" >&2 || true
  INSTALL_RUNNER_FAILED=1
fi

echo "Managed Windows install timing summary from guest runner:"
run_ssh "powershell -NoProfile -Command \"if (Test-Path -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}') { Get-Content -LiteralPath '${HOST_INSTALL_STDOUT_PATH//\\/\\\\}' | Select-String -Pattern '\\[timing\\]|\\[host-runner\\]' }\"" || true

if [[ "$INSTALL_RUNNER_FAILED" == "1" ]]; then
  if [[ -n "$MANAGED_DEVICE_ID" ]] && public_remote_access_health_ready "$MANAGED_DEVICE_ID"; then
    echo "Managed Windows public alias is healthy for ${MANAGED_DEVICE_ID}, but the install runner failed; treating rollout as failed." >&2
  else
    echo "Managed Windows install runner failed; skipping long guest readiness verification." >&2
  fi
  exit 1
fi

if [[ -n "$MANAGED_DEVICE_ID" ]]; then
  tunnel_started_at="$(now_epoch)"
  if ! verify_managed_guest_anywhere_access \
    "$MANAGED_DEVICE_ID" \
    "$MANAGED_DEVICE_NAME" \
    "$VM_NAME" \
    "$GUEST_USER" \
    "$GUEST_PASSWORD"; then
    if [[ "$INSTALL_RUNNER_FAILED" == "1" ]]; then
      echo "Managed Windows install runner failed and the guest did not become ready." >&2
    fi
    exit 1
  fi
  echo "Disabling the stale physical-host Eglit runtime after guest readiness..."
  disable_physical_host_runtime "$HOST_USER"
  if ! wait_for_public_remote_access_health "$MANAGED_DEVICE_ID"; then
    echo "Managed Windows public alias did not become healthy for $MANAGED_DEVICE_ID after guest readiness." >&2
    exit 1
  fi
  log_timing "verify-managed-guest-anywhere-access" "$tunnel_started_at"
fi

log_timing "windows-deploy-total" "$DEPLOY_STARTED_AT"
echo "Managed Windows deploy finished via ${SSH_HOST}"
