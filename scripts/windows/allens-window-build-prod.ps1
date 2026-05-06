$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
if (-not (Test-Path $repoRoot)) {
  throw "Repo not found: $repoRoot"
}

Set-Location $repoRoot

$desktopAppRoot = Join-Path $repoRoot 'packages\desktop-app'
$stalePaths = @(
  (Join-Path $desktopAppRoot 'dist-electron\desktop-app\electron'),
  (Join-Path $desktopAppRoot 'dist-electron\desktop-app\api'),
  (Join-Path $desktopAppRoot 'api\dist'),
  (Join-Path $desktopAppRoot 'python-standalone')
)

foreach ($path in $stalePaths) {
  if (Test-Path $path) {
    Remove-Item -Recurse -Force $path
  }
}

pnpm --filter @aglit-ai/enterprise-workspace run build
pnpm --filter @aglit-ai/types run build
pnpm --filter @aglit-ai/public-api-client run build
pnpm --filter @aglit-ai/desktop-app run build:api
pnpm --filter @aglit-ai/desktop-app run build:electron
pnpm --filter @aglit-ai/desktop-app run build:ui
pnpm --filter @aglit-ai/desktop-app run prepare:runtime
pnpm --filter @aglit-ai/desktop-app run package -- --win
