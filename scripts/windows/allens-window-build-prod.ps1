$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
if (-not (Test-Path $repoRoot)) {
  throw "Repo not found: $repoRoot"
}

$ErrorActionPreference = 'Stop'

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)]
    [string]$FilePath,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ArgumentList
  )

  & $FilePath @ArgumentList
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed with exit code ${LASTEXITCODE}: $FilePath $($ArgumentList -join ' ')"
  }
}

function Invoke-CheckedCmd {
  param(
    [Parameter(Mandatory = $true)]
    [string]$CommandLine
  )

  & cmd.exe /d /s /c $CommandLine
  if ($LASTEXITCODE -ne 0) {
    throw "Command failed with exit code ${LASTEXITCODE}: $CommandLine"
  }
}

Set-Location $repoRoot

$desktopAppRoot = Join-Path $repoRoot 'packages\desktop-app'
$stalePaths = @(
  (Join-Path $desktopAppRoot 'dist-electron\desktop-app\electron'),
  (Join-Path $desktopAppRoot 'dist-electron\desktop-app\api'),
  (Join-Path $desktopAppRoot 'api\dist'),
  (Join-Path $desktopAppRoot 'python-standalone'),
  (Join-Path $desktopAppRoot 'resources\python-standalone'),
  (Join-Path $desktopAppRoot 'resources\python-standalone-packaged')
)

foreach ($path in $stalePaths) {
  if (Test-Path $path) {
    Remove-Item -Recurse -Force $path
  }
}

$env:NODE_ENV = 'production'
$env:AGLIT_SKIP_API_DECLARATIONS = '1'
$env:AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON = '1'
$env:AGLIT_SKIP_ELECTRON_TYPE_CHECK = '1'
$env:AGLIT_RELEASE_DIR = Join-Path $repoRoot 'release-iris-openai'
$env:AGLIT_BUNDLE_RUNTIME_PYTHON = '0'
$buildEnv = 'set "NODE_ENV=production" && set "AGLIT_SKIP_API_DECLARATIONS=1" && set "AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON=1" && set "AGLIT_SKIP_ELECTRON_TYPE_CHECK=1" && set "AGLIT_BUNDLE_RUNTIME_PYTHON=0" && set "AGLIT_RELEASE_DIR=' + $env:AGLIT_RELEASE_DIR + '" && '

Invoke-Checked pnpm --filter @aglit-ai/types run build
Invoke-Checked pnpm --filter @aglit-ai/sdk run build
Invoke-Checked node --experimental-strip-types scripts\sync\sync-action-tools.ts
Invoke-Checked pnpm --filter @aglit-ai/crypto run build
Invoke-Checked pnpm --filter @aglit-ai/public-api-client run build
Invoke-Checked pnpm --filter @aglit-ai/template-workspace run build
Invoke-Checked pnpm --filter @aglit-ai/default-workspace run build
Invoke-Checked pnpm --filter @aglit-ai/aglit-workspace run build
Invoke-Checked pnpm --filter @aglit-ai/anthropic-aglit-workspace run build
Invoke-Checked pnpm --filter @aglit-ai/enterprise-workspace run build
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:api')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:electron')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:ui')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run prepare:runtime')

Set-Location $desktopAppRoot
Invoke-CheckedCmd ($buildEnv + 'node scripts\run-electron-builder-with-retry.js --config electron-builder.config.cjs -- --win')
