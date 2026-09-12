$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $PSCommandPath
$repoRoot = Resolve-Path (Join-Path $scriptDir '..\..')
$installDir = if ($env:AGLIT_CODEX_WRAPPER_INSTALL_DIR) {
  $env:AGLIT_CODEX_WRAPPER_INSTALL_DIR
} else {
  Join-Path $env:USERPROFILE '.aglit-ai\bin'
}
$configDir = Join-Path $env:USERPROFILE '.aglit-ai'
$configFile = Join-Path $configDir 'codex-proxy.env'
$secretsFile = if ($env:AGLIT_CODEX_SIGNED_PROXY_SECRETS_FILE) {
  $env:AGLIT_CODEX_SIGNED_PROXY_SECRETS_FILE
} else {
  Join-Path $configDir 'codex-proxy-secrets.env'
}
$envFile = if ($env:AGLIT_CODEX_SIGNED_PROXY_ENV_FILE) {
  $env:AGLIT_CODEX_SIGNED_PROXY_ENV_FILE
} else {
  Join-Path $repoRoot '.env.development'
}
$codexHome = if ($env:CODEX_HOME) {
  $env:CODEX_HOME
} else {
  Join-Path $env:USERPROFILE '.codex'
}
$codexConfigFile = Join-Path $codexHome 'config.toml'
$codexCliPrefix = Join-Path $configDir 'codex-cli'
$wrapperSource = Join-Path $repoRoot 'scripts\tools\codex-proxy-wrapper.ps1'
$proxySource = Join-Path $repoRoot 'scripts\tools\aglit-codex-signed-proxy.js'
$wrapperTarget = Join-Path $installDir 'codex-proxy-wrapper.ps1'
$proxyTarget = Join-Path $installDir 'aglit-codex-signed-proxy.js'
$shimTarget = Join-Path $installDir 'codex.cmd'

New-Item -ItemType Directory -Force -Path $installDir, $configDir, $codexHome | Out-Null
Copy-Item -LiteralPath $wrapperSource -Destination $wrapperTarget -Force
Copy-Item -LiteralPath $proxySource -Destination $proxyTarget -Force

$shim = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$wrapperTarget" %*
"@
Set-Content -LiteralPath $shimTarget -Value $shim -Encoding ASCII

function Read-EnvFile {
  param([string]$Path)

  $values = [ordered]@{}
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) {
    return $values
  }

  Get-Content -LiteralPath $Path | ForEach-Object {
    $line = [string]$_
    if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith('#')) {
      return
    }
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
      $key = $Matches[1]
      $value = $Matches[2].Trim()
      if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
        $value = $value.Substring(1, $value.Length - 2)
      }
      $values[$key] = $value
    }
  }

  return $values
}

function Write-ProxySecrets {
  if ($env:AGLIT_CODEX_PROXY_SKIP_SECRET_IMPORT -eq '1') {
    return
  }

  $allowed = @(
    'AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE',
    'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',
    'MODEL_WORKER_BASE_URL',
    'AGLIT_EMAIL',
    'AGLIT_WORKSPACE_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_MANAGED_DEVICE_ID',
    'AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID',
    'AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER',
    'AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST',
    'AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID',
    'AGLIT_CODEX_SIGNED_PROXY_HOST',
    'AGLIT_CODEX_SIGNED_PROXY_PORT',
    'AGLIT_CODEX_SIGNED_PROXY_SESSION_ID',
    'AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL',
    'AGLIT_CODEX_SIGNED_PROXY_WORKER_ID',
    'AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID'
  )
  $fileValues = Read-EnvFile -Path $envFile
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('# Durable local Codex proxy secrets imported by install-codex-proxy-wrapper.ps1.') | Out-Null
  $lines.Add('# Do not commit this file. Re-run the installer to refresh from the package env.') | Out-Null

  foreach ($key in $allowed) {
    $value = [Environment]::GetEnvironmentVariable($key, 'Process')
    if ([string]::IsNullOrWhiteSpace($value) -and $fileValues.Contains($key)) {
      $value = [string]$fileValues[$key]
    }
    if (-not [string]::IsNullOrWhiteSpace($value)) {
      $lines.Add(('{0}={1}' -f $key, $value)) | Out-Null
    }
  }

  Set-Content -LiteralPath $secretsFile -Value $lines -Encoding ASCII
}

function Write-ProxyConfig {
  $config = @(
    '# Durable local pointer used by the Aglit Codex signed proxy helper.',
    "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=$secretsFile"
  )
  Set-Content -LiteralPath $configFile -Value $config -Encoding ASCII
}

function Write-CodexConfig {
  $existing = ''
  if (Test-Path -LiteralPath $codexConfigFile) {
    $existing = Get-Content -LiteralPath $codexConfigFile -Raw
    $existing = [regex]::Replace($existing, '(?m)^model_provider\s*=.*\r?\n?', '')
    $existing = [regex]::Replace($existing, '(?ms)^\[model_providers\.aglit\]\s*.*?(?=^\[|\z)', '')
    $existing = $existing.TrimEnd()
  }

  $hostValue = if ($env:AGLIT_CODEX_SIGNED_PROXY_HOST) { $env:AGLIT_CODEX_SIGNED_PROXY_HOST } else { '127.0.0.1' }
  $portValue = if ($env:AGLIT_CODEX_SIGNED_PROXY_PORT) { $env:AGLIT_CODEX_SIGNED_PROXY_PORT } else { '49281' }
  $content = @"
$existing

model_provider = "aglit"

[model_providers.aglit]
name = "Aglit"
base_url = "http://${hostValue}:${portValue}/v1"
wire_api = "responses"
env_key = "AGLIT_PROXY_DUMMY_TOKEN"
requires_openai_auth = false
"@
  Set-Content -LiteralPath $codexConfigFile -Value $content.TrimStart() -Encoding ASCII
}

function Resolve-Npm {
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($env:NPM_BIN) {
    $candidates.Add($env:NPM_BIN) | Out-Null
  }
  $candidates.Add('npm') | Out-Null
  if ($env:APPDATA) {
    $candidates.Add((Join-Path $env:APPDATA 'npm\npm.cmd')) | Out-Null
  }
  $candidates.Add('C:\Program Files\nodejs\npm.cmd') | Out-Null

  foreach ($candidate in $candidates) {
    if ([string]::IsNullOrWhiteSpace($candidate)) {
      continue
    }
    if ($candidate -eq 'npm') {
      return $candidate
    }
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  return ''
}

function Resolve-CodexCliVersion {
  $packageFile = Join-Path $repoRoot 'packages\model-proxy-service\package.json'
  if (Test-Path -LiteralPath $packageFile) {
    try {
      $packageJson = Get-Content -LiteralPath $packageFile -Raw | ConvertFrom-Json
      $raw = [string]$packageJson.dependencies.'@openai/codex'
      $version = $raw -replace '^[^\d]*', ''
      if (-not [string]::IsNullOrWhiteSpace($version)) {
        return $version
      }
    } catch {}
  }
  return '0.144.0'
}

function Install-RealCodexCli {
  if ($env:AGLIT_CODEX_INSTALL_REAL_CLI -eq '0') {
    return
  }
  $existing = Join-Path $codexCliPrefix 'codex.cmd'
  if ((Test-Path -LiteralPath $existing) -and $env:AGLIT_CODEX_FORCE_INSTALL_REAL_CLI -ne '1') {
    return
  }
  $npm = Resolve-Npm
  if ([string]::IsNullOrWhiteSpace($npm)) {
    Write-Warning 'npm was not found; skipping standalone @openai/codex install.'
    return
  }
  New-Item -ItemType Directory -Force -Path $codexCliPrefix | Out-Null
  & $npm install --global --prefix "$codexCliPrefix" ("@openai/codex@{0}" -f (Resolve-CodexCliVersion))
}

function Set-UserEnvironment {
  $currentPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
  $parts = @()
  if (-not [string]::IsNullOrWhiteSpace($currentPath)) {
    $parts = @($currentPath -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  }
  if (-not ($parts | Where-Object { $_ -ieq $installDir })) {
    $parts = @($installDir) + $parts
    [Environment]::SetEnvironmentVariable('PATH', ($parts -join ';'), 'User')
  }
  [Environment]::SetEnvironmentVariable('AGLIT_CODEX_SIGNED_PROXY_BIN', $proxyTarget, 'User')
  [Environment]::SetEnvironmentVariable('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy', 'User')
}

Write-ProxySecrets
Write-ProxyConfig
Write-CodexConfig
Install-RealCodexCli
Set-UserEnvironment

Write-Output 'Installed durable Codex proxy wrapper files:'
Write-Output "  $shimTarget"
Write-Output "  $wrapperTarget"
Write-Output "  $proxyTarget"
Write-Output ''
Write-Output 'Config and secrets:'
Write-Output "  $configFile"
Write-Output "  $secretsFile"
Write-Output ''
Write-Output 'Codex config:'
Write-Output "  $codexConfigFile"
