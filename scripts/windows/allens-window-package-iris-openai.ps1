$releaseDirName = if ($args.Length -gt 0 -and [string]::IsNullOrWhiteSpace($args[0]) -eq $false) {
  $args[0].Trim()
} else {
  'release-iris-openai'
}

$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
if (-not (Test-Path $repoRoot)) {
  throw "Repo not found: $repoRoot"
}

Set-Location (Join-Path $repoRoot 'packages\desktop-app')

$stalePackageRootPython = Join-Path (Get-Location) 'python-standalone'
if (Test-Path $stalePackageRootPython) {
  Remove-Item -Recurse -Force $stalePackageRootPython
}

$env:AGLIT_RELEASE_DIR = Join-Path $repoRoot $releaseDirName

node scripts/run-electron-builder-with-retry.js --config electron-builder.config.cjs -- --win
