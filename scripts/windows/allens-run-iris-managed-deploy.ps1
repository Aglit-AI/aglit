$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$wingetLinks = Join-Path $env:USERPROFILE 'AppData\Local\Microsoft\WinGet\Links'
if (Test-Path -LiteralPath $wingetLinks) {
  $env:PATH = "$wingetLinks;$env:PATH"
}

$env:AGLIT_DEPLOY_HOST_PRESSURE_FREE_MEM_MB = '256'
Set-Location (Join-Path $env:USERPROFILE 'Projects\aglit-ai')

corepack pnpm --filter '@aglit-ai/desktop-app' run deploy:managed:fast -- `
  --managed-device 7ff0961a4b103a28 `
  --allow-disruptive-windows-cutover `
  --force-unlock

if ($LASTEXITCODE -ne 0) {
  throw "Managed deploy failed with exit code $LASTEXITCODE"
}
