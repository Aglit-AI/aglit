#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/bootstrap-remote-windows-guest.sh (--host-id <host-id> | --device-id <vm-device-id>) [options]

One-time bootstrap for a managed Windows Hyper-V guest. This enables Hyper-V
Guest Service Interface, sizes the VHD, and applies guest power/disk policy.
Runtime deploys should use deploy-remote-windows-app.sh.

Options:
  --host-id <host-id>             Managed host ID resolved via the shared registry
  --device-id <vm-device-id>      Managed VM device ID; resolves to the owning host
  --guest-user <user>             Guest user for PowerShell Direct
                                  Default: aglit
  --guest-password <password>     Guest password for PowerShell Direct
                                  Required: AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD or --guest-password
  --development-toolchain-only   Prepare isolated Node/Git/pnpm tools; preserve VM/app/tunnel settings
  --install-candidate-dependencies  Install/build candidate API dependencies in development mode
  --start-candidate-api          Start isolated API as the interactive guest user (requires --device-id)
  --restart-candidate-api        Restart only the verified candidate API process
  --verify-candidate-api         Verify authenticated candidate metadata and configured model gateway
  --start-candidate-model-proxy  Start the isolated signer using the installed managed identity
  --candidate-manager-forward-port <port>  Existing reverse manager forward on the host
  --candidate-public-api-url <url>  Candidate manager gateway for outgoing reports
  --candidate-source-bundle <file>  Self-contained source Git bundle (development mode only)
  --candidate-source-patch <file>   Tracked source overlay excluding credentials
  --candidate-source-followup <file>  Source archive with expected/current SHA256 manifest
  --candidate-new-source-archive <file>  New source files excluding credentials
  --candidate-commit <sha>       Exact source commit expected in the bundle
  --github-private-key <file>    Authorized GitHub SSH key (development mode only)
  --github-known-hosts <file>    Previously verified GitHub host keys; required with private key
  --disk-size-gb <gb>             Target VHD size in GB
                                  Default: 200
  --help                          Show this help
EOF
}

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MANAGED_DEVICE_REGISTRY_PATH="$ROOT_DIR/packages/pipeline-app/data/managed-device-registry.json"
REMOTE_BOOTSTRAP_SCRIPT="$ROOT_DIR/scripts/deploy/bootstrap-managed-windows-guest.ps1"
HOST_ID=""
TARGET_DEVICE_ID=""
GUEST_USER="${AGLIT_MANAGED_WINDOWS_GUEST_USER:-aglit}"
GUEST_PASSWORD="${AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD:-}"
TARGET_DISK_SIZE_GB="${AGLIT_MANAGED_WINDOWS_DISK_SIZE_GB:-200}"
DEVELOPMENT_TOOLCHAIN_ONLY=0
INSTALL_CANDIDATE_DEPENDENCIES=0
START_CANDIDATE_API=0
RESTART_CANDIDATE_API=0
VERIFY_CANDIDATE_API=0
START_CANDIDATE_MODEL_PROXY=0
CANDIDATE_MANAGER_FORWARD_PORT=0
CANDIDATE_PUBLIC_API_URL=""
CANDIDATE_SOURCE_BUNDLE=""
CANDIDATE_SOURCE_PATCH=""
CANDIDATE_SOURCE_FOLLOWUP=""
CANDIDATE_NEW_SOURCE_ARCHIVE=""
CANDIDATE_COMMIT=""
GITHUB_PRIVATE_KEY=""
GITHUB_KNOWN_HOSTS=""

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
    --guest-user)
      GUEST_USER="${2:-}"
      shift 2
      ;;
    --guest-password)
      GUEST_PASSWORD="${2:-}"
      shift 2
      ;;
    --development-toolchain-only)
      DEVELOPMENT_TOOLCHAIN_ONLY=1
      shift
      ;;
    --install-candidate-dependencies)
      INSTALL_CANDIDATE_DEPENDENCIES=1
      shift
      ;;
    --start-candidate-api)
      START_CANDIDATE_API=1
      shift
      ;;
    --restart-candidate-api) RESTART_CANDIDATE_API=1; shift ;;
    --verify-candidate-api) VERIFY_CANDIDATE_API=1; shift ;;
    --start-candidate-model-proxy) START_CANDIDATE_MODEL_PROXY=1; shift ;;
    --candidate-manager-forward-port) CANDIDATE_MANAGER_FORWARD_PORT="${2:-}"; shift 2 ;;
    --candidate-public-api-url)
      CANDIDATE_PUBLIC_API_URL="${2:-}"
      shift 2
      ;;
    --candidate-source-bundle)
      CANDIDATE_SOURCE_BUNDLE="${2:-}"
      shift 2
      ;;
    --candidate-source-patch)
      CANDIDATE_SOURCE_PATCH="${2:-}"
      shift 2
      ;;
    --candidate-source-followup)
      CANDIDATE_SOURCE_FOLLOWUP="${2:-}"
      shift 2
      ;;
    --candidate-new-source-archive)
      CANDIDATE_NEW_SOURCE_ARCHIVE="${2:-}"
      shift 2
      ;;
    --candidate-commit)
      CANDIDATE_COMMIT="${2:-}"
      shift 2
      ;;
    --github-private-key) GITHUB_PRIVATE_KEY="${2:-}"; shift 2 ;;
    --github-known-hosts) GITHUB_KNOWN_HOSTS="${2:-}"; shift 2 ;;
    --disk-size-gb)
      TARGET_DISK_SIZE_GB="${2:-}"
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

if [[ -z "$GUEST_PASSWORD" ]]; then
  echo "Set AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD or supply --guest-password for the original guest account" >&2
  exit 1
fi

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
if ! [[ "$TARGET_DISK_SIZE_GB" =~ ^[0-9]+$ ]] || (( TARGET_DISK_SIZE_GB < 1 )); then
  echo "--disk-size-gb must be a positive integer" >&2
  exit 1
fi

if [[ ( -n "$CANDIDATE_SOURCE_BUNDLE$CANDIDATE_SOURCE_PATCH$CANDIDATE_SOURCE_FOLLOWUP$CANDIDATE_NEW_SOURCE_ARCHIVE$CANDIDATE_COMMIT$CANDIDATE_PUBLIC_API_URL" || "$INSTALL_CANDIDATE_DEPENDENCIES" == "1" || "$START_CANDIDATE_API" == "1" || "$VERIFY_CANDIDATE_API" == "1" || "$CANDIDATE_MANAGER_FORWARD_PORT" != "0" ) && "$DEVELOPMENT_TOOLCHAIN_ONLY" != "1" ]]; then
  echo "Candidate source setup requires --development-toolchain-only" >&2
  exit 1
fi
if [[ ( "$START_CANDIDATE_API" == "1" || "$VERIFY_CANDIDATE_API" == "1" ) && -z "$TARGET_DEVICE_ID" ]]; then
  echo "Candidate startup requires --device-id for the exact guest identity" >&2
  exit 1
fi
if [[ ( "$RESTART_CANDIDATE_API" == "1" || "$START_CANDIDATE_MODEL_PROXY" == "1" ) && "$START_CANDIDATE_API" != "1" ]]; then
  echo "Candidate restart/model proxy setup requires --start-candidate-api" >&2; exit 1
fi
if ! [[ "$CANDIDATE_MANAGER_FORWARD_PORT" =~ ^[0-9]+$ ]] || (( CANDIDATE_MANAGER_FORWARD_PORT > 65535 )); then
  echo "Candidate manager forward port must be 0 or a valid port" >&2; exit 1
fi
if [[ -n "$GITHUB_PRIVATE_KEY$GITHUB_KNOWN_HOSTS" ]]; then
  if [[ "$DEVELOPMENT_TOOLCHAIN_ONLY" != "1" || ! -f "$GITHUB_PRIVATE_KEY" || ! -f "$GITHUB_KNOWN_HOSTS" ]]; then
    echo "GitHub setup requires development mode, --github-private-key and --github-known-hosts files" >&2
    exit 1
  fi
  if ! ssh-keygen -F github.com -f "$GITHUB_KNOWN_HOSTS" >/dev/null; then
    echo "GitHub known-hosts file must contain previously verified github.com entries" >&2
    exit 1
  fi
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
VM_NAME="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.vmName);'
)"
MANAGED_MODEL_DEVICE_ID="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.managedDeviceId || "");'
)"
HOST_USER="$(
  printf '%s' "$resolved_host_json" | node -e 'const fs=require("fs"); const data=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(data.hostUser || "aglit");'
)"

if [[ -z "$SSH_HOST" || -z "$VM_NAME" ]]; then
  echo "Managed Windows registry resolution did not return sshHost and vmName." >&2
  exit 1
fi

powershell_single_quote() {
  local value="$1"
  printf "'%s'" "${value//\'/\'\'}"
}

to_scp_remote_path() {
  local windows_path="$1"
  if [[ "$windows_path" =~ ^([A-Za-z]):\\(.*)$ ]]; then
    local drive="${BASH_REMATCH[1]}"
    local rest="${BASH_REMATCH[2]}"
    rest="${rest//\\//}"
    printf '/%s:/%s' "$drive" "$rest"
  else
    printf '%s' "$windows_path"
  fi
}

# The host is an administrative recovery boundary. Bootstrap requires a verified
# known-host entry; an unknown or changed host key must fail before credentials or
# candidate payloads are sent.
SSH_CMD=(ssh -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=6)
SCP_CMD=(scp -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ServerAliveInterval=15 -o ServerAliveCountMax=6)
WINDOWS_HOST_PASSWORD="${AGLIT_MANAGED_WINDOWS_HOST_PASSWORD:-${AGLIT_MANAGED_WINDOWS_PASSWORD:-${IRIS_PASSWORD:-}}}"
if [[ -n "$WINDOWS_HOST_PASSWORD" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "sshpass is required when AGLIT_MANAGED_WINDOWS_HOST_PASSWORD, AGLIT_MANAGED_WINDOWS_PASSWORD, or IRIS_PASSWORD is set" >&2
    exit 1
  fi
  SSH_CMD=(sshpass -p "$WINDOWS_HOST_PASSWORD" "${SSH_CMD[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
  SCP_CMD=(sshpass -p "$WINDOWS_HOST_PASSWORD" "${SCP_CMD[@]}" -o PreferredAuthentications=password -o PubkeyAuthentication=no)
fi

run_ssh() {
  "${SSH_CMD[@]}" "$SSH_HOST" "$@"
}

# EncodedCommand preserves literal PowerShell values through the Windows SSH
# command shell, including spaces, quotes, and metacharacters in host paths.
run_powershell() {
  local encoded
  encoded="$(printf '%s' '$ProgressPreference="SilentlyContinue";' "$1" | node -e 'let s=""; process.stdin.setEncoding("utf8"); process.stdin.on("data",c=>s+=c); process.stdin.on("end",()=>process.stdout.write(Buffer.from(s,"utf16le").toString("base64")));')"
  run_ssh "powershell -NoProfile -NonInteractive -EncodedCommand $encoded"
}

REMOTE_GITHUB_STAGE=""
cleanup_github_stage() {
  if [[ -n "$REMOTE_GITHUB_STAGE" ]]; then
    run_powershell "\$ErrorActionPreference='Stop'; Remove-Item -LiteralPath $(powershell_single_quote "$REMOTE_GITHUB_STAGE") -Recurse -Force; if (Test-Path -LiteralPath $(powershell_single_quote "$REMOTE_GITHUB_STAGE")) { throw 'Credential stage still exists' }" >/dev/null || {
      echo "Temporary GitHub credential cleanup failed on the managed host; retry cleanup of the bootstrap staging directory." >&2
      return 1
    }
    REMOTE_GITHUB_STAGE=""
    echo "Host GitHub credential staging removed."
  fi
}
trap cleanup_github_stage EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

REMOTE_HOME_WINDOWS="$(run_ssh 'powershell -NoProfile -Command "[Console]::Out.Write($env:USERPROFILE)"' | tr -d '\r')"
if [[ -z "$REMOTE_HOME_WINDOWS" ]]; then
  REMOTE_HOME_WINDOWS="C:\\Users\\${HOST_USER}"
fi
REMOTE_BOOTSTRAP_PATH="${REMOTE_HOME_WINDOWS}\\bootstrap-managed-windows-guest.ps1"
REMOTE_BOOTSTRAP_SCP_PATH="$(to_scp_remote_path "$REMOTE_BOOTSTRAP_PATH")"

echo "Bootstrap host: $SSH_HOST"
echo "VM: $VM_NAME"
echo "Uploading Windows guest bootstrap script to ${SSH_HOST}:${REMOTE_BOOTSTRAP_PATH}"
"${SCP_CMD[@]}" "$REMOTE_BOOTSTRAP_SCRIPT" "${SSH_HOST}:${REMOTE_BOOTSTRAP_SCP_PATH}"
"${SCP_CMD[@]}" "$ROOT_DIR/scripts/deploy/windows-native-chrome-extension-settings.ps1" "${SSH_HOST}:$(to_scp_remote_path "${REMOTE_HOME_WINDOWS}\windows-native-chrome-extension-settings.ps1")"
"${SCP_CMD[@]}" "$ROOT_DIR/scripts/deploy/windows-guest-power-settings.ps1" "${SSH_HOST}:$(to_scp_remote_path "${REMOTE_HOME_WINDOWS}\windows-guest-power-settings.ps1")"
REMOTE_GH_INSTALLER_PATH="${REMOTE_HOME_WINDOWS}\\install-managed-github-cli.ps1"
"${SCP_CMD[@]}" "$ROOT_DIR/scripts/deploy/install-managed-github-cli.ps1" "${SSH_HOST}:$(to_scp_remote_path "$REMOTE_GH_INSTALLER_PATH")"

for model_file in managed-model-provider.ps1 managed-model-provider.json; do
  "${SCP_CMD[@]}" "$ROOT_DIR/scripts/deploy/$model_file" "${SSH_HOST}:$(to_scp_remote_path "${REMOTE_HOME_WINDOWS}\\${model_file}")"
done

DEVELOPMENT_ARGS=""
if [[ "$DEVELOPMENT_TOOLCHAIN_ONLY" == "1" ]]; then
  REMOTE_NODE_INSTALLER_PATH="${REMOTE_HOME_WINDOWS}\\install-node-runtime.js"
  REMOTE_NODE_INSTALLER_SCP_PATH="$(to_scp_remote_path "$REMOTE_NODE_INSTALLER_PATH")"
  "${SCP_CMD[@]}" "$ROOT_DIR/scripts/install/install-node-runtime.js" "${SSH_HOST}:${REMOTE_NODE_INSTALLER_SCP_PATH}"
  DEVELOPMENT_ARGS=" -DevelopmentToolchainOnly -NodeInstallerScriptPath $(powershell_single_quote "$REMOTE_NODE_INSTALLER_PATH")"
  if [[ "$INSTALL_CANDIDATE_DEPENDENCIES" == "1" ]]; then DEVELOPMENT_ARGS+=" -InstallCandidateDependencies"; fi
  if [[ "$START_CANDIDATE_API" == "1" ]]; then DEVELOPMENT_ARGS+=" -StartCandidateApi"; fi
  if [[ "$START_CANDIDATE_API" == "1" || "$VERIFY_CANDIDATE_API" == "1" ]]; then DEVELOPMENT_ARGS+=" -CandidateDeviceId $(powershell_single_quote "$TARGET_DEVICE_ID")"; fi
  if [[ "$RESTART_CANDIDATE_API" == "1" ]]; then DEVELOPMENT_ARGS+=" -RestartCandidateApi"; fi
  if [[ "$VERIFY_CANDIDATE_API" == "1" ]]; then DEVELOPMENT_ARGS+=" -VerifyCandidateApi"; fi
  if [[ "$START_CANDIDATE_MODEL_PROXY" == "1" ]]; then DEVELOPMENT_ARGS+=" -StartCandidateModelProxy"; fi
  if [[ "$CANDIDATE_MANAGER_FORWARD_PORT" != "0" ]]; then DEVELOPMENT_ARGS+=" -CandidateManagerForwardPort $CANDIDATE_MANAGER_FORWARD_PORT"; fi
  if [[ -n "$CANDIDATE_PUBLIC_API_URL" ]]; then DEVELOPMENT_ARGS+=" -CandidatePublicApiUrl $(powershell_single_quote "$CANDIDATE_PUBLIC_API_URL")"; fi
  for payload_kind in bundle patch new-source followup; do
    case "$payload_kind" in
      bundle) payload_path="$CANDIDATE_SOURCE_BUNDLE"; payload_flag="CandidateSourceBundlePath"; payload_name="candidate-source.bundle" ;;
      patch) payload_path="$CANDIDATE_SOURCE_PATCH"; payload_flag="CandidateSourcePatchPath"; payload_name="candidate-source.patch" ;;
      followup) payload_path="$CANDIDATE_SOURCE_FOLLOWUP"; payload_flag="CandidateSourceFollowupArchivePath"; payload_name="candidate-source-followup.tar.gz" ;;
      new-source) payload_path="$CANDIDATE_NEW_SOURCE_ARCHIVE"; payload_flag="CandidateNewSourceArchivePath"; payload_name="candidate-new-source.tar.gz" ;;
    esac
    if [[ -n "$payload_path" ]]; then
      [[ -f "$payload_path" ]] || { echo "Candidate source payload is missing" >&2; exit 1; }
      remote_payload_path="${REMOTE_HOME_WINDOWS}\\${payload_name}"
      "${SCP_CMD[@]}" "$payload_path" "${SSH_HOST}:$(to_scp_remote_path "$remote_payload_path")"
      DEVELOPMENT_ARGS+=" -$payload_flag $(powershell_single_quote "$remote_payload_path")"
    fi
  done
  if [[ -n "$CANDIDATE_COMMIT" ]]; then
    DEVELOPMENT_ARGS+=" -ExpectedCandidateCommit $(powershell_single_quote "$CANDIDATE_COMMIT")"
  fi
  if [[ -n "$GITHUB_PRIVATE_KEY" ]]; then
    # Create restrictive host ACLs before transferring any credential bytes.
    REMOTE_GITHUB_STAGE="$(run_powershell '
$ErrorActionPreference = "Stop"
$stage = Join-Path $env:USERPROFILE (".aglit-github-bootstrap-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $stage | Out-Null
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($owner)
$acl.SetAccessRuleProtection($true, $false)
foreach ($identity in @($owner, (New-Object Security.Principal.SecurityIdentifier("S-1-5-18")), (New-Object Security.Principal.SecurityIdentifier("S-1-5-32-544")))) {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")))
}
Set-Acl -LiteralPath $stage -AclObject $acl
[Console]::Out.Write($stage)
' | tr -d '\r')"
    [[ -n "$REMOTE_GITHUB_STAGE" ]] || { echo "Credential staging directory was not confirmed" >&2; exit 1; }
    "${SCP_CMD[@]}" "$GITHUB_PRIVATE_KEY" "${SSH_HOST}:$(to_scp_remote_path "${REMOTE_GITHUB_STAGE}\\key")"
    "${SCP_CMD[@]}" "$GITHUB_KNOWN_HOSTS" "${SSH_HOST}:$(to_scp_remote_path "${REMOTE_GITHUB_STAGE}\\known_hosts")"
    DEVELOPMENT_ARGS+=" -GitHubPrivateKeyPath $(powershell_single_quote "${REMOTE_GITHUB_STAGE}\\key") -GitHubKnownHostsPath $(powershell_single_quote "${REMOTE_GITHUB_STAGE}\\known_hosts")"
  fi
fi

echo "Running Windows guest bootstrap..."
run_powershell "\$ErrorActionPreference='Stop'; & $(powershell_single_quote "$REMOTE_BOOTSTRAP_PATH") -VmName $(powershell_single_quote "$VM_NAME") -GuestUser $(powershell_single_quote "$GUEST_USER") -GuestPassword $(powershell_single_quote "$GUEST_PASSWORD") -TargetDiskSizeGb $TARGET_DISK_SIZE_GB -ManagedModelDeviceId $(powershell_single_quote "$MANAGED_MODEL_DEVICE_ID")$DEVELOPMENT_ARGS"
cleanup_github_stage

echo "Managed Windows guest bootstrap complete."
