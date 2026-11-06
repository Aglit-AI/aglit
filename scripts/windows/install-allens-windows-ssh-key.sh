#!/usr/bin/env bash

set -euo pipefail

HOST="${1:-allens-windows}"
USER_NAME="${2:-shiki}"
PUBLIC_KEY_PATH="${PUBLIC_KEY_PATH:-$HOME/.ssh/id_ed25519.pub}"

if [[ ! -f "$PUBLIC_KEY_PATH" ]]; then
  echo "Public key not found: $PUBLIC_KEY_PATH" >&2
  echo "Create one with: ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519" >&2
  exit 1
fi

if ! command -v iconv >/dev/null 2>&1; then
  echo "Missing required command: iconv" >&2
  exit 1
fi

PUBLIC_KEY_B64="$(base64 -i "$PUBLIC_KEY_PATH" | tr -d '\n')"

read -r -d '' POWERSHELL_SCRIPT <<'PS' || true
$ErrorActionPreference = "Stop"

$key = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("__PUBLIC_KEY_B64__")).Trim()

$sshDir = Join-Path $env:USERPROFILE ".ssh"
$authorizedKeys = Join-Path $sshDir "authorized_keys"

New-Item -ItemType Directory -Force -Path $sshDir | Out-Null
$existing = if (Test-Path -LiteralPath $authorizedKeys) {
  Get-Content -Raw -LiteralPath $authorizedKeys -ErrorAction SilentlyContinue
} else {
  ""
}

if (-not $existing.Contains($key)) {
  Add-Content -LiteralPath $authorizedKeys -Value $key -Encoding ascii
}

icacls $sshDir /inheritance:r /grant "$($env:USERNAME):(OI)(CI)F" "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null
icacls $authorizedKeys /inheritance:r /grant "$($env:USERNAME):F" "SYSTEM:F" "Administrators:F" | Out-Null

# Windows OpenSSH ignores per-user authorized_keys for admin users when
# administrators_authorized_keys is enabled, so install there too.
$programDataSsh = "C:\ProgramData\ssh"
$adminAuthorizedKeys = Join-Path $programDataSsh "administrators_authorized_keys"
New-Item -ItemType Directory -Force -Path $programDataSsh | Out-Null
$adminExisting = if (Test-Path -LiteralPath $adminAuthorizedKeys) {
  Get-Content -Raw -LiteralPath $adminAuthorizedKeys -ErrorAction SilentlyContinue
} else {
  ""
}

if (-not $adminExisting.Contains($key)) {
  Add-Content -LiteralPath $adminAuthorizedKeys -Value $key -Encoding ascii
}

icacls $adminAuthorizedKeys /inheritance:r /grant "Administrators:F" "SYSTEM:F" | Out-Null

Restart-Service sshd
Write-Output "installed"
PS

POWERSHELL_SCRIPT="${POWERSHELL_SCRIPT/__PUBLIC_KEY_B64__/$PUBLIC_KEY_B64}"
ENCODED_COMMAND="$(
  printf '%s' "$POWERSHELL_SCRIPT" | iconv -f utf-8 -t utf-16le | base64 | tr -d '\n'
)"

echo "Installing $PUBLIC_KEY_PATH on ${USER_NAME}@${HOST}."
echo "SSH will prompt for the Windows password once."
ssh "${USER_NAME}@${HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand $ENCODED_COMMAND"

echo
echo "Testing key auth..."
ssh -o BatchMode=yes -i "${PUBLIC_KEY_PATH%.pub}" "${USER_NAME}@${HOST}" 'powershell -NoProfile -Command "$env:COMPUTERNAME; whoami"'
