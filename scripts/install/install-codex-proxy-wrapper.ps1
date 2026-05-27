$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $PSCommandPath
$repoRoot = Resolve-Path (Join-Path $scriptDir '..\..')
$installDir = if ($env:AGLIT_CODEX_WRAPPER_INSTALL_DIR) {
  $env:AGLIT_CODEX_WRAPPER_INSTALL_DIR
} else {
  Join-Path $env:USERPROFILE 'bin'
}
$envFile = if ($env:AGLIT_CODEX_SIGNED_PROXY_ENV_FILE) {
  $env:AGLIT_CODEX_SIGNED_PROXY_ENV_FILE
} else {
  Join-Path $repoRoot '.env.development'
}
$configDir = Join-Path $env:USERPROFILE '.aglit-ai'
$configFile = Join-Path $configDir 'codex-proxy.env'
$wrapperSource = Join-Path $repoRoot 'scripts\tools\codex-proxy-wrapper.ps1'
$shimTarget = Join-Path $installDir 'codex.cmd'

New-Item -ItemType Directory -Force -Path $installDir, $configDir | Out-Null

$shim = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$wrapperSource" %*
"@
Set-Content -LiteralPath $shimTarget -Value $shim -Encoding ASCII

if (-not (Test-Path -LiteralPath $configFile) -or -not (Select-String -LiteralPath $configFile -Pattern '^AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=' -Quiet)) {
  $config = @"
# Local pointer only. Wrapper/helper source stays in the repo.
AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=$envFile
"@
  Set-Content -LiteralPath $configFile -Value $config -Encoding ASCII
}

Write-Output "Installed Codex proxy wrapper shim:"
Write-Output "  $shimTarget -> $wrapperSource"
Write-Output ''
Write-Output "Config pointer:"
Write-Output "  $configFile"
Write-Output ''
Write-Output 'Ensure this appears before the npm Codex directory in PATH:'
Write-Output "  $installDir"
