#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HOST_ID=""
DEVICE_ID=""
WIFI_PROFILE=""
usage() {
  cat <<'EOF'
Usage: bootstrap-remote-windows-host.sh (--host-id <host> | --device-id <id>) [--wifi-profile <name>]

Bootstrap an existing native Windows installation over authenticated SSH.
Configure host power/recovery, Chrome and the registered runtime identity.
Complete Windows first login, enable OpenSSH Server, and connect Tailscale before running this command.
Install the complete packaged Aglit app separately after bootstrap.
This prepares the host only; it does not register/publish its gateway identity or
prove Console availability. The managed app installer must pass remote readiness.
EOF
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host-id|--device-id|--wifi-profile)
      if [[ $# -lt 2 || -z "$2" || "$2" == --* ]]; then
        echo "Missing value for $1" >&2; exit 1
      fi
      case "$1" in
        --host-id) HOST_ID="$2" ;;
        --device-id) DEVICE_ID="$2" ;;
        --wifi-profile) WIFI_PROFILE="$2" ;;
      esac
      shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done
if [[ -z "$HOST_ID$DEVICE_ID" || ( -n "$HOST_ID" && -n "$DEVICE_ID" ) ]]; then
  usage >&2; exit 1
fi
selector=(--device-id "$DEVICE_ID")
if [[ -n "$HOST_ID" ]]; then selector=(--host-id "$HOST_ID"); fi
resolved="$(node --experimental-strip-types "$ROOT_DIR/scripts/deploy/managed-device-registry.mts" \
  resolve-windows --registry "$ROOT_DIR/packages/pipeline-app/data/managed-device-registry.json" "${selector[@]}")"
# Resolve and validate the exact native target before any remote side effects.
ssh_host="$(printf '%s' "$resolved" | node -e '
let input=""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  const target=JSON.parse(input);
  if (target.runtimeTarget !== "host" || !target.sshHost || !target.managedDeviceId || !target.managedDevicePrivateKeyBase64) {
    console.error("Native Windows bootstrap requires a registered host runtime and its seeded identity."); process.exit(1);
  }
  process.stdout.write(target.sshHost);
});')"
printf '%s' "$resolved" | node -e '
const fs=require("node:fs"),path=require("node:path");
let input=""; process.stdin.on("data", d => input += d); process.stdin.on("end", () => {
  const target=JSON.parse(input), root=process.argv[1];
  const config={HostUser:target.hostUser,WifiProfileName:process.argv[2],
    ManagedDeviceId:target.managedDeviceId,ManagedDeviceName:target.managedDeviceName,
    ManagedDevicePrivateKeyBase64:target.managedDevicePrivateKeyBase64,
    ManagedModelProviderConfigurationBase64:fs.readFileSync(path.join(root,"scripts/deploy/managed-model-provider.json")).toString("base64"),
    ManagedModelProviderScriptBase64:fs.readFileSync(path.join(root,"scripts/deploy/managed-model-provider.ps1")).toString("base64"),
    GithubCliInstallerScriptBase64:fs.readFileSync(path.join(root,"scripts/deploy/install-managed-github-cli.ps1")).toString("base64"),
    HostHardeningScriptBase64:fs.readFileSync(path.join(root,"scripts/deploy/ensure-managed-windows-host-ssh.ps1")).toString("base64")};
  const encoded=Buffer.from(JSON.stringify(config)).toString("base64");
  process.stdout.write("$ErrorActionPreference = '\''Stop'\''\n$config = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('\''"+encoded+"'\'')))\n$params = @{}; foreach ($p in $config.PSObject.Properties) { $params[$p.Name] = $p.Value }\n& {\n");
  process.stdout.write(fs.readFileSync(path.join(root,"scripts/deploy/bootstrap-managed-windows-host.ps1")));
  process.stdout.write("\n} @params\n");
});' "$ROOT_DIR" "$WIFI_PROFILE" | ssh -o BatchMode=yes -o ConnectTimeout=15 \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=6 "$ssh_host" \
  'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$script = [Console]::In.ReadToEnd(); & ([ScriptBlock]::Create($script))"'
