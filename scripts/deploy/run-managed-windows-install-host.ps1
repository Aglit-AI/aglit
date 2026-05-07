param(
  [string]$ConfigPath = '',
  [string]$InstallScriptPath = '',
  [string]$VmName = '',
  [string]$HostSource = '',
  [string]$GuestUser = '',
  [string]$GuestPassword = '',
  [string]$ManagedDeviceId = '',
  [string]$ManagedDeviceName = '',
  [string]$ManagedDevicePrivateKeyBase64 = '',
  [string]$StdoutPath = '',
  [string]$StderrPath = '',
  [string]$ExitCodePath = '',
  [switch]$UnpackedRuntimeOnly
)

$ErrorActionPreference = 'Stop'

$useUnpackedRuntimeOnly = [bool]$UnpackedRuntimeOnly
if (-not [string]::IsNullOrWhiteSpace($ConfigPath)) {
  $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
  $InstallScriptPath = [string]$config.installScriptPath
  $VmName = [string]$config.vmName
  $HostSource = [string]$config.hostSource
  $GuestUser = [string]$config.guestUser
  $GuestPassword = [string]$config.guestPassword
  $ManagedDeviceId = [string]$config.managedDeviceId
  $ManagedDeviceName = [string]$config.managedDeviceName
  $ManagedDevicePrivateKeyBase64 = [string]$config.managedDevicePrivateKeyBase64
  $StdoutPath = [string]$config.stdoutPath
  $StderrPath = [string]$config.stderrPath
  $ExitCodePath = [string]$config.exitCodePath
  $useUnpackedRuntimeOnly = [bool]$config.unpackedRuntimeOnly
}

$requiredValues = @{
  InstallScriptPath = $InstallScriptPath
  VmName = $VmName
  HostSource = $HostSource
  GuestUser = $GuestUser
  GuestPassword = $GuestPassword
  StdoutPath = $StdoutPath
  StderrPath = $StderrPath
  ExitCodePath = $ExitCodePath
}
foreach ($entry in $requiredValues.GetEnumerator()) {
  if ([string]::IsNullOrWhiteSpace([string]$entry.Value)) {
    throw "Missing required managed Windows install runner value: $($entry.Key)"
  }
}

foreach ($path in @($StdoutPath, $StderrPath, $ExitCodePath)) {
  if (Test-Path -LiteralPath $path) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }
}

$scriptParams = @{
  VmName = $VmName
  HostSource = $HostSource
  GuestUser = $GuestUser
  GuestPassword = $GuestPassword
}

if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceId)) {
  $scriptParams.ManagedDeviceId = $ManagedDeviceId
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceName)) {
  $scriptParams.ManagedDeviceName = $ManagedDeviceName
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDevicePrivateKeyBase64)) {
  $scriptParams.ManagedDevicePrivateKeyBase64 = $ManagedDevicePrivateKeyBase64
}

if ($useUnpackedRuntimeOnly) {
  $scriptParams.UnpackedRuntimeOnly = $true
}

$exitCode = 0
try {
  & $InstallScriptPath @scriptParams > $StdoutPath 2> $StderrPath
  if ($global:LASTEXITCODE -is [int] -and $global:LASTEXITCODE -ne 0) {
    $exitCode = [int]$global:LASTEXITCODE
  }
} catch {
  $_ | Out-File -LiteralPath $StderrPath -Append -Encoding UTF8
  $exitCode = 1
}

Set-Content -LiteralPath $ExitCodePath -Value ([string]$exitCode) -NoNewline
exit $exitCode
