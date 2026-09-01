$ErrorActionPreference = 'Stop'

function Resolve-RealCodex {
  if ($env:AGLIT_REAL_CODEX) {
    if (Test-Path -LiteralPath $env:AGLIT_REAL_CODEX) {
      return $env:AGLIT_REAL_CODEX
    }

    throw "AGLIT_REAL_CODEX does not exist: $env:AGLIT_REAL_CODEX"
  }

  $candidatePatterns = @(
    (Join-Path $env:USERPROFILE '.aglit-ai\codex-cli\codex.cmd'),
    (Join-Path $env:USERPROFILE '.aglit-ai\codex-cli\codex.ps1'),
    (Join-Path $env:APPDATA 'npm\codex.cmd'),
    (Join-Path $env:APPDATA 'npm\codex.ps1'),
    'C:\Program Files\nodejs\codex.cmd',
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@openai\codex\bin\codex.js'),
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app\node_modules\@openai\codex\bin\codex.js'),
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@openai\codex-win32-*\vendor\*\codex\codex.exe'),
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@openai\codex-win32-*\vendor\*\bin\codex.exe'),
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app\node_modules\@openai\codex-win32-*\vendor\*\codex\codex.exe'),
    (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod\resources\app\node_modules\@openai\codex-win32-*\vendor\*\bin\codex.exe')
  )

  foreach ($candidate in $candidatePatterns) {
    $matches = @(Resolve-Path -Path $candidate -ErrorAction SilentlyContinue)
    foreach ($match in $matches) {
      if ($match.Path -and (Test-Path -LiteralPath $match.Path)) {
        return $match.Path
      }
    }
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }

  throw 'Could not find the real Codex binary. Set AGLIT_REAL_CODEX to the npm Codex shim path.'
}

function Resolve-Node {
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($env:USERPROFILE) {
    $candidates.Add((Join-Path $env:USERPROFILE '.aglit-ai\node\node.exe')) | Out-Null
  }
  if ($env:ProgramFiles) {
    $candidates.Add((Join-Path $env:ProgramFiles 'nodejs\node.exe')) | Out-Null
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')) | Out-Null
  }
  $candidates.Add('node') | Out-Null

  foreach ($candidate in $candidates) {
    if ([string]::IsNullOrWhiteSpace($candidate)) {
      continue
    }
    if ($candidate -eq 'node') {
      return $candidate
    }
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }

  return 'node'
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
$nodeBin = Resolve-Node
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
  Start-Process -FilePath $nodeBin -ArgumentList @($signedProxy) -WindowStyle Hidden | Out-Null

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
  '-c', 'model_providers.aglit.requires_openai_auth=false',
  '-c', 'tool_output_token_limit=4000',
  '-c', 'developer_instructions="Subagent handoff policy: always spawn subagents without inherited conversation context. With the current spawn API, explicitly set fork_turns=\"none\". With the legacy API, explicitly set fork_context=false. Never use fork_turns=\"all\" or fork_context=true, and never omit the context option. Put all required context in a short, self-contained, bounded handoff message. Do not spawn agents merely to monitor quota. Close each subagent after its bounded task is complete."',
  '-c', 'agents.max_threads=3',
  '-c', 'agents.max_depth=1',
  '-c', 'agents.interrupt_message=false'
)

if ([IO.Path]::GetExtension($realCodex) -ieq '.js') {
  & $nodeBin $realCodex @configArgs @args
} else {
  & $realCodex @configArgs @args
}
exit $LASTEXITCODE
