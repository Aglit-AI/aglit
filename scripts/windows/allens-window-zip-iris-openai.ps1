$repoRoot = Join-Path $env:USERPROFILE 'Projects\aglit-ai'
$releaseRoot = Join-Path $repoRoot 'release-iris-openai'
$zipPath = Join-Path $releaseRoot 'aglit-iris-openai.zip'
$winUnpackedRoot = Join-Path $releaseRoot 'win-unpacked'

if (-not (Test-Path $winUnpackedRoot)) {
  throw "win-unpacked not found: $winUnpackedRoot"
}

if (Test-Path $zipPath) {
  Remove-Item -Force $zipPath
}

Compress-Archive -Path (Join-Path $winUnpackedRoot '*') -DestinationPath $zipPath -Force

Get-Item $zipPath | Select-Object FullName, Length, LastWriteTime | ConvertTo-Json
