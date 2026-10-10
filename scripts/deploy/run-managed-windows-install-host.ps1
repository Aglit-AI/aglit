param(
  [string]$ConfigPath = '',
  [string]$InstallScriptPath = '',
  [string]$VmName = '',
  [string]$HostSource = '',
  [string]$ChromeExtensionSource = '',
  [string]$ExpectedChromeExtensionVersion = '',
  [string]$RepairPackageSource = '',
  [string]$GuestUser = '',
  [string]$GuestPassword = '',
  [string]$ManagedDeviceId = '',
  [string]$ManagedDeviceName = '',
  [string]$ManagedWorkspaceIds = '',
  [string]$EmailTaskTriggersEnabled = '0',
  [string]$ManagedDevicePrivateKeyBase64 = '',
  [string]$ManagedDeviceAccountsBase64 = '',
  [string]$CodexProxyWrapperPs1Base64 = '',
  [string]$CodexSignedProxyJsBase64 = '',
  [string]$StdoutPath = '',
  [string]$StderrPath = '',
  [string]$ExitCodePath = '',
  [int]$InstallTimeoutSeconds = 0,
  [int]$GuestHealthWaitSeconds = 0,
  [switch]$UnpackedRuntimeOnly,
  [switch]$FullAppBundle,
  [string]$FullAppReceiptSha256 = '',
  [switch]$AllowDisruptiveCutover
)

$ErrorActionPreference = 'Stop'

$useUnpackedRuntimeOnly = [bool]$UnpackedRuntimeOnly
$useFullAppBundle = [bool]$FullAppBundle
$useDisruptiveCutover = [bool]$AllowDisruptiveCutover
if (-not [string]::IsNullOrWhiteSpace($ConfigPath)) {
  $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
  $InstallScriptPath = [string]$config.installScriptPath
  $VmName = [string]$config.vmName
  $HostSource = [string]$config.hostSource
  $ChromeExtensionSource = [string]$config.chromeExtensionSource
  $ExpectedChromeExtensionVersion = [string]$config.expectedChromeExtensionVersion
  $RepairPackageSource = [string]$config.repairPackageSource
  $GuestUser = [string]$config.guestUser
  $GuestPassword = [string]$config.guestPassword
  $ManagedDeviceId = [string]$config.managedDeviceId
  $ManagedDeviceName = [string]$config.managedDeviceName
  $ManagedWorkspaceIds = [string]$config.managedWorkspaceIds
  $EmailTaskTriggersEnabled = [string]$config.emailTaskTriggersEnabled
  $ManagedDevicePrivateKeyBase64 = [string]$config.managedDevicePrivateKeyBase64
  $ManagedDeviceAccountsBase64 = [string]$config.managedDeviceAccountsBase64
  $CodexProxyWrapperPs1Base64 = [string]$config.codexProxyWrapperPs1Base64
  $CodexSignedProxyJsBase64 = [string]$config.codexSignedProxyJsBase64
  $StdoutPath = [string]$config.stdoutPath
  $StderrPath = [string]$config.stderrPath
  $ExitCodePath = [string]$config.exitCodePath
  $InstallTimeoutSeconds = [int]$config.installTimeoutSeconds
  $GuestHealthWaitSeconds = [int]$config.guestHealthWaitSeconds
  $useUnpackedRuntimeOnly = [bool]$config.unpackedRuntimeOnly
  if ($config.PSObject.Properties['fullAppBundle'] -and $config.fullAppBundle -isnot [bool]) {
    throw 'fullAppBundle must be a boolean.'
  }
  $useFullAppBundle = $config.fullAppBundle -is [bool] -and $config.fullAppBundle
  $FullAppReceiptSha256 = [string]$config.fullAppReceiptSha256
  $useDisruptiveCutover = [bool]$config.allowDisruptiveCutover
}

if ($useFullAppBundle -and ($useUnpackedRuntimeOnly -or $RepairPackageSource -or
    $FullAppReceiptSha256 -cnotmatch '^[a-f0-9]{64}$')) {
  throw 'FullAppBundle requires its exact receipt hash, no runtime-only mode and no repair payload.'
}

$requiredValues = @{
  InstallScriptPath = $InstallScriptPath
  VmName = $VmName
  HostSource = $HostSource
  ChromeExtensionSource = $ChromeExtensionSource
  ExpectedChromeExtensionVersion = $ExpectedChromeExtensionVersion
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
  5400
}
$effectiveGuestHealthWaitSeconds = if ($GuestHealthWaitSeconds -gt 0) { $GuestHealthWaitSeconds } else { 60 }
if ($effectiveGuestHealthWaitSeconds -lt 5 -or $effectiveGuestHealthWaitSeconds -gt 900) {
  throw 'GuestHealthWaitSeconds must be between 5 and 900.'
}
$guestInstallBudgetSeconds = [Math]::Max(3600, 45 + (2 * $effectiveGuestHealthWaitSeconds) + 1200)
$minimumInstallTimeoutSeconds = 900 + $guestInstallBudgetSeconds + 300
if ($effectiveInstallTimeoutSeconds -lt $minimumInstallTimeoutSeconds) {
  throw "InstallTimeoutSeconds must be at least $minimumInstallTimeoutSeconds to cover preparation, both readiness windows, and rollback."
}

$script:HostRunnerStartedAt = Get-Date

function Write-HostRunnerTiming {
  param(
    [string]$Name,
    [datetime]$StartedAt,
    [string]$Details = ''
  )

  $endedAt = Get-Date
  $elapsedMs = [int][Math]::Round(($endedAt - $StartedAt).TotalMilliseconds)
  $totalMs = [int][Math]::Round(($endedAt - $script:HostRunnerStartedAt).TotalMilliseconds)
  $line = "[timing] scope=windows-host-runner name=$Name elapsedMs=$elapsedMs totalMs=$totalMs"
  if (-not [string]::IsNullOrWhiteSpace($Details)) {
    $line += " details=$Details"
  }
  Add-Content -LiteralPath $StdoutPath -Value $line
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

function Test-ManagedInstallResultSucceeded {
  param(
    [object]$Result
  )

  if ($null -eq $Result) {
    return $false
  }

  $status = [string]$Result.status
  $appExe = [string]$Result.appExe
  $healthReadyValue = $Result.healthReady
  $healthReady = $false
  if ($healthReadyValue -is [bool]) {
    $healthReady = $healthReadyValue
  } elseif ($null -ne $healthReadyValue -and [string]$healthReadyValue -ieq 'true') {
    $healthReady = $true
  }
  if ($Result.mode -eq 'generation-promotion') {
    # The guest installer verifies exact active generation and unchanged supervisor PID.
    return ($status -eq 'ok' -and $healthReady -eq $true -and
      -not [string]::IsNullOrWhiteSpace($appExe) -and
      -not [string]::IsNullOrWhiteSpace([string]$Result.generationId) -and
      [int]$Result.supervisorPid -gt 0)
  }
  $startupGates = $Result.startupGates
  $interactiveSessionReady = $false
  $runtimePortsReady = $false
  $temporaryRecoveryTaskAbsent = $false
  $durableStartupTaskRunning = $false
  if ($null -ne $startupGates) {
    if ($startupGates.interactiveSessionReady -is [bool]) {
      $interactiveSessionReady = $startupGates.interactiveSessionReady
    } elseif ($null -ne $startupGates.interactiveSessionReady -and [string]$startupGates.interactiveSessionReady -ieq 'true') {
      $interactiveSessionReady = $true
    }
    if ($startupGates.runtimePortsReady -is [bool]) {
      $runtimePortsReady = $startupGates.runtimePortsReady
    } elseif ($null -ne $startupGates.runtimePortsReady -and [string]$startupGates.runtimePortsReady -ieq 'true') {
      $runtimePortsReady = $true
    }
    if ($startupGates.temporaryRecoveryTaskAbsent -is [bool]) {
      $temporaryRecoveryTaskAbsent = $startupGates.temporaryRecoveryTaskAbsent
    } elseif ($null -ne $startupGates.temporaryRecoveryTaskAbsent -and [string]$startupGates.temporaryRecoveryTaskAbsent -ieq 'true') {
      $temporaryRecoveryTaskAbsent = $true
    }
    if ($startupGates.durableStartupTaskRunning -is [bool]) {
      $durableStartupTaskRunning = $startupGates.durableStartupTaskRunning
    } elseif ($null -ne $startupGates.durableStartupTaskRunning -and [string]$startupGates.durableStartupTaskRunning -ieq 'true') {
      $durableStartupTaskRunning = $true
    }
  }

  return (
    $status -eq 'ok' -and
    $healthReady -eq $true -and
    -not [string]::IsNullOrWhiteSpace($appExe) -and
    $interactiveSessionReady -eq $true -and
    $runtimePortsReady -eq $true -and
    $temporaryRecoveryTaskAbsent -eq $true -and
    $durableStartupTaskRunning -eq $true
  )
}

function Stop-TimedOutGuestManagedInstaller {
  param(
    [string]$TargetVmName,
    [string]$TargetGuestUser,
    [string]$TargetGuestPassword,
    [datetime]$StartedAt,
    [string]$InstallerScriptPath
  )

  if ([string]::IsNullOrWhiteSpace($InstallerScriptPath) -or
      $InstallerScriptPath -notmatch '\\ManagedStaging\\[^\\]+\.install-payload\.json\.installer\.ps1$') {
    return @()
  }
  $securePassword = ConvertTo-SecureString $TargetGuestPassword -AsPlainText -Force
  $credential = New-Object System.Management.Automation.PSCredential($TargetGuestUser, $securePassword)
  $earliestUtc = $StartedAt.AddMinutes(-2).ToUniversalTime().ToString('o')
  $stoppedPids = @(
    Invoke-Command -VMName $TargetVmName -Credential $credential -ScriptBlock {
      param([string]$EarliestUtc, [string]$OwnedInstallerPath)

      $earliest = [datetime]::Parse(
        $EarliestUtc,
        [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind
      ).ToUniversalTime()
      Get-CimInstance Win32_Process -ErrorAction Stop |
        Where-Object {
          $_.Name -in @('powershell.exe', 'pwsh.exe') -and
          $_.CreationDate.ToUniversalTime() -ge $earliest -and
          ([string]$_.CommandLine).IndexOf($OwnedInstallerPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
        } |
        ForEach-Object {
          & taskkill.exe /PID $_.ProcessId /T /F 2>$null | Out-Null
          if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue)) {
            throw "Unable to stop timed-out managed installer process tree pid=$($_.ProcessId)"
          }
          $_.ProcessId
        }
    } -ArgumentList $earliestUtc, $InstallerScriptPath -ErrorAction Stop
  )
  return $stoppedPids
}

$argList = @(
  '-ExecutionPolicy', 'Bypass',
  '-NoProfile',
  '-File', $InstallScriptPath,
  '-VmName', $VmName,
  '-HostSource', $HostSource,
  '-ChromeExtensionSource', $ChromeExtensionSource,
  '-ExpectedChromeExtensionVersion', $ExpectedChromeExtensionVersion,
  '-GuestUser', $GuestUser,
  '-GuestPassword', $GuestPassword
)
if (-not [string]::IsNullOrWhiteSpace($RepairPackageSource) -and (Test-Path -LiteralPath $RepairPackageSource)) {
  $argList += @('-RepairPackageSource', $RepairPackageSource)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceId)) {
  $argList += @('-ManagedDeviceId', $ManagedDeviceId)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceName)) {
  $argList += @('-ManagedDeviceName', $ManagedDeviceName)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedWorkspaceIds)) {
  $argList += @('-ManagedWorkspaceIds', $ManagedWorkspaceIds)
}
$argList += @('-EmailTaskTriggersEnabled', $EmailTaskTriggersEnabled)
if (-not [string]::IsNullOrWhiteSpace($ManagedDevicePrivateKeyBase64)) {
  $argList += @('-ManagedDevicePrivateKeyBase64', $ManagedDevicePrivateKeyBase64)
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceAccountsBase64)) {
  $argList += @('-ManagedDeviceAccountsBase64', $ManagedDeviceAccountsBase64)
}
if (
  (-not [string]::IsNullOrWhiteSpace($ConfigPath)) -and
  (
    -not [string]::IsNullOrWhiteSpace($CodexProxyWrapperPs1Base64) -or
    -not [string]::IsNullOrWhiteSpace($CodexSignedProxyJsBase64)
  )
) {
  $argList += @('-CodexSetupConfigPath', $ConfigPath)
} else {
  if (-not [string]::IsNullOrWhiteSpace($CodexProxyWrapperPs1Base64)) {
    $argList += @('-CodexProxyWrapperPs1Base64', $CodexProxyWrapperPs1Base64)
  }
  if (-not [string]::IsNullOrWhiteSpace($CodexSignedProxyJsBase64)) {
    $argList += @('-CodexSignedProxyJsBase64', $CodexSignedProxyJsBase64)
  }
}
if ($useFullAppBundle) { $argList += @('-FullAppBundle','-FullAppReceiptSha256',$FullAppReceiptSha256) }
if ($useDisruptiveCutover) { $argList += '-AllowDisruptiveCutover' }
if ($useUnpackedRuntimeOnly) {
  $argList += '-UnpackedRuntimeOnly'
}
if ($GuestHealthWaitSeconds -gt 0) {
  $argList += @('-GuestHealthWaitSeconds', [string]$GuestHealthWaitSeconds)
}
$argumentLine = ($argList | ForEach-Object { Format-PowerShellArgument -Value ([string]$_) }) -join ' '

$exitCode = 0
$recoveryRoot = Join-Path $env:USERPROFILE '.aglit-vm-recovery'
$recoveryLock = Join-Path $recoveryRoot 'operation.lock'
$recoveryLockOwned = $false
try {
  [System.IO.Directory]::CreateDirectory($recoveryRoot) | Out-Null
  # New-Item fails if either the minute poller or another deployment owns it.
  New-Item -ItemType Directory -Path $recoveryLock -ErrorAction Stop | Out-Null
  $recoveryLockOwned = $true
  $startedAt = Get-Date
  "[host-runner] startedAt=$($startedAt.ToString('o')) timeoutSeconds=$effectiveInstallTimeoutSeconds" | Out-File -LiteralPath $StdoutPath -Encoding UTF8
  $installStartedAt = Get-Date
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
  Write-HostRunnerTiming -Name 'install-script-process' -StartedAt $installStartedAt -Details "exitCode=$exitCode"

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
    $hasSuccessfulResult = $false
    $jsonStart = $stdoutRaw.IndexOf('{')
    $jsonEnd = $stdoutRaw.LastIndexOf('}')
    if ($jsonStart -ge 0 -and $jsonEnd -gt $jsonStart) {
      try {
        $parsedResult = $stdoutRaw.Substring($jsonStart, $jsonEnd - $jsonStart + 1) | ConvertFrom-Json -ErrorAction Stop
        $hasSuccessfulResult = Test-ManagedInstallResultSucceeded -Result $parsedResult
      } catch {
        $hasSuccessfulResult = $false
      }
    }
    if (-not $hasSuccessfulResult) {
      Add-Content -LiteralPath $StderrPath -Value '[host-runner] install process exited 0 without verified generation promotion or complete bootstrap readiness evidence'
      $exitCode = 1
    } elseif ($stderrRaw -match '(?im)(^|\\b)(NativeCommandError|Error opening archive|Failed to extract managed runtime archive|Guest file copy verification failed)') {
      Add-Content -LiteralPath $StderrPath -Value '[host-runner] install process exited 0 but stderr contains a fatal install error'
      $exitCode = 1
    }
  }
  if ($exitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($ManagedDeviceId)) {
    try {
      $node = (Get-Command node.exe -ErrorAction Stop).Source
      $recoveryInstaller = Join-Path $PSScriptRoot 'install-managed-vm-recovery.cjs'
      $recoveryInput = @{
        apiOrigin = 'https://console.aglit.ai/'
        hypervisor = (Get-Command powershell.exe -ErrorAction Stop).Source
        guestTargets = @(@{ deviceId = $ManagedDeviceId; vmName = $VmName; deviceIdentity = @{ privateKeyBase64 = $ManagedDevicePrivateKeyBase64 } })
      } | ConvertTo-Json -Depth 5 -Compress
      # Existing enrolled key goes through stdin; never a recovery command argument.
      $recoveryInput | & $node $recoveryInstaller | Add-Content -LiteralPath $StdoutPath
      if ($LASTEXITCODE -ne 0) { throw 'Host VM recovery provisioning failed' }
    } catch {
      # The guest result above already proves the release. Restart-only host
      # recovery is follow-up maintenance and must not turn it into a failed install.
      $warning = 'Host VM recovery provisioning deferred after verified guest install: ' + $_.Exception.Message
      Write-Warning $warning
      Add-Content -LiteralPath $StdoutPath -Value ('[host-runner] ' + $warning)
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

# A killed host PowerShell can report zero without successful install evidence.
# Decide failure first, then reap only the exact guest installer started by this run.
if ($exitCode -ne 0 -and $null -ne $installStartedAt) {
  try {
    $ownedScript = $null
    if (Test-Path -LiteralPath $StdoutPath) {
      foreach ($line in Get-Content -LiteralPath $StdoutPath) {
        if ($line -match '^\[guest-installer\] script=(.+)$') { $ownedScript = $Matches[1].Trim() }
      }
    }
    $stoppedGuestInstallers = @(Stop-TimedOutGuestManagedInstaller `
      -TargetVmName $VmName `
      -TargetGuestUser $GuestUser `
      -TargetGuestPassword $GuestPassword `
      -StartedAt $installStartedAt `
      -InstallerScriptPath $ownedScript)
    Add-Content -LiteralPath $StderrPath -Value "[host-runner] stopped failed guest managed installer trees count=$($stoppedGuestInstallers.Count)"
  } catch {
    Add-Content -LiteralPath $StderrPath -Value "[host-runner] failed to stop owned guest managed installer: $($_.Exception.Message)"
  }
}

if ($recoveryLockOwned) { Remove-Item -LiteralPath $recoveryLock -ErrorAction Stop }
Set-Content -LiteralPath $ExitCodePath -Value ([string]$exitCode) -NoNewline
exit $exitCode
