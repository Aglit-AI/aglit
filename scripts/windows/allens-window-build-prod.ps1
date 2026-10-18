# Frozen releases must invoke these reviewed adapter bytes with the sync receipt arguments.
# An older exported application revision may contain a legacy, ungated copy of this script.
# Use the current reviewed adapter or select reviewed source containing this gate.
param(
  [string]$FrozenSourceRoot,
  [string]$ExpectedSourceCommit,
  [string]$ExpectedManifestSha256,
  [string]$ExpectedArchiveSha256
)
$ErrorActionPreference = 'Stop'
$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
$frozenRequested = $PSBoundParameters.ContainsKey('FrozenSourceRoot')
if ($frozenRequested) {
  if ([string]::IsNullOrWhiteSpace($FrozenSourceRoot)) { throw 'FrozenSourceRoot must not be empty' }
  if ($ExpectedSourceCommit -cnotmatch '^[a-f0-9]{40}$' -or
      $ExpectedManifestSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $ExpectedArchiveSha256 -cnotmatch '^[a-f0-9]{64}$') {
    throw 'Frozen build requires the exact sync receipt commit, manifest and archive hashes'
  }
  $repoRoot = [IO.Path]::GetFullPath($FrozenSourceRoot)
  $projectsRoot = [IO.Path]::GetFullPath((Join-Path $env:USERPROFILE 'Projects'))
  $expectedName = '^aglit-frozen-' + $ExpectedSourceCommit.Substring(0,12) + '-[a-f0-9]{12}$'
  if ((Split-Path -Parent $repoRoot) -ine $projectsRoot -or
      (Split-Path -Leaf $repoRoot) -cnotmatch $expectedName) {
    throw 'Frozen build requires the account-owned generated export namespace'
  }
  $ancestor = $repoRoot
  while ($ancestor) {
    if ((Get-Item -LiteralPath $ancestor).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'Frozen export root or ancestor is a link'
    }
    $parent = Split-Path -Parent $ancestor
    if ($parent -eq $ancestor) { break }
    $ancestor = $parent
  }
  foreach ($name in @('AGLIT_DEPLOY_SOURCE_COMMIT','AGLIT_DEPLOY_SOURCE_REVISION')) {
    $inherited = [Environment]::GetEnvironmentVariable($name)
    if ($inherited -and $inherited -cne $ExpectedSourceCommit) {
      throw "Inherited deployment identity conflicts with frozen source: $name"
    }
  }
  foreach ($name in @('AGLIT_DEPLOY_SOURCE_MANIFEST','AGLIT_DEPLOY_SOURCE_GIT_ROOT','AGLIT_DEPLOY_SOURCE_BRANCH','AGLIT_DEPLOY_COMMITTED_SOURCE')) {
    if ([Environment]::GetEnvironmentVariable($name)) {
      throw "Inherited committed-source context is incompatible with frozen export: $name"
    }
  }
  if (-not (Test-Path -LiteralPath $repoRoot -PathType Container) -or
      ((Get-Item -LiteralPath $repoRoot).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Frozen build requires its existing regular source export directory'
  }
  $manifestPath = Join-Path $repoRoot '.aglit-frozen-source.json'
  $archivePath = Join-Path $repoRoot '.aglit-frozen-source.tar'
  foreach ($proof in @(@($manifestPath,$ExpectedManifestSha256),@($archivePath,$ExpectedArchiveSha256))) {
    if (-not (Test-Path -LiteralPath $proof[0] -PathType Leaf) -or
        ((Get-Item -LiteralPath $proof[0]).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $proof[0] -Algorithm SHA256).Hash.ToLower() -cne $proof[1]) {
      throw 'Frozen export proof missing or hash mismatch'
    }
  }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.version -ne 1 -or $manifest.sourceCommit -cne $ExpectedSourceCommit -or
      $manifest.sourceTree -cnotmatch '^[a-f0-9]{40}$' -or
      @($manifest.files).Count -lt 1 -or @($manifest.files).Count -gt 30000) {
    throw 'Frozen source manifest identity or bounds mismatch'
  }
  $known = @{}; $sourceDirectories = @{}
  foreach ($entry in $manifest.files) {
    $relative = [string]$entry.path
    if (-not $relative -or $relative -match '(^/|[\\:*?<>|"]|(^|/)\.{1,2}(/|$)|//)' -or
        $known.ContainsKey($relative.ToLower()) -or $entry.sha256 -cnotmatch '^[a-f0-9]{64}$') {
      throw 'Invalid or colliding frozen source path'
    }
    $known[$relative.ToLower()] = $true
    $parts = $relative.Split('/')
    for ($i=1; $i -lt $parts.Count; $i++) {
      $sourceDirectories[($parts[0..($i-1)] -join '/').ToLower()] = $true
    }
    $sourcePath = Join-Path $repoRoot $relative
    $ancestor = Split-Path -Parent $sourcePath
    while ($ancestor.Length -gt $repoRoot.Length) {
      if ((Get-Item -LiteralPath $ancestor).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Frozen source ancestor is a link'
      }
      $ancestor = Split-Path -Parent $ancestor
    }
    $sourceFile = Get-Item -LiteralPath $sourcePath
    if ($sourceFile.PSIsContainer -or ($sourceFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $sourceFile.Length -ne $entry.bytes -or
        (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash.ToLower() -cne $entry.sha256) {
      throw "Frozen source bytes changed: $relative"
    }
  }
  # Reject extra source files; installed dependencies and generated/build outputs stay separate.
  # Exclusions are output locations, not arbitrary directory names beside source.
  $generatedDirectory = '^(node_modules|\.pnpm-store|release|release-iris-openai|packages/[^/]+/(node_modules|dist|dist-electron|dist-dev|dist-test|out|build|generated|bin|obj|\.build|\.cache|\.wrangler)|packages/desktop-app/api/dist)$'
  $pending = [Collections.Generic.Stack[string]]::new(); $pending.Push($repoRoot); $count = 0
  while ($pending.Count) {
    foreach ($item in Get-ChildItem -LiteralPath $pending.Pop() -Force) {
      if (++$count -gt 100000) { throw 'Frozen source validation inventory exceeds bound' }
      $relative = $item.FullName.Substring($repoRoot.Length+1).Replace('\','/')
      if ($item.PSIsContainer -and $relative -match $generatedDirectory -and
          -not $sourceDirectories.ContainsKey($relative.ToLower())) { continue }
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected frozen source link' }
      if ($item.PSIsContainer) { $pending.Push($item.FullName); continue }
      $relative = $item.FullName.Substring($repoRoot.Length+1).Replace('\','/')
      if ($relative -in @('.aglit-frozen-source.json','.aglit-frozen-source.tar')) { continue }
      if (-not $known.ContainsKey($relative.ToLower())) { throw "Unmanifested frozen source file: $relative" }
    }
  }
  # Only verified source may supply the existing build identity override.
  $env:AGLIT_DEPLOY_SOURCE_COMMIT = $ExpectedSourceCommit
} elseif ($ExpectedSourceCommit -or $ExpectedManifestSha256 -or $ExpectedArchiveSha256) {
  throw 'Frozen proof arguments require FrozenSourceRoot'
}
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

if ($frozenRequested) {
  # The fresh export owns its dependencies and store; never reuse another checkout's modules.
  $installStore = Join-Path $repoRoot '.pnpm-install-store'
  $installArch = & node -p process.arch
  if ($LASTEXITCODE -ne 0 -or $installArch -notin @('x64','arm64')) {
    throw 'Unable to determine the trusted Windows builder architecture'
  }
  try {
    Invoke-Checked pnpm install --prefer-offline --frozen-lockfile --prod=false `
      --filter @aglit-ai/desktop-app... --filter @aglit-ai/public-api... `
      --filter @aglit-ai/pipeline-app... --filter @aglit-ai/pipeline-app... `
      --os win32 --cpu $installArch --store-dir $installStore --network-concurrency 4
  } finally {
    if (Test-Path -LiteralPath $installStore) { Remove-Item -LiteralPath $installStore -Recurse -Force }
  }
}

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
Invoke-Checked pnpm --filter @aglit-ai/pipeline-app run workspaces:defaults:build
Invoke-Checked pnpm --filter @aglit-ai/pipeline-app run workspaces:aglit:build
Invoke-Checked pnpm --filter @aglit-ai/pipeline-app run workspaces:enterprise:build
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:api')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:electron')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:ui')
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run prepare:runtime')
# Fresh exports have no native input helper; build it before stamping/packaging.
Invoke-CheckedCmd ($buildEnv + 'pnpm --filter @aglit-ai/desktop-app run build:windows-input-helper -- --required')

Set-Location $desktopAppRoot
# build:api writes an intermediate identity. Stamp only after Electron, UI and
# standalone resources are finalized so the packaged manifest describes them.
Invoke-Checked node scripts\write-build-info.js
Invoke-CheckedCmd ($buildEnv + 'node scripts\run-electron-builder-with-retry.js --config electron-builder.config.cjs -- --win')
if ($frozenRequested) {
  Invoke-Checked node (Join-Path $repoRoot 'scripts\deploy\managed-windows-full-bundle.cjs') `
    (Join-Path $env:AGLIT_RELEASE_DIR 'win-unpacked') $ExpectedSourceCommit
}
