param(
  [Parameter(Mandatory = $true)]
  [string]$InstallScriptPath,
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [Parameter(Mandatory = $true)]
  [string]$HostSource,
  [Parameter(Mandatory = $true)]
  [string]$GuestUser,
  [Parameter(Mandatory = $true)]
  [string]$GuestPassword,
  [Parameter(Mandatory = $true)]
  [string]$StdoutPath,
  [Parameter(Mandatory = $true)]
  [string]$StderrPath,
  [Parameter(Mandatory = $true)]
  [string]$ExitCodePath,
  [switch]$UnpackedRuntimeOnly
)

$ErrorActionPreference = 'Stop'

foreach ($path in @($StdoutPath, $StderrPath, $ExitCodePath)) {
  if (Test-Path -LiteralPath $path) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }
}

$argumentList = @(
  '-ExecutionPolicy', 'Bypass',
  '-NoProfile',
  '-File', $InstallScriptPath,
  '-VmName', $VmName,
  '-HostSource', $HostSource,
  '-GuestUser', $GuestUser,
  '-GuestPassword', $GuestPassword
)

if ($UnpackedRuntimeOnly) {
  $argumentList += '-UnpackedRuntimeOnly'
}

$process = Start-Process -FilePath 'powershell.exe' `
  -ArgumentList $argumentList `
  -WindowStyle Hidden `
  -RedirectStandardOutput $StdoutPath `
  -RedirectStandardError $StderrPath `
  -PassThru

while (-not $process.HasExited) {
  Start-Sleep -Milliseconds 500
  $process.Refresh()
}

Set-Content -LiteralPath $ExitCodePath -Value ([string]$process.ExitCode) -NoNewline
exit $process.ExitCode
