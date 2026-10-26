param(
  [string]$RepoRoot = (Join-Path $env:USERPROFILE 'Projects\aglit-ai'),
  [string]$OutputPath = (Join-Path $env:USERPROFILE 'managed-windows-runtime-repair.tar')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$nodeModules = Join-Path $RepoRoot 'node_modules'
if (-not (Test-Path -LiteralPath $nodeModules -PathType Container)) {
  throw "node_modules not found: $nodeModules"
}

$stageRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("aglit-win-runtime-repair-{0}" -f ([guid]::NewGuid().ToString('N')))
$unpackedRoot = Join-Path $stageRoot 'app.asar.unpacked'
$rootNodeModules = Join-Path $unpackedRoot 'node_modules'
$runtimeNodeModules = Join-Path $unpackedRoot 'dist-electron\runtime\node_modules'
New-Item -ItemType Directory -Path $rootNodeModules, $runtimeNodeModules -Force | Out-Null

function Copy-Package {
  param(
    [string]$PackageName,
    [string]$TargetNodeModules
  )

  $parts = $PackageName -split '/'
  $source = Join-Path $nodeModules ([System.IO.Path]::Combine($parts))
  if (-not (Test-Path -LiteralPath $source -PathType Container)) {
    throw "Required package missing from Windows node_modules: $PackageName ($source)"
  }
  $target = Join-Path $TargetNodeModules ([System.IO.Path]::Combine($parts))
  $targetParent = Split-Path -Parent $target
  New-Item -ItemType Directory -Path $targetParent -Force | Out-Null
  if (Test-Path -LiteralPath $target) {
    Remove-Item -LiteralPath $target -Recurse -Force
  }
  Copy-Item -LiteralPath $source -Destination $target -Recurse -Force
}

$runtimePackages = @(
  'better-sqlite3',
  'cloudflared',
  'node-pty',
  'sharp',
  'ws',
  '@img/sharp-win32-x64',
  '@img/sharp-libvips-win32-x64'
)

foreach ($packageName in $runtimePackages) {
  Copy-Package -PackageName $packageName -TargetNodeModules $runtimeNodeModules
}

$cloudflaredRoot = Join-Path $runtimeNodeModules 'cloudflared'
$cloudflaredExe = Join-Path $cloudflaredRoot 'bin\cloudflared.exe'
if (-not (Test-Path -LiteralPath $cloudflaredExe -PathType Leaf)) {
  $cloudflaredInstaller = Join-Path $cloudflaredRoot 'lib\cloudflared.js'
  if (-not (Test-Path -LiteralPath $cloudflaredInstaller -PathType Leaf)) {
    throw "cloudflared installer not found: $cloudflaredInstaller"
  }
  $env:CLOUDFLARED_BIN = $cloudflaredExe
  Push-Location $cloudflaredRoot
  try {
    node $cloudflaredInstaller bin install 2026.10.4
    if ($LASTEXITCODE -ne 0) {
      throw "cloudflared installer exited with $LASTEXITCODE"
    }
  } finally {
    Pop-Location
    Remove-Item Env:CLOUDFLARED_BIN -ErrorAction SilentlyContinue
  }
}

$requiredFiles = @(
  'better-sqlite3\package.json',
  'better-sqlite3\build\Release\better_sqlite3.node',
  'cloudflared\bin\cloudflared.exe',
  'node-pty\package.json',
  'sharp\package.json',
  'ws\package.json',
  '@img\sharp-win32-x64\package.json',
  '@img\sharp-libvips-win32-x64\package.json'
)
foreach ($relativePath in $requiredFiles) {
  $fullPath = Join-Path $runtimeNodeModules $relativePath
  if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    throw "Repair archive missing required runtime file: $relativePath"
  }
}

if (Test-Path -LiteralPath $OutputPath) {
  Remove-Item -LiteralPath $OutputPath -Force
}
tar.exe -cf $OutputPath -C $stageRoot 'app.asar.unpacked'
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $OutputPath -PathType Leaf)) {
  throw "Failed to create repair archive: $OutputPath"
}

[ordered]@{
  ok = $true
  outputPath = $OutputPath
  packages = $runtimePackages
  length = (Get-Item -LiteralPath $OutputPath).Length
} | ConvertTo-Json -Depth 4

Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
