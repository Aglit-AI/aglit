$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$wingetLinks = Join-Path $env:USERPROFILE 'AppData\Local\Microsoft\WinGet\Links'
if (Test-Path -LiteralPath $wingetLinks) {
  $env:PATH = "$wingetLinks;$env:PATH"
}

$token = [Console]::In.ReadToEnd().Trim()
if ([string]::IsNullOrWhiteSpace($token)) {
  throw 'No GitHub token was provided on stdin.'
}

$tempToken = [System.IO.Path]::GetTempFileName()
try {
  [System.IO.File]::WriteAllText($tempToken, $token)
  Get-Content -LiteralPath $tempToken | gh auth login --with-token
  gh auth status -h github.com
} finally {
  Remove-Item -LiteralPath $tempToken -Force -ErrorAction SilentlyContinue
}
