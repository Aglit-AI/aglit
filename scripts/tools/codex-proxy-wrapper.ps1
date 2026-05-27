$ErrorActionPreference = 'Stop'

function Resolve-RealCodex {
  if ($env:AGLIT_REAL_CODEX) {
    if (Test-Path -LiteralPath $env:AGLIT_REAL_CODEX) {
      return $env:AGLIT_REAL_CODEX
    }

    throw "AGLIT_REAL_CODEX does not exist: $env:AGLIT_REAL_CODEX"
  }

  $candidates = @(
    (Join-Path $env:APPDATA 'npm\codex.cmd'),
    (Join-Path $env:APPDATA 'npm\codex.ps1'),
    'C:\Program Files\nodejs\codex.cmd'
  )

  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }

  throw 'Could not find the real Codex binary. Set AGLIT_REAL_CODEX to the npm Codex shim path.'
}

function Resolve-SignedProxy {
  if ($env:AGLIT_CODEX_SIGNED_PROXY_BIN) {
    if (Test-Path -LiteralPath $env:AGLIT_CODEX_SIGNED_PROXY_BIN) {
      return $env:AGLIT_CODEX_SIGNED_PROXY_BIN
    }

    throw "AGLIT_CODEX_SIGNED_PROXY_BIN does not exist: $env:AGLIT_CODEX_SIGNED_PROXY_BIN"
  }

  $wrapperDir = Split-Path -Parent $PSCommandPath
  $candidates = @(
    (Join-Path $wrapperDir 'aglit-codex-signed-proxy.js'),
    (Join-Path $wrapperDir '..\..\scripts\tools\aglit-codex-signed-proxy.js'),
    (Join-Path (Get-Location) 'scripts\tools\aglit-codex-signed-proxy.js')
  )

  foreach ($candidate in $candidates) {
    $resolved = Resolve-Path -LiteralPath $candidate -ErrorAction SilentlyContinue
    if ($resolved) {
      return $resolved.Path
    }
  }

  throw 'Missing signed proxy helper. Set AGLIT_CODEX_SIGNED_PROXY_BIN to scripts/tools/aglit-codex-signed-proxy.js.'
}

function Test-ProxyHealth {
  param([string] $HealthUrl)

  try {
    Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2 | Out-Null
    return $true
  } catch {
    return $false
  }
}

$realCodex = Resolve-RealCodex
$signedProxy = Resolve-SignedProxy
$proxyHost = if ($env:AGLIT_CODEX_SIGNED_PROXY_HOST) { $env:AGLIT_CODEX_SIGNED_PROXY_HOST } else { '127.0.0.1' }
$proxyPort = if ($env:AGLIT_CODEX_SIGNED_PROXY_PORT) { $env:AGLIT_CODEX_SIGNED_PROXY_PORT } else { '49281' }
$proxyBaseUrl = "http://${proxyHost}:${proxyPort}/v1"
$proxyHealthUrl = "http://${proxyHost}:${proxyPort}/health"

if ($env:AGLIT_CODEX_WRAPPER_DEBUG -eq '1') {
  Write-Host 'Aglit Codex wrapper:'
  Write-Host "  real codex: $realCodex"
  Write-Host "  signed proxy: $signedProxy"
  Write-Host "  base URL: $proxyBaseUrl"
}

if (-not (Test-ProxyHealth -HealthUrl $proxyHealthUrl)) {
  Start-Process -FilePath 'node' -ArgumentList @($signedProxy) -WindowStyle Hidden | Out-Null

  $ready = $false
  for ($i = 0; $i -lt 20; $i++) {
    if (Test-ProxyHealth -HealthUrl $proxyHealthUrl) {
      $ready = $true
      break
    }

    Start-Sleep -Milliseconds 200
  }

  if (-not $ready) {
    throw "Signed proxy failed to start on $proxyHealthUrl"
  }
}

$env:AGLIT_PROXY_DUMMY_TOKEN = if ($env:AGLIT_PROXY_DUMMY_TOKEN) { $env:AGLIT_PROXY_DUMMY_TOKEN } else { 'local-signed-proxy' }

$configArgs = @(
  '-c', 'model_provider="aglit"',
  '-c', 'model_providers.aglit.name="Aglit"',
  '-c', "model_providers.aglit.base_url=`"$proxyBaseUrl`"",
  '-c', 'model_providers.aglit.wire_api="responses"',
  '-c', 'model_providers.aglit.env_key="AGLIT_PROXY_DUMMY_TOKEN"',
  '-c', 'model_providers.aglit.requires_openai_auth=false'
)

& $realCodex @configArgs @args
exit $LASTEXITCODE
