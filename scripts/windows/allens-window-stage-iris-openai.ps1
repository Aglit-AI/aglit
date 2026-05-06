$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
$releaseRoot = Join-Path $repoRoot 'release-iris-openai'
$sourceRoot = Join-Path $releaseRoot 'win-unpacked'
$stageRoot = Join-Path $releaseRoot 'win-unpacked-stage'

if (-not (Test-Path $sourceRoot)) {
  throw "win-unpacked not found: $sourceRoot"
}

if (Test-Path $stageRoot) {
  Remove-Item -Recurse -Force $stageRoot
}

New-Item -ItemType Directory -Path $stageRoot | Out-Null

$args = @(
  $sourceRoot,
  $stageRoot,
  '/E',
  '/R:2',
  '/W:1',
  '/NFL',
  '/NDL',
  '/NJH',
  '/NJS',
  '/NP'
)

$result = Start-Process -FilePath 'robocopy.exe' -ArgumentList $args -Wait -PassThru -NoNewWindow
if ($result.ExitCode -gt 7) {
  throw "robocopy failed staging artifact (exit $($result.ExitCode))"
}

Get-Item $stageRoot | Select-Object FullName, LastWriteTime | ConvertTo-Json
