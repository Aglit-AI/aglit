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
  [int]$InstallTimeoutSeconds = 0,
  [int]$TargetDiskSizeGb = 200,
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
  $InstallTimeoutSeconds = [int]$config.installTimeoutSeconds
  $TargetDiskSizeGb = if ($null -ne $config.targetDiskSizeGb) { [int]$config.targetDiskSizeGb } else { 200 }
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

$effectiveInstallTimeoutSeconds = if ($InstallTimeoutSeconds -gt 0) {
  $InstallTimeoutSeconds
} elseif ($env:AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS) {
  [int]$env:AGLIT_MANAGED_WINDOWS_INSTALL_TIMEOUT_SECONDS
} else {
  240
}

function Format-PowerShellArgument {
  param(
    [string]$Value
  )

  if ($null -eq $Value) {
    return '""'
  }

  return '"' + ($Value -replace '"', '\"') + '"'
}

function Ensure-ManagedWindowsVmDiskSize {
  param(
    [string]$VmName,
    [int]$TargetSizeGb,
    [string]$LogPath
  )

  if ($TargetSizeGb -le 0) {
    return
  }

  $disk = Get-VMHardDiskDrive -VMName $VmName -ErrorAction Stop | Select-Object -First 1
  if ($null -eq $disk -or [string]::IsNullOrWhiteSpace([string]$disk.Path)) {
    throw "Unable to resolve VHD path for managed Windows VM $VmName"
  }

  $targetBytes = [int64]$TargetSizeGb * 1GB
  $vhd = Get-VHD -Path $disk.Path -ErrorAction Stop
  Add-Content -LiteralPath $LogPath -Value ("[host-runner] disk path={0} size={1} target={2}" -f $disk.Path, $vhd.Size, $targetBytes)
  if ([int64]$vhd.Size -ge $targetBytes) {
    return
  }

  $vm = Get-VM -Name $VmName -ErrorAction Stop
  $wasRunning = $vm.State -eq 'Running'
  if ($wasRunning) {
    Add-Content -LiteralPath $LogPath -Value "[host-runner] stopping VM before disk resize"
    Stop-VM -Name $VmName -Force -TurnOff -ErrorAction Stop
  }

  Add-Content -LiteralPath $LogPath -Value ("[host-runner] resizing VM disk to {0}GB" -f $TargetSizeGb)
  Resize-VHD -Path $disk.Path -SizeBytes $targetBytes -ErrorAction Stop

  if ($wasRunning) {
    Add-Content -LiteralPath $LogPath -Value "[host-runner] restarting VM after disk resize"
    Start-VM -Name $VmName -ErrorAction Stop
    $deadline = (Get-Date).AddMinutes(3)
    while ((Get-Date) -lt $deadline) {
      $heartbeat = Get-VMIntegrationService -VMName $VmName -Name 'Heartbeat' -ErrorAction SilentlyContinue
      if ($heartbeat -and $heartbeat.PrimaryStatusDescription -match 'OK') {
        return
      }
      Start-Sleep -Seconds 3
    }
  }
}

$argList = @(
  '-ExecutionPolicy', 'Bypass',
  '-NoProfile',
  '-File', $InstallScriptPath,
  '-VmName', $VmName,
  '-HostSource', $HostSource,
  '-GuestUser', $GuestUser,
  '-GuestPassword', $GuestPassword
)
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceId)) {
  $argList += @('-ManagedDeviceId', $ManagedDeviceId)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceName)) {
  $argList += @('-ManagedDeviceName', $ManagedDeviceName)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDevicePrivateKeyBase64)) {
  $argList += @('-ManagedDevicePrivateKeyBase64', $ManagedDevicePrivateKeyBase64)
}
if ($useUnpackedRuntimeOnly) {
  $argList += '-UnpackedRuntimeOnly'
}
$argumentLine = ($argList | ForEach-Object { Format-PowerShellArgument -Value ([string]$_) }) -join ' '

$exitCode = 0
try {
  $startedAt = Get-Date
  "[host-runner] startedAt=$($startedAt.ToString('o')) timeoutSeconds=$effectiveInstallTimeoutSeconds" | Out-File -LiteralPath $StdoutPath -Encoding UTF8
  Ensure-ManagedWindowsVmDiskSize -VmName $VmName -TargetSizeGb $TargetDiskSizeGb -LogPath $StdoutPath
  $installProcess = Start-Process -FilePath 'powershell.exe' -ArgumentList $argumentLine -RedirectStandardOutput $StdoutPath -RedirectStandardError $StderrPath -PassThru
  if (-not $installProcess.WaitForExit($effectiveInstallTimeoutSeconds * 1000)) {
    try {
      Stop-Process -Id $installProcess.Id -Force -ErrorAction SilentlyContinue
    } catch {}
    "[host-runner] install timed out after $effectiveInstallTimeoutSeconds seconds" | Out-File -LiteralPath $StderrPath -Encoding UTF8 -Append -Force
    $exitCode = 124
  } else {
    $exitCode = [int]$installProcess.ExitCode
  }

  if ($exitCode -eq 0) {
    $stdoutRaw = if (Test-Path -LiteralPath $StdoutPath) {
      $content = Get-Content -LiteralPath $StdoutPath -Raw -ErrorAction SilentlyContinue
      if ($null -eq $content) { '' } else { [string]$content }
    } else {
      ''
    }
    $stderrRaw = if (Test-Path -LiteralPath $StderrPath) {
      $content = Get-Content -LiteralPath $StderrPath -Raw -ErrorAction SilentlyContinue
      if ($null -eq $content) { '' } else { [string]$content }
    } else {
      ''
    }
    $hasJsonResult = $false
    $jsonStart = $stdoutRaw.IndexOf('{')
    $jsonEnd = $stdoutRaw.LastIndexOf('}')
    if ($jsonStart -ge 0 -and $jsonEnd -gt $jsonStart) {
      try {
        $parsedResult = $stdoutRaw.Substring($jsonStart, $jsonEnd - $jsonStart + 1) | ConvertFrom-Json -ErrorAction Stop
        $hasJsonResult = -not [string]::IsNullOrWhiteSpace([string]$parsedResult.appExe)
      } catch {
        $hasJsonResult = $false
      }
    }
    if (-not $hasJsonResult) {
      Add-Content -LiteralPath $StderrPath -Value '[host-runner] install process exited 0 but did not emit a valid install result JSON'
      $exitCode = 1
    } elseif ($stderrRaw -match '(?im)(^|\\b)(NativeCommandError|Error opening archive|Failed to extract managed runtime archive|Guest file copy verification failed)') {
      Add-Content -LiteralPath $StderrPath -Value '[host-runner] install process exited 0 but stderr contains a fatal install error'
      $exitCode = 1
    }
  }
} catch {
  try {
    $runnerErrorPath = "$StderrPath.host-runner.log"
    $_ | Out-File -LiteralPath $runnerErrorPath -Append -Encoding UTF8
  } catch {
    Write-Error ($_ | Out-String)
  }
  $exitCode = 1
}

Set-Content -LiteralPath $ExitCodePath -Value ([string]$exitCode) -NoNewline
exit $exitCode
