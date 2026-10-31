param(
  [string]$VmName,
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [switch]$DevelopmentToolchainOnly,
  [switch]$InstallCandidateDependencies,
  [string]$RuntimeUserHome = 'C:\Users\User',
  [string]$NodeInstallerScriptPath = '',
  [string]$PnpmVersion = '11.3.0',
  [string]$CandidateSourceBundlePath = '',
  [string]$CandidateSourcePatchPath = '',
  [string]$CandidateSourceFollowupArchivePath = '',
  [switch]$StartCandidateApi,
  [switch]$VerifyCandidateApi,
  [switch]$RestartCandidateApi,
  [switch]$StartCandidateModelProxy,
  [string]$GitHubPrivateKeyPath = '',
  [string]$GitHubKnownHostsPath = '',
  [int]$CandidateManagerForwardPort = 0,
  [string]$CandidateDeviceId = '',
  [string]$ManagedModelDeviceId = '',
  [string]$CandidatePublicApiUrl = '',
  [string]$CandidateNewSourceArchivePath = '',
  [string]$ExpectedCandidateCommit = '',
  [switch]$MemoryPlanOnly,
  [int]$TargetDiskSizeGb = 200,
  [int]$TargetDisplayWidth = 1440,
  [int]$TargetDisplayHeight = 900,
  [switch]$StageManagedVBoxEmployeeRestore,
  [switch]$ManagedVBoxEmployeeRestore,
  [switch]$ManagedVBoxEmployeePrepare,
  [string]$PrepareOperationId = '',
  [string]$PrepareRequestSha256 = '',
  [string]$RestoreOperationId = '',
  [string]$RestoreRequestSha256 = '',
  [string]$ExpectedHostSourceCommit = '',
  [string]$ExpectedHostExecutableSha256 = '',
  [string]$ExpectedHostAsarSha256 = '',
  [string]$ExpectedHostEntrySha256 = '',
  [string]$ExpectedHostAssetsSha256 = '',
  [switch]$AllowUnsignedManagedHost
)

$ErrorActionPreference = 'Stop'
if(@($args).Count){throw 'Unknown managed Windows bootstrap arguments'}

# Preparation is a distinct, capability-gated installed Host operation. An old
# binary must fail before launch, never interpret the unknown flag as normal UI.
$prepareArguments=@('ManagedVBoxEmployeePrepare','PrepareOperationId','PrepareRequestSha256','ExpectedHostSourceCommit','ExpectedHostExecutableSha256','ExpectedHostAsarSha256','ExpectedHostEntrySha256','ExpectedHostAssetsSha256','AllowUnsignedManagedHost')
if($ManagedVBoxEmployeePrepare){
 foreach($name in $PSBoundParameters.Keys){if($name -cnotin $prepareArguments){throw 'Managed VBox preparation cannot be combined with restoration or legacy bootstrap arguments'}}
 if($PrepareOperationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or $PrepareRequestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $ExpectedHostAssetsSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact protected preparation selector and reviewed Host capability digest required'}
 . (Join-Path $PSScriptRoot 'managed-windows-employee-restore-source.ps1')
 $hostAssets=$null;$child=$null;$childStarted=$false
 try{
  $hostAssets=Assert-ManagedEmployeeHostAssets $ExpectedHostSourceCommit $ExpectedHostExecutableSha256 $ExpectedHostAsarSha256 $ExpectedHostEntrySha256 ([bool]$AllowUnsignedManagedHost) 'prepare' $ExpectedHostAssetsSha256
  Assert-ManagedEmployeeNeed ($hostAssets.prepareSelectorVersion -eq 1)
  $op=Join-Path (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\employee-prepares') $PrepareOperationId
  $planFile=Join-Path $op 'plan.json';$planLease=[AglitEmployeeRestoreCustody+SourceFile]::new($planFile,$hostAssets.sid,16384);$hostAssets.holds.Add($planLease)
  Assert-ManagedEmployeeNeed ($planLease.proof.sha256 -ceq $PrepareRequestSha256)
  $plan=Read-ManagedEmployeeJson $planFile $hostAssets.sid 3 $PrepareRequestSha256
  Assert-ManagedEmployeeClosed $plan 'deviceId,hostBinding,image,kind,operationId,originalHostDns,originalVmId,originalVmName,publicKeyFingerprint,registrySha256,retiredEnrollmentSha256,runtimeSid,version'
  Assert-ManagedEmployeeClosed $plan.image 'bytes,sha256'
  Assert-ManagedEmployeeNeed (($plan.version -is [int] -or $plan.version -is [long]) -and $plan.version -eq 1 -and $plan.kind -ceq 'aglit-managed-windows-employee-prepare-plan-v1' -and $plan.operationId -ceq $PrepareOperationId -and $plan.runtimeSid -ceq $hostAssets.sid)
  foreach($name in @('kind','operationId','deviceId','hostBinding','runtimeSid','originalHostDns','originalVmId','originalVmName','retiredEnrollmentSha256','registrySha256','publicKeyFingerprint')){Assert-ManagedEmployeeNeed ($plan.$name -is [string])}
  Assert-ManagedEmployeeNeed ($plan.deviceId -cmatch '^[a-f0-9]{16}$' -and $plan.hostBinding -cmatch '^customer-windows:[a-f0-9]{64}$' -and $plan.runtimeSid.Length -le 128 -and $plan.runtimeSid -cmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -and $plan.originalHostDns.Length -le 253 -and $plan.originalHostDns -cmatch '^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$' -and $plan.originalVmId -cmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -and $plan.originalVmName -cmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$')
  foreach($value in @($plan.retiredEnrollmentSha256,$plan.registrySha256,$plan.publicKeyFingerprint,$plan.image.sha256)){Assert-ManagedEmployeeNeed ($value -is [string] -and $value -cmatch '^[a-f0-9]{64}$')}
  Assert-ManagedEmployeeNeed (($plan.image.bytes -is [int] -or $plan.image.bytes -is [long]) -and $plan.image.bytes -ge 1073741824 -and $plan.image.bytes -le 17179869184)
  # This only reads an acknowledgment already written after real human
  # confirmation. Preparation never manufactures licensing consent.
  $ackFile=Join-Path $op 'windows-license-acknowledgment.json';$ackLease=[AglitEmployeeRestoreCustody+SourceFile]::new($ackFile,$hostAssets.sid,16384);$hostAssets.holds.Add($ackLease)
  $ack=Read-ManagedEmployeeJson $ackFile $hostAssets.sid 3
  Assert-ManagedEmployeeClosed $ack 'imageSha256,kind,operationId,version,windowsLicenseConfirmed'
  foreach($value in @($ack.kind,$ack.operationId,$ack.imageSha256)){Assert-ManagedEmployeeNeed ($value -is [string])}
  Assert-ManagedEmployeeNeed (($ack.version -is [int] -or $ack.version -is [long]) -and $ack.version -eq 1 -and $ack.kind -ceq 'aglit-managed-windows-employee-windows-license-acknowledgment-v1' -and $ack.operationId -ceq $PrepareOperationId -and $ack.imageSha256 -ceq $plan.image.sha256 -and $ack.windowsLicenseConfirmed -is [bool] -and $ack.windowsLicenseConfirmed)
  $target=Split-Path -Parent $hostAssets.exe
  if(@(Get-CimInstance Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop|Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase) -or !$_.ExecutablePath -and $_.Name -ceq 'Aglit AI.exe'}).Count){throw 'Existing or unobservable installed Host must remain preserved; preparation requires a new exclusive native owner'}
  foreach($lease in $hostAssets.holds){$lease.Current()}
  $selector=[ordered]@{version=1;kind='aglit-managed-windows-employee-prepare-selector-v1';operationId=$PrepareOperationId;requestSha256=$PrepareRequestSha256}
  $encoded=[Convert]::ToBase64String([Text.UTF8Encoding]::new($false).GetBytes(($selector|ConvertTo-Json -Compress))).TrimEnd('=').Replace('+','-').Replace('/','_')
  if(-not ('AglitManagedPreparationOutput' -as [type])){
   Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Threading.Tasks;
public static class AglitManagedPreparationOutput {
 public static async Task<string> Read(StreamReader source,int maximum){var value=new StringBuilder();var buffer=new char[4096];int count;while((count=await source.ReadAsync(buffer,0,buffer.Length))>0){if(value.Length+count>maximum)throw new InvalidOperationException("Bounded native preparation result required");value.Append(buffer,0,count);}return value.ToString();}
}
'@
  }
  $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$hostAssets.exe;$start.Arguments='--aglit-managed-windows-employee-prepare='+$encoded;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
  $child=[Diagnostics.Process]::new();$child.StartInfo=$start
  if(!$child.Start()){throw 'Installed supported native preparation owner could not start'}
  $childStarted=$true
  $output=[AglitManagedPreparationOutput]::Read($child.StandardOutput,1048576);$errors=[AglitManagedPreparationOutput]::Read($child.StandardError,16384)
  $timedOut=!$child.WaitForExit(3600000)
  if($timedOut){
   # Retain the immutable files until that exact child naturally closes. Do not
   # kill a still-installing guest, release custody early or launch a retry.
   [Console]::Error.WriteLine('Original preparation exceeds its observation window; awaiting native owner closure without retry or termination')
   $child.WaitForExit()
  }
  if($timedOut -or $child.ExitCode -ne 0 -or !$output.Wait(2000) -or !$errors.Wait(2000)){throw 'Original native preparation failed or remains unresolved; preserve its exact operation'}
  foreach($lease in $hostAssets.holds){$lease.Current()}
  $raw=$output.GetAwaiter().GetResult();[AglitEmployeeRestoreCustody]::UniqueObjectKeys($raw);$observed=$raw|ConvertFrom-Json
  Assert-ManagedEmployeeClosed $observed 'deviceId,enrollment,kind,operationId,originalVmId,version'
  foreach($value in @($observed.kind,$observed.operationId,$observed.deviceId,$observed.originalVmId)){Assert-ManagedEmployeeNeed ($value -is [string])}
  Assert-ManagedEmployeeClosed $observed.enrollment 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'
  Assert-ManagedEmployeeNeed (($observed.version -is [int] -or $observed.version -is [long]) -and $observed.version -eq 1 -and $observed.kind -ceq 'aglit-managed-windows-employee-prepare-observed-v1' -and $observed.operationId -ceq $PrepareOperationId -and $observed.deviceId -ceq $plan.deviceId -and $observed.originalVmId -ceq $plan.originalVmId)
  $owner=$observed.enrollment;foreach($property in $owner.PSObject.Properties){Assert-ManagedEmployeeNeed ($property.Value -is [string])}
  $v4='^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
  Assert-ManagedEmployeeNeed ($owner.kind -ceq 'customer-windows-local-guest-owner-v1' -and $owner.hostBinding -ceq $plan.hostBinding -and $owner.vmId -ceq ('aglit-'+$owner.guestHardwareId) -and $owner.guestHardwareId -cmatch $v4 -and $owner.guestHardwareId -cne $plan.originalVmId -and $owner.installationId -cmatch $v4 -and $owner.enrollmentRevision -cmatch $v4 -and $owner.guestSid.Length -le 128 -and $owner.guestSid -cmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$')
  [Console]::Write($raw)
 }finally{
  if($childStarted -and !$child.HasExited){[Console]::Error.WriteLine('Original native preparation still owns its operation; retaining custody until its natural exit');$child.WaitForExit()}
  if($child){$child.Dispose()};if($hostAssets){foreach($lease in $hostAssets.holds){$lease.Dispose()}}
 }
 return
}
if(@($PSBoundParameters.Keys|Where-Object {$_ -cin @('PrepareOperationId','PrepareRequestSha256','ExpectedHostAssetsSha256')}).Count){throw 'Preparation arguments require their explicit native preparation mode'}

# This mode exits before credential construction, Hyper-V discovery, memory/disk
# changes or any legacy development bootstrap. It never launches an old Host as
# a fallback when that binary does not implement the closed native operation.
$restoreArguments=@('StageManagedVBoxEmployeeRestore','ManagedVBoxEmployeeRestore','RestoreOperationId','RestoreRequestSha256','ExpectedHostSourceCommit','ExpectedHostExecutableSha256','ExpectedHostAsarSha256','ExpectedHostEntrySha256','AllowUnsignedManagedHost')
if($StageManagedVBoxEmployeeRestore -or $ManagedVBoxEmployeeRestore){
 if($StageManagedVBoxEmployeeRestore -and $ManagedVBoxEmployeeRestore){throw 'Choose one original employee restoration operation'}
 foreach($name in $PSBoundParameters.Keys){if($name -cnotin $restoreArguments){throw 'Managed VBox restoration cannot be combined with legacy bootstrap arguments'}}
 if(!$RestoreOperationId -or $StageManagedVBoxEmployeeRestore -and $RestoreRequestSha256 -or $ManagedVBoxEmployeeRestore -and $RestoreRequestSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact protected original employee restore selector required'}
 . (Join-Path $PSScriptRoot 'managed-windows-employee-restore-source.ps1')
 $hostAssets=Assert-ManagedEmployeeHostAssets $ExpectedHostSourceCommit $ExpectedHostExecutableSha256 $ExpectedHostAsarSha256 $ExpectedHostEntrySha256 ([bool]$AllowUnsignedManagedHost)
 if($StageManagedVBoxEmployeeRestore){Stage-ManagedWindowsEmployeeRestore $RestoreOperationId $hostAssets|ConvertTo-Json -Depth 8 -Compress;return}
 $op=Get-ManagedEmployeeOperation $RestoreOperationId
 $plan=Read-ManagedEmployeeJson (Join-Path $op 'plan.json') $hostAssets.sid 3 $RestoreRequestSha256
 Assert-ManagedEmployeeNeed ($plan.operationId -ceq $RestoreOperationId -and $plan.binding.runtimeSid -ceq $hostAssets.sid)
 $selector=[ordered]@{version=1;kind='aglit-managed-windows-employee-restore-selector-v1';operationId=$RestoreOperationId;requestSha256=$RestoreRequestSha256}
 $encoded=[Convert]::ToBase64String([Text.UTF8Encoding]::new($false).GetBytes(($selector|ConvertTo-Json -Compress))).TrimEnd('=').Replace('+','-').Replace('/','_')
 $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$hostAssets.exe;$start.Arguments='--aglit-managed-windows-employee-restore='+$encoded;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $child=[Diagnostics.Process]::new();$child.StartInfo=$start
 try{
  if(!$child.Start()){throw 'Installed supported native restoration owner could not start'}
  $output=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.ReadToEndAsync()
  if(!$child.WaitForExit(14400000)){throw 'Original restoration outcome remains unresolved; preserve its operation and native owner'}
  if($child.ExitCode -ne 0 -or !$output.Wait(2000) -or !$errors.Wait(2000) -or $output.Result.Length -gt 1048576){throw 'Original native restoration failed or remains unresolved; preserve its exact operation'}
  [Console]::Write($output.Result)
 }finally{if($child.HasExited){$child.Dispose()}}
 return
}
if(@($PSBoundParameters.Keys|Where-Object {$_ -cin $restoreArguments}).Count){throw 'Managed VBox restoration arguments require their explicit mode'}
if(!$VmName){throw 'VmName is required for the existing Hyper-V bootstrap'}

function Assert-DurableModelGateway {
  param([string]$GatewayUrl)
  $gateway = $null
  if (-not [Uri]::TryCreate($GatewayUrl, [UriKind]::Absolute, [ref]$gateway) -or
      $gateway.Scheme -ne 'https' -or $gateway.HostNameType -ne [UriHostNameType]::Dns -or
      $gateway.Host -notmatch '\.' -or $gateway.Host.TrimEnd('.') -match '\.(localhost|local|internal|test|invalid|dev|trycloudflare\.com)$' -or
      $gateway.Port -ne 443 -or $gateway.UserInfo -or $gateway.AbsolutePath -ne '/' -or
      $gateway.Query -or $gateway.Fragment) {
    throw 'Managed model signer requires an explicit durable HTTPS gateway; temporary candidate tunnels cannot serve existing chats.'
  }
}

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  $securePassword = ConvertTo-SecureString $Password -AsPlainText -Force
  return [pscredential]::new($User, $securePassword)
}

function Get-GuestCredentialCandidates {
  param(
    [string]$PreferredUser,
    [string]$Password,
    [string[]]$DomainPrefixes = @()
  )

  $candidates = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  $baseUsers = @($PreferredUser, 'Aglit VM', 'User', 'aglit') |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
  $candidateUsers = New-Object System.Collections.Generic.List[string]
  foreach ($user in $baseUsers) {
    $candidateUsers.Add($user) | Out-Null
    if ($user -notmatch '\\') {
      foreach ($domainPrefix in $DomainPrefixes) {
        if ([string]::IsNullOrWhiteSpace($domainPrefix)) {
          continue
        }
        $candidateUsers.Add("$domainPrefix\$user") | Out-Null
      }
    }
  }

  foreach ($user in $candidateUsers) {
    $normalized = $user.ToLowerInvariant()
    if ($seen.ContainsKey($normalized)) {
      continue
    }
    $seen[$normalized] = $true
    $candidates.Add([pscustomobject]@{
      User = $user
      Credential = New-GuestCredential -User $user -Password $Password
    }) | Out-Null
  }

  return $candidates
}

function Invoke-GuestCommandWithRetry {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [scriptblock]$ScriptBlock,
    [object[]]$ArgumentList = @(),
    [int]$MaxAttempts = 5
  )

  $lastError = $null
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      $invokeArgs = @{
        VMName = $VmName
        Credential = $Credential
        ScriptBlock = $ScriptBlock
        ErrorAction = 'Stop'
      }
      if ($ArgumentList.Count -gt 0) {
        $invokeArgs.ArgumentList = $ArgumentList
      }
      return Invoke-Command @invokeArgs
    } catch {
      $lastError = $_
      if ($attempt -ge $MaxAttempts) {
        break
      }
      Start-Sleep -Seconds ([Math]::Min(8, $attempt * 2))
    }
  }

  throw $lastError
}

function Resolve-WorkingGuestCredential {
  param(
    [string]$VmName,
    [object[]]$Candidates
  )

  $errors = New-Object System.Collections.Generic.List[string]
  foreach ($candidate in $Candidates) {
    try {
      Invoke-GuestCommandWithRetry -VmName $VmName -Credential $candidate.Credential -ScriptBlock { $env:USERNAME } -MaxAttempts 1 | Out-Null
      return $candidate
    } catch {
      $errors.Add(("{0}: {1}" -f $candidate.User, $_.Exception.Message)) | Out-Null
    }
  }

  throw "Unable to establish PowerShell Direct session with any guest credential candidate. $($errors -join ' | ')"
}

function Ensure-ManagedWindowsVmDiskSize {
  param(
    [string]$VmName,
    [int]$TargetSizeGb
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
  Write-Output ("[windows-bootstrap] disk path={0} size={1} target={2}" -f $disk.Path, $vhd.Size, $targetBytes)
  if ([int64]$vhd.Size -ge $targetBytes) {
    return
  }

  $vm = Get-VM -Name $VmName -ErrorAction Stop
  $wasRunning = $vm.State -eq 'Running'
  if ($wasRunning) {
    Write-Output "[windows-bootstrap] stopping VM before disk resize"
    Stop-VM -Name $VmName -Force -TurnOff -ErrorAction Stop
  }

  Write-Output ("[windows-bootstrap] resizing VM disk to {0}GB" -f $TargetSizeGb)
  Resize-VHD -Path $disk.Path -SizeBytes $targetBytes -ErrorAction Stop

  if ($wasRunning) {
    Write-Output "[windows-bootstrap] restarting VM after disk resize"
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

function Ensure-ManagedWindowsVmRunning {
  param(
    [string]$VmName,
    [int]$TimeoutSeconds = 300
  )

  $vm = Get-VM -Name $VmName -ErrorAction Stop
  if ($vm.State -ne 'Running') {
    Write-Output "[windows-bootstrap] starting VM before PowerShell Direct bootstrap"
    Start-VM -Name $VmName -ErrorAction Stop | Out-Null
  }

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    $heartbeat = Get-VMIntegrationService -VMName $VmName -Name 'Heartbeat' -ErrorAction SilentlyContinue
    if ($heartbeat -and $heartbeat.PrimaryStatusDescription -match 'OK') {
      return
    }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)

  throw "VM $VmName did not become ready for PowerShell Direct bootstrap"
}

function Ensure-ManagedWindowsVmMemory {
  param(
    [string]$VmName,
    [switch]$PlanOnly
  )

  $vm = Get-VM -Name $VmName -ErrorAction Stop
  $memory = Get-VMMemory -VMName $VmName -ErrorAction Stop
  $hostTotal = [int64](Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory
  $hostFree = [int64](Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).FreePhysicalMemory * 1KB
  # Keep room for the physical desktop, capture, and other host applications.
  $hostReserve = [int64][Math]::Max(8GB, [Math]::Ceiling(($hostTotal * 0.20) / 1GB) * 1GB)
  $startup = [int64]$memory.Startup
  $budget = [int64][Math]::Floor(($hostFree + [int64]$vm.MemoryAssigned - $hostReserve) / 1GB) * 1GB
  $maximum = [int64][Math]::Max($startup, $budget)
  $projectedHostFree = $hostFree + [int64]$vm.MemoryAssigned - $maximum
  if ($projectedHostFree -lt 4GB) {
    throw "Host cannot provide VM startup memory while retaining 4GB free: VM=$VmName host-free=$([Math]::Round($hostFree / 1GB, 1))GB"
  }

  $useDynamic = $maximum -ge ($startup + 2GB)
  $alreadyConfigured = if ($useDynamic) {
    $memory.DynamicMemoryEnabled -and
      [int64]$memory.Minimum -eq $startup -and
      [Math]::Abs([int64]$memory.Maximum - $maximum) -le 1GB -and
      [int]$memory.Buffer -eq 75
  } else {
    -not $memory.DynamicMemoryEnabled -and [int64]$memory.Startup -eq $startup
  }
  Write-Output ("[windows-bootstrap] memory host={0:n1}GB free={1:n1}GB reserve={2:n1}GB startup={3:n1}GB max={4:n1}GB dynamic={5}" -f
    ($hostTotal / 1GB), ($hostFree / 1GB), ($hostReserve / 1GB), ($startup / 1GB), ($maximum / 1GB), $useDynamic)
  if ($PlanOnly) { return }
  if ($alreadyConfigured) { return }

  $wasRunning = $vm.State -eq 'Running'
  if ($wasRunning) {
    Write-Output "[windows-bootstrap] shutting down VM to apply memory bounds"
    Stop-VM -Name $VmName -Shutdown -ErrorAction Stop | Out-Null
    $deadline = (Get-Date).AddMinutes(2)
    while ((Get-VM -Name $VmName -ErrorAction Stop).State -ne 'Off' -and (Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 2
    }
    if ((Get-VM -Name $VmName -ErrorAction Stop).State -ne 'Off') {
      throw "VM $VmName did not shut down for memory configuration"
    }
  }

  try {
    if ($useDynamic) {
      Set-VMMemory -VMName $VmName -DynamicMemoryEnabled $true -StartupBytes $startup `
        -MinimumBytes $startup -MaximumBytes $maximum -Buffer 75 -ErrorAction Stop | Out-Null
    } else {
      Set-VMMemory -VMName $VmName -DynamicMemoryEnabled $false -StartupBytes $startup -ErrorAction Stop | Out-Null
    }
  } catch {
    if ($wasRunning -and (Get-VM -Name $VmName -ErrorAction SilentlyContinue).State -eq 'Off') {
      Start-VM -Name $VmName -ErrorAction SilentlyContinue | Out-Null
    }
    throw
  }
}

if ($MemoryPlanOnly) {
  Ensure-ManagedWindowsVmMemory -VmName $VmName -PlanOnly
  return
}

# Both normal and development bootstrap use the same guest-local installer.
$ensureGithubCli = [ScriptBlock]::Create((Get-Content -LiteralPath (Join-Path $PSScriptRoot 'install-managed-github-cli.ps1') -Raw))

if (($InstallCandidateDependencies -or $StartCandidateApi -or $VerifyCandidateApi) -and -not $DevelopmentToolchainOnly) {
  throw 'Candidate dependency setup requires DevelopmentToolchainOnly.'
}
if ($StartCandidateModelProxy -and -not $StartCandidateApi) { throw 'Candidate model proxy setup requires StartCandidateApi.' }
if ($StartCandidateModelProxy) { Assert-DurableModelGateway -GatewayUrl $CandidatePublicApiUrl }
if ($GitHubPrivateKeyPath -or $GitHubKnownHostsPath) {
  if (-not $DevelopmentToolchainOnly -or -not (Test-Path -LiteralPath $GitHubPrivateKeyPath -PathType Leaf) -or -not (Test-Path -LiteralPath $GitHubKnownHostsPath -PathType Leaf)) {
    throw 'GitHub access setup requires development mode, an explicit private key file, and verified GitHub known-host entries.'
  }
}

if ($DevelopmentToolchainOnly) {
  if (-not (Test-Path -LiteralPath $NodeInstallerScriptPath -PathType Leaf)) {
    throw 'Development toolchain setup requires the existing scripts/install/install-node-runtime.js payload.'
  }
  $candidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword -DomainPrefixes @($VmName)
  $access = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $candidates
  $session = New-PSSession -VMName $VmName -Credential $access.Credential
  try {
    Invoke-Command -Session $session -ScriptBlock $ensureGithubCli
    if ($GitHubPrivateKeyPath) {
      $githubStage = Invoke-Command -Session $session -ArgumentList $RuntimeUserHome -ScriptBlock {
        param($runtimeHome)
        if ($env:USERNAME -ine (Split-Path $runtimeHome -Leaf)) {
          throw 'GitHub setup must connect as the runtime user so repository access is verified with the employee identity.'
        }
        $directory = Join-Path $runtimeHome '.ssh'
        New-Item -ItemType Directory -Path $directory -Force | Out-Null
        $stage = Join-Path $directory ('aglit-github-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stage | Out-Null
        $owner = New-Object Security.Principal.NTAccount((Split-Path $runtimeHome -Leaf))
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetOwner($owner)
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($identity in @($owner, (New-Object Security.Principal.SecurityIdentifier('S-1-5-18')), (New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))) {
          $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
        }
        Set-Acl -LiteralPath $stage -AclObject $acl
        $stage
      }
      try {
        Copy-Item -LiteralPath $GitHubPrivateKeyPath -Destination (Join-Path $githubStage 'key') -ToSession $session
        Copy-Item -LiteralPath $GitHubKnownHostsPath -Destination (Join-Path $githubStage 'known_hosts') -ToSession $session
        Invoke-Command -Session $session -ArgumentList $RuntimeUserHome, $githubStage -ScriptBlock {
          param($runtimeHome, $stage)
          $sshRoot = Join-Path $runtimeHome '.ssh'
          $key = Join-Path $sshRoot 'aglit-github'
          $knownHosts = Join-Path $sshRoot 'aglit-github-known-hosts'
          $stagedKey = Join-Path $stage 'key'
          if ((Test-Path -LiteralPath $key) -and (Get-FileHash -LiteralPath $key).Hash -ne (Get-FileHash -LiteralPath $stagedKey).Hash) {
            throw 'An existing GitHub key differs; it has been preserved.'
          }
          $owner = New-Object Security.Principal.NTAccount((Split-Path $runtimeHome -Leaf))
          $acl = New-Object Security.AccessControl.FileSecurity
          $acl.SetOwner($owner)
          $acl.SetAccessRuleProtection($true, $false)
          $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($owner, 'FullControl', 'Allow')))
          # Keep the restrictive file ACL when moving out of the protected stage;
          # copying into .ssh first would briefly inherit a wider destination ACL.
          Set-Acl -LiteralPath $stagedKey -AclObject $acl
          Move-Item -LiteralPath $stagedKey -Destination $key -Force
          Copy-Item -LiteralPath (Join-Path $stage 'known_hosts') -Destination $knownHosts
          $installedAcl = Get-Acl -LiteralPath $key
          if (-not $installedAcl.AreAccessRulesProtected -or @($installedAcl.Access).Count -ne 1 -or $installedAcl.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $owner.Translate([Security.Principal.SecurityIdentifier]).Value) {
            throw 'Installed GitHub key access does not match the runtime-user-only policy.'
          }
          Write-Output 'GitHub SSH repository access verified for the runtime user.'
          Write-Output 'GitHub private key ACL verified: runtime user only, inheritance disabled.'
        }
      } finally {
        Invoke-Command -Session $session -ArgumentList $githubStage -ScriptBlock {
          param($stage)
          Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction Stop
          if (Test-Path -LiteralPath $stage) { throw 'Guest GitHub credential staging cleanup failed.' }
          Write-Output 'Guest GitHub credential staging removed.'
        }
      }
    }
    $candidateBindHost = '127.0.0.1'
    $candidateGateway = ''
    if ($CandidateManagerForwardPort -gt 0) {
      if ($CandidateManagerForwardPort -lt 1024 -or $CandidateManagerForwardPort -gt 65535) { throw 'Invalid candidate manager forward port.' }
      $network = Invoke-Command -Session $session -ScriptBlock {
        $route = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1
        $ip = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex | Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1
        @{ guestIp = $ip.IPAddress; gateway = $route.NextHop }
      }
      if (-not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -EQ $network.gateway)) { throw 'Candidate gateway is not an address on this managed host.' }
      $candidateBindHost = $network.guestIp
      $candidateGateway = $network.gateway
      & netsh.exe interface portproxy add v4tov4 "listenaddress=$candidateGateway" "listenport=$CandidateManagerForwardPort" connectaddress=127.0.0.1 "connectport=$CandidateManagerForwardPort" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'Candidate manager host proxy setup failed.' }
      Remove-NetFirewallRule -Name 'AglitCandidateManagerGateway' -ErrorAction SilentlyContinue
      New-NetFirewallRule -Name 'AglitCandidateManagerGateway' -DisplayName 'Aglit candidate manager gateway' -Direction Inbound -Action Allow -Protocol TCP -LocalAddress $candidateGateway -LocalPort $CandidateManagerForwardPort -RemoteAddress $candidateBindHost | Out-Null
      if (-not $CandidatePublicApiUrl) { $CandidatePublicApiUrl = "http://${candidateGateway}:$CandidateManagerForwardPort" }
    }
    $toolsRoot = Join-Path $RuntimeUserHome 'Tools\AglitDevelopment'
    Invoke-Command -Session $session -ScriptBlock { param($root) New-Item -ItemType Directory -Path $root -Force | Out-Null } -ArgumentList $toolsRoot
    $installerDestination = Join-Path $toolsRoot 'install-node-runtime.js'
    Copy-Item -LiteralPath $NodeInstallerScriptPath -Destination $installerDestination -ToSession $session -Force
    $sourceFiles = @{}
    foreach ($entry in @(
      @{ name = 'bundle'; source = $CandidateSourceBundlePath; target = 'candidate-source.bundle' },
      @{ name = 'patch'; source = $CandidateSourcePatchPath; target = 'candidate-source.patch' },
      @{ name = 'followup'; source = $CandidateSourceFollowupArchivePath; target = 'candidate-source-followup.tar.gz' },
      @{ name = 'newSource'; source = $CandidateNewSourceArchivePath; target = 'candidate-new-source.tar.gz' }
    )) {
      if (-not [string]::IsNullOrWhiteSpace($entry.source)) {
        if (-not (Test-Path -LiteralPath $entry.source -PathType Leaf)) { throw 'Candidate source payload is missing.' }
        $destination = Join-Path $toolsRoot $entry.target
        $guestFileService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction SilentlyContinue
        if ($guestFileService -and $guestFileService.Enabled) {
          Copy-VMFile -VMName $VmName -SourcePath $entry.source -DestinationPath $destination -FileSource Host -CreateFullPath -Force
        } else {
          Copy-Item -LiteralPath $entry.source -Destination $destination -ToSession $session -Force
        }
        $sourceFiles[$entry.name] = @{ path = $destination; sha256 = (Get-FileHash -LiteralPath $entry.source -Algorithm SHA256).Hash }
      }
    }
    Invoke-Command -Session $session -ArgumentList $RuntimeUserHome, $toolsRoot, $installerDestination, $PnpmVersion, $sourceFiles, $ExpectedCandidateCommit, $InstallCandidateDependencies.IsPresent, $StartCandidateApi.IsPresent, $CandidateDeviceId, $CandidatePublicApiUrl, $VerifyCandidateApi.IsPresent, $candidateBindHost, $candidateGateway, $RestartCandidateApi.IsPresent, $StartCandidateModelProxy.IsPresent -ScriptBlock {
      param($runtimeHome, $toolsRoot, $installer, $pnpmVersion, $sourceFiles, $expectedCommit, $installDependencies, $startCandidateApi, $candidateDeviceId, $candidatePublicApiUrl, $verifyCandidateApi, $candidateBindHost, $candidateGateway, $restartCandidateApi, $startCandidateModelProxy)
      $ErrorActionPreference = 'Stop'
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      $resources = Join-Path $runtimeHome 'Apps\Aglit AI Prod\resources'
      $bundledNode = Join-Path $resources 'app.asar.unpacked\dist-electron\runtime\node.exe'
      if (-not (Test-Path -LiteralPath $bundledNode)) { throw 'Installed Windows Node runtime is unavailable.' }
      $env:NODE_ENV = 'development'
      $env:AGLIT_USER_DATA_PATH = Join-Path $runtimeHome 'AppData\Roaming\Aglit AI (Dev)'
      & $bundledNode -e 'process.resourcesPath=process.argv[1];require(process.argv[2]).ensureNodeRuntime().then(ok=>process.exit(ok?0:1))' $resources $installer
      if ($LASTEXITCODE -ne 0) { throw 'Existing Node runtime installer failed.' }
      $node = Join-Path $env:AGLIT_USER_DATA_PATH 'runtime\node.exe'
      $gitRoot = Join-Path $toolsRoot 'git'
      $git = Join-Path $gitRoot 'cmd\git.exe'
      function Invoke-CandidateGit {
        param([string[]]$GitArguments)
        # Windows PowerShell remoting treats native stderr progress as an error
        # under Stop. Preserve diagnostics as text and use Git's exit status.
        $savedPreference = $ErrorActionPreference
        try {
          $ErrorActionPreference = 'Continue'
          $nativeOutput = & $git @GitArguments 2>&1
          $nativeExitCode = $LASTEXITCODE
        } finally { $ErrorActionPreference = $savedPreference }
        $nativeOutput | ForEach-Object { $_.ToString() }
        if ($nativeExitCode -ne 0) {
          $diagnostic = ($nativeOutput | ForEach-Object { $_.ToString() }) -join "`n"
          throw "Candidate Git failed with exit code ${nativeExitCode}: $diagnostic"
        }
      }
      if (-not (Test-Path -LiteralPath $git)) {
        $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest'
        $asset = @($release.assets | Where-Object { $_.name -match '^MinGit-[0-9.]+-64-bit\.zip$' })
        if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:[a-f0-9]{64}$') { throw 'Official MinGit checksum is unavailable.' }
        $archive = Join-Path $toolsRoot 'mingit-download.zip'
        Invoke-WebRequest -UseBasicParsing -Uri $asset[0].browser_download_url -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $asset[0].digest.Substring(7)) { throw 'MinGit checksum mismatch.' }
        Expand-Archive -LiteralPath $archive -DestinationPath $gitRoot -Force
        Remove-Item -LiteralPath $archive -Force
      }
      $pnpmRoot = Join-Path $toolsRoot ('pnpm-' + $pnpmVersion)
      $pnpmCli = Join-Path $pnpmRoot 'package\bin\pnpm.cjs'
      if (-not (Test-Path -LiteralPath $pnpmCli)) {
        $package = Invoke-RestMethod -Uri ('https://registry.npmjs.org/pnpm/' + $pnpmVersion)
        if ($package.dist.integrity -notmatch '^sha512-[A-Za-z0-9+/=]+$') { throw 'Official pnpm integrity is unavailable.' }
        $archive = Join-Path $toolsRoot 'pnpm-download.tgz'
        Invoke-WebRequest -UseBasicParsing -Uri $package.dist.tarball -OutFile $archive
        $digest = [Security.Cryptography.SHA512]::Create()
        try { $actual = 'sha512-' + [Convert]::ToBase64String($digest.ComputeHash([IO.File]::ReadAllBytes($archive))) }
        finally { $digest.Dispose() }
        if ($actual -ne $package.dist.integrity) { throw 'pnpm integrity mismatch.' }
        New-Item -ItemType Directory -Path $pnpmRoot -Force | Out-Null
        & tar.exe -xzf $archive -C $pnpmRoot
        if ($LASTEXITCODE -ne 0) { throw 'pnpm extraction failed.' }
        Remove-Item -LiteralPath $archive -Force
      }
      $bin = Join-Path $toolsRoot 'bin'
      New-Item -ItemType Directory -Path $bin -Force | Out-Null
      [IO.File]::WriteAllText((Join-Path $bin 'pnpm.cmd'), ('@"' + $node + '" "' + $pnpmCli + '" %*' + "`r`n"))
      $gitVersion = & $git --version
      if ($LASTEXITCODE -ne 0) { throw 'Git verification failed.' }
      $actualPnpmVersion = & $node $pnpmCli --version
      if ($LASTEXITCODE -ne 0 -or $actualPnpmVersion -ne $pnpmVersion) { throw 'pnpm verification failed.' }
      $candidateRepo = Join-Path (Join-Path $runtimeHome 'Projects') 'aglit-ai'
      # Source-only candidates materialize generated assets during build: a cold
      # MinGit installation has no LFS executable or authenticated LFS transport.
      $env:GIT_LFS_SKIP_SMUDGE = '1'
      if ($sourceFiles.bundle -or $sourceFiles.patch -or $sourceFiles.newSource) {
        if (-not $sourceFiles.bundle -or $expectedCommit -notmatch '^[a-f0-9]{40}$') { throw 'Self-contained source bundle and exact expected commit are required.' }
        foreach ($entry in $sourceFiles.Values) {
          if ((Get-FileHash -LiteralPath $entry.path -Algorithm SHA256).Hash -ne $entry.sha256) { throw 'Candidate source transfer checksum mismatch.' }
        }
        if (Test-Path -LiteralPath (Join-Path $candidateRepo '.git')) {
          $hasHead = $true
          try { Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'rev-parse', '--verify', 'HEAD') | Out-Null }
          catch { $hasHead = $false }
          if (-not $hasHead) {
            $origin = Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'config', '--get', 'remote.origin.url')
            if ($origin -ne $sourceFiles.bundle.path) {
              throw 'Incomplete candidate is not a clone of this bundle; preserve it and coordinate.'
            }
            $preservedClone = $candidateRepo + '.incomplete-' + [Guid]::NewGuid().ToString('N')
            Move-Item -LiteralPath $candidateRepo -Destination $preservedClone
            Write-Output "[windows-bootstrap] preserved interrupted candidate at $preservedClone"
          }
        }
        if (-not (Test-Path -LiteralPath $candidateRepo)) {
          New-Item -ItemType Directory -Path (Split-Path $candidateRepo) -Force | Out-Null
          # Candidate bundles may contain a shallow HEAD snapshot. Bundle headers do
          # not retain .git/shallow, so ordinary clone incorrectly traverses parents.
          Invoke-CandidateGit -GitArguments @('init', $candidateRepo)
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'config', '--local', 'core.autocrlf', 'false')
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'config', '--local', 'core.eol', 'lf')
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'config', 'core.longpaths', 'true')
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'remote', 'add', 'origin', $sourceFiles.bundle.path)
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'bundle', 'unbundle', $sourceFiles.bundle.path)
          [IO.File]::WriteAllText((Join-Path $candidateRepo '.git\shallow'), $expectedCommit + "`n", [Text.Encoding]::ASCII)
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'fsck', '--connectivity-only', $expectedCommit)
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, '-c', 'filter.lfs.process=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.required=false', 'checkout', '--detach', $expectedCommit)
        }
        $headCommit = Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'rev-parse', 'HEAD')
        if ($headCommit -ne $expectedCommit) { throw 'Existing candidate checkout does not match expected source commit; preserve it and coordinate.' }
        $stampPath = Join-Path (Join-Path $candidateRepo '.git') 'aglit-candidate-source.json'
        $stamp = @{ commit = $headCommit; patch = $sourceFiles.patch.sha256; newSource = $sourceFiles.newSource.sha256 }
        $oldStamp = if (Test-Path -LiteralPath $stampPath) { Get-Content -LiteralPath $stampPath -Raw | ConvertFrom-Json } else { $null }
        $alreadyApplied = $oldStamp -and $oldStamp.commit -eq $stamp.commit -and $oldStamp.patch -eq $stamp.patch -and $oldStamp.newSource -eq $stamp.newSource
        if (-not $alreadyApplied) {
          if (@(Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'status', '--porcelain')).Count -gt 0) { throw 'Candidate checkout has changes; source overlay cannot replace concurrent work.' }
          if ($sourceFiles.patch) {
            Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'apply', '--check', $sourceFiles.patch.path)
            Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'apply', $sourceFiles.patch.path)
          }
          if ($sourceFiles.newSource) {
            $members = @(& tar.exe -tzf $sourceFiles.newSource.path)
            if ($LASTEXITCODE -ne 0 -or @($members | Where-Object { $_.Replace([char]92, [char]47) -match '(^/|(^|/)\.\.(/|$)|^[A-Za-z]:)' }).Count -gt 0) { throw 'Candidate source archive contains unsafe paths.' }
            & tar.exe -xzf $sourceFiles.newSource.path -C $candidateRepo
            if ($LASTEXITCODE -ne 0) { throw 'Candidate source archive extraction failed.' }
          }
          $stamp | ConvertTo-Json -Compress | Set-Content -LiteralPath $stampPath -Encoding UTF8
        }
      }
      if ($sourceFiles.followup) {
        if (-not (Test-Path -LiteralPath (Join-Path $candidateRepo '.git\aglit-candidate-source.json'))) {
          throw 'Follow-up source requires the previously verified candidate checkout.'
        }
        if ((Get-FileHash -LiteralPath $sourceFiles.followup.path -Algorithm SHA256).Hash -ne $sourceFiles.followup.sha256) {
          throw 'Follow-up transfer checksum mismatch.'
        }
        $members = @(& tar.exe -tzf $sourceFiles.followup.path)
        if ($LASTEXITCODE -ne 0 -or @($members | Where-Object { $_.Replace([char]92, [char]47) -match '(^/|(^|/)\.\.(/|$)|^[A-Za-z]:)' }).Count -gt 0) {
          throw 'Follow-up archive contains unsafe paths.'
        }
        $stagedFollowup = Join-Path $toolsRoot ('followup-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $stagedFollowup | Out-Null
        try {
          & tar.exe -xzf $sourceFiles.followup.path -C $stagedFollowup
          if ($LASTEXITCODE -ne 0) { throw 'Follow-up archive extraction failed.' }
          $manifest = Get-Content -LiteralPath (Join-Path $stagedFollowup 'manifest.json') -Raw | ConvertFrom-Json
          if ($manifest.version -ne 1 -or @($manifest.files).Count -eq 0) { throw 'Invalid follow-up manifest.' }
          foreach ($entry in $manifest.files) {
            if ($entry.PSObject.Properties.Name -notcontains 'sha256' -or
                $entry.PSObject.Properties.Name -notcontains 'expectedSha256' -or
                ($entry.path -notmatch '^(packages|scripts|docs)/' -and $entry.path -ne 'pnpm-workspace.yaml') -or $entry.path -match '(^|/)\.\.?(/|$)|[:\\]' -or
                ($null -ne $entry.expectedSha256 -and $entry.expectedSha256 -notmatch '^[a-f0-9]{64}$') -or
                ($null -ne $entry.sha256 -and $entry.sha256 -notmatch '^[a-f0-9]{64}$') -or
                ($null -eq $entry.sha256 -and $null -eq $entry.expectedSha256)) {
              throw 'Invalid follow-up file scope.'
            }
            $source = Join-Path $stagedFollowup $entry.path
            $target = Join-Path $candidateRepo $entry.path
            $sourceHash = if ($null -ne $entry.sha256) { (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
            $targetHash = if (Test-Path -LiteralPath $target) { (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
            if ($sourceHash -ne $entry.sha256 -or $targetHash -notin @($entry.expectedSha256, $entry.sha256)) {
              throw "Follow-up would overwrite concurrent source changes: $($entry.path)"
            }
          }
          foreach ($entry in $manifest.files) {
            $target = Join-Path $candidateRepo $entry.path
            if ($null -eq $entry.sha256) {
              if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
            } else {
              New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
              Copy-Item -LiteralPath (Join-Path $stagedFollowup $entry.path) -Destination $target -Force
            }
          }
          Write-Output "[windows-bootstrap] verified and applied $(@($manifest.files).Count) follow-up source files"
        } finally { Remove-Item -LiteralPath $stagedFollowup -Recurse -Force }
      }
      # Verify the real repository after tool/source setup, including repeat runs
      # with an already-installed credential. A source bundle is not GitHub proof.
      $githubKey = Join-Path $runtimeHome '.ssh\aglit-github'
      $githubKnownHosts = Join-Path $runtimeHome '.ssh\aglit-github-known-hosts'
      if ((Test-Path -LiteralPath $githubKey) -and (Test-Path -LiteralPath (Join-Path $candidateRepo '.git'))) {
        if ($env:USERNAME -ine (Split-Path $runtimeHome -Leaf)) {
          throw 'GitHub verification must run as the employee runtime user.'
        }
        if (-not (Test-Path -LiteralPath $githubKnownHosts)) { throw 'Verified GitHub known-host entries are required.' }
        $ssh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
        if (-not (Test-Path -LiteralPath $ssh)) { throw 'The existing Windows OpenSSH client is required.' }
        $sshCommand = '"' + $ssh.Replace('\', '/') + '" -i "' + $githubKey.Replace('\', '/') + '" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="' + $githubKnownHosts.Replace('\', '/') + '"'
        $repositoryUrl = 'git@github.com:Aglit-AI/monorepo.git'
        $origin = (Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'remote', 'get-url', 'origin')).Trim()
        $bundleOrigin = Join-Path $toolsRoot 'candidate-source.bundle'
        if ($origin -ne $repositoryUrl -and $origin.Replace('/', '\') -ne $bundleOrigin) {
          throw 'The existing origin is not the managed source bundle or canonical repository; preserve it and coordinate.'
        }
        Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'config', 'core.sshCommand', $sshCommand) | Out-Null
        Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'ls-remote', $repositoryUrl, 'HEAD')
        if ($origin -ne $repositoryUrl) {
          Invoke-CandidateGit -GitArguments @('-C', $candidateRepo, 'remote', 'set-url', 'origin', $repositoryUrl) | Out-Null
        }
        Write-Output '[windows-bootstrap] verified employee GitHub access and canonical origin; checkout content preserved'
      }
      if ($installDependencies) {
        if (-not (Test-Path -LiteralPath (Join-Path $candidateRepo '.git'))) { throw 'Candidate dependency setup requires a provisioned source checkout.' }
        $env:Path = $bin + [IO.Path]::PathSeparator + (Split-Path $git) + [IO.Path]::PathSeparator + (Split-Path $node) + [IO.Path]::PathSeparator + $env:Path
        $env:CI = 'true'
        function Invoke-CandidatePnpm {
          param([string[]]$PnpmArguments)
          $savedPreference = $ErrorActionPreference
          try {
            $ErrorActionPreference = 'Continue'
            & $node $pnpmCli @PnpmArguments 2>&1 | ForEach-Object { $_.ToString() }
            $nativeExitCode = $LASTEXITCODE
          } finally { $ErrorActionPreference = $savedPreference }
          if ($nativeExitCode -ne 0) { throw "Candidate pnpm command failed with exit code $nativeExitCode." }
        }
        Push-Location $candidateRepo
        try {
          Invoke-CandidatePnpm -PnpmArguments @('--filter', '@aglit-ai/desktop-app...', 'install', '--frozen-lockfile', '--network-concurrency=4', '--child-concurrency=1')
          Invoke-CandidatePnpm -PnpmArguments @('--filter', '@aglit-ai/desktop-app', 'run', 'build:deps')
        } finally { Pop-Location }
      }
      if ($startCandidateApi) {
        $registry = Get-Content -LiteralPath (Join-Path $candidateRepo 'packages\public-api\src\worker\managed-device-registry.json') -Raw | ConvertFrom-Json
        $devices = @($registry | Where-Object { $_.deviceId -eq $candidateDeviceId -and $_.platform -eq 'win' })
        if ($devices.Count -ne 1) { throw 'An exact registered Windows candidate device is required.' }
        $device = $devices[0]
        $candidateData = Join-Path $runtimeHome 'AppData\Roaming\Aglit AI (Dev)'
        $installedKey = Join-Path $runtimeHome 'AppData\Roaming\Aglit AI\app-rsa-key.pem'
        $candidateKey = Join-Path $candidateData 'app-rsa-key.pem'
        $fingerprintCode = 'const fs=require("fs"),c=require("crypto");console.log(c.createHash("sha256").update(c.createPublicKey(fs.readFileSync(process.argv[1])).export({format:"der",type:"spki"})).digest("hex"))'
        $fingerprintScript = Join-Path $toolsRoot 'candidate-identity-fingerprint.cjs'
        [IO.File]::WriteAllText($fingerprintScript, $fingerprintCode.Replace('process.argv[1]', 'process.argv[2]'))
        $installedFingerprint = & $node $fingerprintScript $installedKey
        if ($LASTEXITCODE -ne 0 -or $installedFingerprint -ne $device.deviceIdentity.publicKeyFingerprint) { throw 'Installed candidate device identity does not match the registry.' }
        New-Item -ItemType Directory -Path $candidateData -Force | Out-Null
        if (-not (Test-Path -LiteralPath $candidateKey)) { Copy-Item -LiteralPath $installedKey -Destination $candidateKey }
        $candidateFingerprint = & $node $fingerprintScript $candidateKey
        if ($LASTEXITCODE -ne 0 -or $candidateFingerprint -ne $installedFingerprint) { throw 'Existing candidate identity differs; preserve it and coordinate.' }
        $settingsPath = Join-Path $candidateData 'system-settings.json'
        if (Test-Path -LiteralPath $settingsPath) {
          $existingSettings = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).settings
          if ($existingSettings.remoteAccessDeviceId -ne $candidateDeviceId -or $existingSettings.enableAnywhereAccess -ne $false) {
            throw 'Existing candidate settings do not match isolated managed-device scope; preserve them and coordinate.'
          }
        } else {
          $candidateSettingsJson = @{ settings = @{ remoteAccessDeviceId = $candidateDeviceId; remoteAccessDeviceName = $device.deviceName; enableAnywhereAccess = $false } } | ConvertTo-Json -Depth 5
          [IO.File]::WriteAllText($settingsPath, $candidateSettingsJson, (New-Object Text.UTF8Encoding($false)))
        }
        function Quote-CandidatePowerShell([string]$Value) { return "'" + $Value.Replace("'", "''") + "'" }
        $candidateEnvironment = [ordered]@{
          NODE_ENV = 'development'; AGLIT_DEV_USE_PACKAGED_USER_DATA = '0'; AGLIT_USER_DATA_PATH = $candidateData
          AGLIT_RUNTIME_ROOT = Join-Path $resources 'app.asar.unpacked'
          AGLIT_MANAGED_DEVICE = '1'; AGLIT_MANAGED_DEVICE_ID = $candidateDeviceId; AGLIT_REMOTE_ACCESS_DEVICE_ID = $candidateDeviceId
          AGLIT_REMOTE_ACCESS_DEVICE_NAME = $device.deviceName; AGLIT_MANAGED_WORKSPACE_IDS = ($device.workspaces.workspaceId -join ',')
          SERVER_PORT = '55217'; PORT = '55217'; REMOTE_ACCESS_SERVER_PORT = '55218'; REMOTE_CHAT_PORT = '55219'; REMOTE_WEBHOOK_PORT = '55220'; ELECTRON_BRIDGE_PORT = '55221'
          REMOTE_ACCESS_HOST = $candidateBindHost
          AGLIT_DISABLE_TASK_SCHEDULER = '1'; AGLIT_DISABLE_SLACK_SOCKET_MODE = '1'; AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT = '1'; AGLIT_MAX_AUTOMATIC_PROVIDER_RUNS = '3'
          Path = $bin + ';' + (Split-Path $git) + ';' + (Split-Path $node) + ';' + $env:Path
        }
        if ($candidatePublicApiUrl) { $candidateEnvironment.AGLIT_PUBLIC_API_URL = $candidatePublicApiUrl }
        if ($startCandidateModelProxy -or (Test-Path -LiteralPath (Join-Path $toolsRoot 'candidate-model-proxy.ps1'))) {
          $candidateEnvironment.AGLIT_PROXY_DUMMY_TOKEN = 'local-signed-proxy'
          $candidateEnvironment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = 'http://127.0.0.1:49281/backend-api/codex'
        }
        $launchLines = @('$ErrorActionPreference = ''Continue''', ('Set-Location -LiteralPath ' + (Quote-CandidatePowerShell $candidateRepo)))
        foreach ($entry in $candidateEnvironment.GetEnumerator()) { $launchLines += '$env:' + $entry.Key + ' = ' + (Quote-CandidatePowerShell $entry.Value) }
        $launchLines += '& ' + (Quote-CandidatePowerShell $node) + ' ' + (Quote-CandidatePowerShell $pnpmCli) + ' --filter @aglit-ai/desktop-app run dev:api:cross-platform >> ' + (Quote-CandidatePowerShell (Join-Path $toolsRoot 'candidate-api.log')) + ' 2>&1'
        $launchPath = Join-Path $toolsRoot 'candidate-api.ps1'
        if ($restartCandidateApi) {
          $listener = Get-NetTCPConnection -State Listen -LocalPort 55217 -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($listener) {
            $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
            if ($owner.CommandLine -notlike "*$candidateRepo*" -or $owner.CommandLine -notlike '*dev-server.ts*') { throw 'Candidate port is owned by another process; preserving it.' }
            Stop-ScheduledTask -TaskName 'AglitCandidateApi' -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 2
            if (Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue) { Stop-Process -Id $listener.OwningProcess }
          }
        }
        if ($candidateGateway) {
          # Windows can create an application-wide deny after the first firewall
          # prompt. Preserve that deny everywhere except the explicitly scoped
          # host-to-candidate TCP endpoint; a broad block overrides an allow rule.
          $nodeBlocks = @(Get-NetFirewallRule -Enabled True -Direction Inbound -Action Block | Where-Object {
            $_.Name -like 'TCP Query User*' -and
            (($_ | Get-NetFirewallApplicationFilter).Program -ieq $node)
          })
          if ($nodeBlocks.Count -gt 0) {
            $gatewayBytes = [Net.IPAddress]::Parse($candidateGateway).GetAddressBytes()
            if ($gatewayBytes.Length -ne 4) { throw 'Scoped candidate firewall recovery requires an IPv4 gateway.' }
            [uint64]$gatewayNumber = 0
            foreach ($octet in $gatewayBytes) { $gatewayNumber = ($gatewayNumber -shl 8) -bor $octet }
            $otherPeers = @()
            # Each sibling subnet excludes the gateway; their union is every
            # other IPv4 address, without Windows-invalid endpoint ranges.
            for ($prefixLength = 1; $prefixLength -le 32; $prefixLength++) {
              $shift = 32 - $prefixLength
              [uint64]$sibling = (($gatewayNumber -shr $shift) -bxor 1) -shl $shift
              $address = @(24,16,8,0 | ForEach-Object { [string](($sibling -shr $_) -band 255) }) -join '.'
              $otherPeers += "$address/$prefixLength"
            }
            Remove-NetFirewallRule -Name 'AglitCandidateNodeOtherPorts' -ErrorAction SilentlyContinue
            Remove-NetFirewallRule -Name 'AglitCandidateNodeOtherPeers' -ErrorAction SilentlyContinue
            New-NetFirewallRule -Name 'AglitCandidateNodeOtherPorts' -DisplayName 'Preserve candidate Node deny on other ports' -Program $node -Direction Inbound -Action Block -Protocol TCP -LocalPort '1-55217','55219-65535' | Out-Null
            New-NetFirewallRule -Name 'AglitCandidateNodeOtherPeers' -DisplayName 'Preserve candidate Node deny from other peers' -Program $node -Direction Inbound -Action Block -Protocol TCP -LocalPort 55218 -RemoteAddress $otherPeers | Out-Null
            $nodeBlocks | Disable-NetFirewallRule | Out-Null
          }
          Remove-NetFirewallRule -Name 'AglitCandidateApiFromHost' -ErrorAction SilentlyContinue
          New-NetFirewallRule -Name 'AglitCandidateApiFromHost' -DisplayName 'Aglit candidate API from managed host' -Program $node -Direction Inbound -Action Allow -Protocol TCP -LocalAddress $candidateBindHost -LocalPort 55218 -RemoteAddress $candidateGateway | Out-Null
        }
        $launchLines | Set-Content -LiteralPath $launchPath -Encoding UTF8
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $launchPath + '"')
        $runtimeUser = $env:COMPUTERNAME + '\' + (Split-Path $runtimeHome -Leaf)
        $principal = New-ScheduledTaskPrincipal -UserId $runtimeUser -LogonType Interactive -RunLevel Highest
        $taskSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        if ($startCandidateModelProxy) {
          if (-not $candidatePublicApiUrl) { throw 'Candidate model proxy requires the candidate manager gateway URL.' }
          $signer = Join-Path $candidateRepo 'scripts\tools\aglit-codex-signed-proxy.js'
          $signerSecrets = Join-Path $runtimeHome '.aglit-ai\codex-proxy-secrets.env'
          if (-not (Test-Path -LiteralPath $signerSecrets)) { throw 'Existing managed proxy credentials are missing.' }
          $signerFingerprintScript = Join-Path $toolsRoot 'candidate-model-identity.cjs'
          [IO.File]::WriteAllText($signerFingerprintScript, 'const fs=require("fs"),c=require("crypto");const line=fs.readFileSync(process.argv[2],"utf8").split(/\r?\n/).find(l=>l.startsWith("AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY="));const b=Buffer.from(line.slice(line.indexOf("=")+1).trim(),"base64");const k=b.toString().startsWith("-----BEGIN ")?c.createPrivateKey(b):c.createPrivateKey({key:b,format:"der",type:"pkcs8"});console.log(c.createHash("sha256").update(c.createPublicKey(k).export({format:"der",type:"spki"})).digest("hex"));')
          $signerFingerprint = & $node $signerFingerprintScript $signerSecrets
          if ($LASTEXITCODE -ne 0 -or $signerFingerprint -ne $installedFingerprint) { throw 'Managed signer identity differs from the installed device identity.' }
          $signerListener = Get-NetTCPConnection -State Listen -LocalPort 49281 -ErrorAction SilentlyContinue | Select-Object -First 1
          if ($signerListener) { throw 'A model proxy already owns port 49281; preserve it and verify before changing its configuration.' }
          # Keep the route in the watched durable config. A process-env URL overrides reloads
          # forever and can strand production chats on a vanished candidate reverse tunnel.
          $signerConfig = Join-Path $runtimeHome '.aglit-ai\codex-proxy.env'
          $configLines = if (Test-Path -LiteralPath $signerConfig) { @(Get-Content -LiteralPath $signerConfig | Where-Object { $_ -notmatch '^MODEL_WORKER_BASE_URL=' }) } else { @() }
          $configStage = $signerConfig + '.stage-' + [Guid]::NewGuid().ToString('N')
          [IO.File]::WriteAllLines($configStage, @($configLines) + @('MODEL_WORKER_BASE_URL=' + $candidatePublicApiUrl), [Text.UTF8Encoding]::new($false))
          if (Test-Path -LiteralPath $signerConfig) { [IO.File]::Replace($configStage, $signerConfig, ($signerConfig + '.previous-' + [Guid]::NewGuid().ToString('N'))) } else { [IO.File]::Move($configStage, $signerConfig) }
          $signerLaunch = Join-Path $toolsRoot 'candidate-model-proxy.ps1'
          @(
            ('$env:AGLIT_CODEX_SIGNED_PROXY_ENV_FILE = ' + (Quote-CandidatePowerShell $signerSecrets)),
            '$env:MODEL_WORKER_BASE_URL = $null',
            '$env:AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE = ''managed-device''',
            ('$env:AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID = ' + (Quote-CandidatePowerShell $candidateDeviceId)),
            # Windows PowerShell promotes native stderr to ErrorRecord. Node warnings must
            # not terminate the shared signer; its exit code remains the task result.
            '$ErrorActionPreference = ''Continue''',
            ('& ' + (Quote-CandidatePowerShell $node) + ' ' + (Quote-CandidatePowerShell $signer) + ' >> ' + (Quote-CandidatePowerShell (Join-Path $toolsRoot 'candidate-model-proxy.log')) + ' 2>&1'),
            'exit $LASTEXITCODE'
          ) | Set-Content -LiteralPath $signerLaunch -Encoding UTF8
          $signerAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $signerLaunch + '"')
          Register-ScheduledTask -TaskName 'AglitCandidateModelProxy' -Action $signerAction -Principal $principal -Settings $taskSettings -Force | Out-Null
          Start-ScheduledTask -TaskName 'AglitCandidateModelProxy'
        }
        Register-ScheduledTask -TaskName 'AglitCandidateApi' -Action $action -Principal $principal -Settings $taskSettings -Force | Out-Null
        Start-ScheduledTask -TaskName 'AglitCandidateApi'
        Write-Output '[windows-bootstrap] candidate launch requested in the interactive runtime user session; API validation remains required'
      }
      if ($verifyCandidateApi) {
        Push-Location $candidateRepo
        try {
          $verifyArgs = @((Join-Path $candidateRepo 'node_modules\tsx\dist\cli.mjs'), (Join-Path $candidateRepo 'scripts\deploy\verify-employee-candidate.ts'), '--device-id', $candidateDeviceId, '--register-workspace')
          if ($candidatePublicApiUrl) { $verifyArgs += @('--model-gateway-url', $candidatePublicApiUrl) }
          $verifyErrorPreference = $ErrorActionPreference
          try {
            $ErrorActionPreference = 'Continue'
            & $node @verifyArgs 2>&1 | ForEach-Object { $_.ToString() }
            $verifyExitCode = $LASTEXITCODE
          } finally { $ErrorActionPreference = $verifyErrorPreference }
          if ($verifyExitCode -ne 0) { throw 'Authenticated candidate verification failed.' }
        } finally { Pop-Location }
      }
      [ordered]@{ toolsRoot = $toolsRoot; node = $node; nodeVersion = (& $node --version); git = $git; gitVersion = $gitVersion;
        pnpm = (Join-Path $bin 'pnpm.cmd'); pnpmVersion = $actualPnpmVersion; candidateUserData = $env:AGLIT_USER_DATA_PATH;
        candidateRepo = (Join-Path $runtimeHome 'Projects\aglit-ai'); productionChanged = $false } | ConvertTo-Json -Compress
    }
  } finally { Remove-PSSession -Session $session }
  return
}

Write-Output "[windows-bootstrap] enabling Hyper-V Guest Service Interface"
$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface'
}

if ($TargetDisplayWidth -le 0 -or $TargetDisplayHeight -le 0) {
  throw "Managed Windows display dimensions must be positive: ${TargetDisplayWidth}x${TargetDisplayHeight}"
}
Write-Output ("[windows-bootstrap] enforcing Hyper-V display contract {0}x{1}" -f $TargetDisplayWidth, $TargetDisplayHeight)
$managedProviderSource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'managed-model-provider.ps1'))
$managedProviderPreset = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'managed-model-provider.json'))
. ([ScriptBlock]::Create($managedProviderSource))
Assert-ManagedModelProviderPreset -DeviceId $ManagedModelDeviceId -Preset ($managedProviderPreset | ConvertFrom-Json)

Set-VMVideo `
  -VMName $VmName `
  -ResolutionType Single `
  -HorizontalResolution $TargetDisplayWidth `
  -VerticalResolution $TargetDisplayHeight `
  -ErrorAction Stop

Ensure-ManagedWindowsVmMemory -VmName $VmName
Ensure-ManagedWindowsVmDiskSize -VmName $VmName -TargetSizeGb $TargetDiskSizeGb
Ensure-ManagedWindowsVmRunning -VmName $VmName

$guestDomainPrefixes = @('WinDev2407Eval', $VmName) |
  Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
  Select-Object -Unique
$credCandidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword -DomainPrefixes $guestDomainPrefixes
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $credCandidates
$cred = $guestAccess.Credential
Write-Output ("[windows-bootstrap] using guest credential candidate {0}" -f $guestAccess.User)
# A clean OS does not contain Chrome. Install the signed enterprise MSI only
# when Chrome is absent; preserve an existing browser and its profile.
Write-Output "[windows-bootstrap] ensuring GitHub CLI is installed"
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock $ensureGithubCli
Write-Output "[windows-bootstrap] ensuring Google Chrome is installed"
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  $chromePaths = @(
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )
  if ($chromePaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }) { return }
  $installer = Join-Path $env:TEMP ("aglit-chrome-" + [guid]::NewGuid().ToString('N') + '.msi')
  try {
    Invoke-WebRequest -Uri 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi' -OutFile $installer -UseBasicParsing
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Google (LLC|Inc\.)') {
      throw 'Chrome installer signature is invalid; installation refused'
    }
    $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('"' + $installer + '"'), '/qn', '/norestart') -Wait -PassThru
    if ($process.ExitCode -notin @(0, 3010)) { throw "Chrome installation failed: $($process.ExitCode)" }
    if (-not ($chromePaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) { throw 'Chrome installation produced no executable' }
  } finally { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue }
}
Write-Output "[windows-bootstrap] configuring guest power policy and expanding C: partition"
$guestPowerSettingsSource = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-guest-power-settings.ps1'))
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  param($GuestPowerSettingsSource)
  & ([ScriptBlock]::Create($GuestPowerSettingsSource))
} -ArgumentList @($guestPowerSettingsSource) | Out-Null
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  try {
    $desktopKey = 'HKCU:\Control Panel\Desktop'
    New-Item -Path $desktopKey -Force | Out-Null
    New-ItemProperty -Path $desktopKey -Name 'Win8DpiScaling' -PropertyType DWord -Value 1 -Force | Out-Null
    New-ItemProperty -Path $desktopKey -Name 'LogPixels' -PropertyType DWord -Value 120 -Force | Out-Null
    New-ItemProperty -Path $desktopKey -Name 'AppliedDPI' -PropertyType DWord -Value 120 -Force | Out-Null

    $accessibilityKey = 'HKCU:\Software\Microsoft\Accessibility'
    New-Item -Path $accessibilityKey -Force | Out-Null
    New-ItemProperty -Path $accessibilityKey -Name 'TextScaleFactor' -PropertyType DWord -Value 115 -Force | Out-Null

    $desktopIconKey = 'HKCU:\Software\Microsoft\Windows\Shell\Bags\1\Desktop'
    New-Item -Path $desktopIconKey -Force | Out-Null
    New-ItemProperty -Path $desktopIconKey -Name 'IconSize' -PropertyType DWord -Value 48 -Force | Out-Null
    New-ItemProperty -Path $desktopIconKey -Name 'Mode' -PropertyType DWord -Value 1 -Force | Out-Null
    New-ItemProperty -Path $desktopIconKey -Name 'LogicalViewMode' -PropertyType DWord -Value 3 -Force | Out-Null

    & rundll32.exe user32.dll,UpdatePerUserSystemParameters 1, True | Out-Null
  } catch {
    Write-Warning "Unable to apply managed Windows readability defaults: $($_.Exception.Message)"
  }
  try {
    $privacyPolicyKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppPrivacy'
    New-Item -Path $privacyPolicyKey -Force | Out-Null
    New-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessCamera' -PropertyType DWord -Value 2 -Force | Out-Null
    New-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessMicrophone' -PropertyType DWord -Value 2 -Force | Out-Null

    foreach ($capability in @('webcam', 'microphone')) {
      $consentRoot = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$capability"
      $nonPackagedRoot = Join-Path $consentRoot 'NonPackaged'
      New-Item -Path $consentRoot -Force | Out-Null
      New-ItemProperty -Path $consentRoot -Name 'Value' -PropertyType String -Value 'Deny' -Force | Out-Null
      New-Item -Path $nonPackagedRoot -Force | Out-Null
      New-ItemProperty -Path $nonPackagedRoot -Name 'Value' -PropertyType String -Value 'Deny' -Force | Out-Null
    }
  } catch {
    Write-Warning "Unable to apply managed Windows microphone/camera privacy policy: $($_.Exception.Message)"
  }
  try {
    $guardDir = Join-Path $env:ProgramData 'Aglit AI'
    New-Item -Path $guardDir -ItemType Directory -Force | Out-Null
    $guardPath = Join-Path $guardDir 'managed-audio-output-guard.ps1'
    @'
param([switch]$Loop)

$ErrorActionPreference = 'SilentlyContinue'

$source = @"
using System;
using System.Runtime.InteropServices;

namespace AglitManagedAudio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  public class MMDeviceEnumerator {}

  public enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
  public enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(EDataFlow dataFlow, int dwStateMask, IntPtr ppDevices);
    int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppDevice);
  }

  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, out IAudioEndpointVolume ppInterface);
  }

  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute(bool bMute, Guid pguidEventContext);
    int GetMute(out bool pbMute);
  }

  public static class OutputGuard {
    public static void Apply() {
      IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
      foreach (ERole role in new ERole[] { ERole.eConsole, ERole.eMultimedia, ERole.eCommunications }) {
        try {
          IMMDevice device;
          if (enumerator.GetDefaultAudioEndpoint(EDataFlow.eRender, role, out device) != 0 || device == null) {
            continue;
          }
          Guid iid = typeof(IAudioEndpointVolume).GUID;
          IAudioEndpointVolume endpoint;
          if (device.Activate(ref iid, 23, IntPtr.Zero, out endpoint) != 0 || endpoint == null) {
            continue;
          }
          Guid context = Guid.Empty;
          endpoint.SetMasterVolumeLevelScalar(0.0f, context);
          endpoint.SetMute(true, context);
        } catch {}
      }
    }
  }
}
"@

if (-not ('AglitManagedAudio.OutputGuard' -as [type])) {
  Add-Type -TypeDefinition $source | Out-Null
}

do {
  [AglitManagedAudio.OutputGuard]::Apply()
  if ($Loop) {
    Start-Sleep -Seconds 30
  }
} while ($Loop)
'@ | Set-Content -LiteralPath $guardPath -Encoding UTF8

    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Loop' -f $guardPath)
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName 'AglitManagedAudioOutputGuard' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $guardPath | Out-Null
  } catch {
    Write-Warning "Unable to install managed Windows audio output guard: $($_.Exception.Message)"
  }
  try {
    $partition = Get-Partition -DriveLetter C -ErrorAction Stop
    $supportedSize = Get-PartitionSupportedSize -DriveLetter C -ErrorAction Stop
    if ($supportedSize.SizeMax -gt $partition.Size) {
      Resize-Partition -DriveLetter C -Size $supportedSize.SizeMax -ErrorAction Stop
    }
  } catch {
    Write-Warning "Unable to expand managed Windows guest C: partition: $($_.Exception.Message)"
  }
} -MaxAttempts 3 | Out-Null

Write-Output "[windows-bootstrap] installing managed Chrome file URL policy"
$nativeChromeSettingsSource=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-native-chrome-extension-settings.ps1'))
$nativeChromeProfileSource=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'initialize-windows-native-chrome-profile.ps1'))
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  param($NativeChromeSettingsSource,$NativeChromeProfileSource)
  $ids = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($id in @('bbobmchijgohbkajmidhccpdgmdfinno', 'eachkimkigjndnpfnaonddkfhpmahpkf', 'iofbnhmcehcinljmjnjgmneadmpjchag')) {
    [void]$ids.Add($id)
  }

  foreach ($root in @(
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'),
    (Join-Path $env:LOCALAPPDATA 'Chromium\User Data')
  )) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) {
      continue
    }
    Get-ChildItem -LiteralPath $root -Recurse -Filter Preferences -File -ErrorAction SilentlyContinue | ForEach-Object {
      try {
        $prefs = Get-Content -LiteralPath $_.FullName -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $settings = $prefs.extensions.settings
        if ($null -eq $settings) {
          return
        }
        $settings.PSObject.Properties | ForEach-Object {
          $extensionId = $_.Name
          $record = $_.Value
          $manifestName = [string]$record.manifest.name
          $extensionPath = [string]$record.path
          if ($manifestName -in @('Aglit AI', 'Aglit AI (Dev)') -or $extensionPath.Contains('chrome-extension')) {
            [void]$ids.Add($extensionId)
          }
        }
      } catch {
        return
      }
    }
  }

  $policyPath = 'HKLM:\Software\Policies\Google\Chrome'
  New-Item -Path $policyPath -Force | Out-Null
  $settings = @{}
  try {
    $existingValue = (Get-ItemProperty -Path $policyPath -Name ExtensionSettings -ErrorAction Stop).ExtensionSettings
    if (-not [string]::IsNullOrWhiteSpace($existingValue)) {
      $existing = $existingValue | ConvertFrom-Json -ErrorAction Stop
      foreach ($property in $existing.PSObject.Properties) {
        $settings[$property.Name] = $property.Value
      }
    }
  } catch {}

  # The prepared per-device identity can precede Chrome's profile record.
  try {
    $metadataPath = Join-Path $env:APPDATA 'Aglit AI\deploy\chrome-extension-managed\metadata.json'
    $metadata = Get-Item -LiteralPath $metadataPath -ErrorAction Stop
    if ($metadata.Length -le 4096 -and -not ($metadata.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      $managedId = (Get-Content -LiteralPath $metadataPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).extensionId
      if ($managedId -is [string] -and $managedId -cmatch '^[a-p]{32}$') { [void]$ids.Add($managedId) }
    }
  } catch {}
  # Native Codex stable/dev and Aglit need file URL navigation.
  foreach ($nativeId in @('hehggadaopoacecdllhhajmbjkdcmajg', 'odlomjlbamekndcpllcnffbgeohgkmjh')) { [void]$ids.Add($nativeId) }
  foreach ($id in $ids) {
    $record = @{}
    if ($settings.ContainsKey($id) -and $null -ne $settings[$id]) {
      foreach ($property in $settings[$id].PSObject.Properties) {
        $record[$property.Name] = $property.Value
      }
    }
    $record['file_url_navigation_allowed'] = $true
    $settings[$id] = $record
  }

  # Native OpenAI browser transport; preserve its file URL navigation grant.
  $settings=& ([scriptblock]::Create($NativeChromeSettingsSource)) -Settings $settings
  Set-ItemProperty -Path $policyPath -Name ExtensionSettings -Type String -Value ($settings | ConvertTo-Json -Depth 20 -Compress)
  Write-Output ("Installed Chrome file URL policy for extension ids: {0}" -f (($ids.GetEnumerator() | Sort-Object) -join ', '))
  $chrome=@(
    (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  )|Where-Object{Test-Path -LiteralPath $_ -PathType Leaf}|Select-Object -First 1
  & ([scriptblock]::Create($NativeChromeProfileSource)) -ChromePath $chrome
} -ArgumentList @($nativeChromeSettingsSource,$nativeChromeProfileSource) -MaxAttempts 3 | Out-Null

Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  param($ProviderSource, $PresetJson, $DeviceId)
  . ([ScriptBlock]::Create($ProviderSource))
  Set-ManagedModelProviderProfile -ProfilePath (Join-Path $env:APPDATA 'Aglit AI') -DeviceId $DeviceId -Preset ($PresetJson | ConvertFrom-Json)
} -ArgumentList @($managedProviderSource, $managedProviderPreset, $ManagedModelDeviceId) -MaxAttempts 1 | Out-Null

Write-Output "[windows-bootstrap] managed Windows guest bootstrap complete"
