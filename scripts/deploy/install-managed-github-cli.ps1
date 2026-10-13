# Idempotent GitHub CLI installation. This does not provision credentials.
$ErrorActionPreference = 'Stop'
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$existing = Get-Command gh.exe -ErrorAction SilentlyContinue
if ($existing) {
  & $existing.Source --version
  if ($LASTEXITCODE -ne 0) { throw 'Existing GitHub CLI failed verification.' }
  return
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'ARM64' { 'arm64' } 'AMD64' { 'amd64' } default { throw 'Unsupported GitHub CLI architecture.' } }
$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/cli/cli/releases/latest' -TimeoutSec 30
if ($release.tag_name -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid official GitHub CLI release.' }
$name = 'gh_' + $release.tag_name.Substring(1) + '_windows_' + $arch + '.msi'
$asset = @($release.assets | Where-Object { $_.name -eq $name })
$url = 'https://github.com/cli/cli/releases/download/' + $release.tag_name + '/' + $name
if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:[a-f0-9]{64}$' -or $asset[0].browser_download_url -ne $url) {
  throw 'Official GitHub CLI package/checksum unavailable.'
}
$installer = Join-Path $env:TEMP ('aglit-gh-' + [guid]::NewGuid().ToString('N') + '.msi')
try {
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $installer -TimeoutSec 300
  if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $asset[0].digest.Substring(7)) { throw 'GitHub CLI checksum mismatch.' }
  $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('"' + $installer + '"'), '/qn', '/norestart', 'ALLUSERS=1') -Wait -PassThru
  if ($process.ExitCode -notin @(0, 3010)) { throw "GitHub CLI installation failed: $($process.ExitCode)" }
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $installed = Get-Command gh.exe -ErrorAction Stop
  & $installed.Source --version
  if ($LASTEXITCODE -ne 0) { throw 'GitHub CLI verification failed.' }
} finally { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue }
