param(
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [int]$BootWaitSeconds = 180
)

$ErrorActionPreference = 'Stop'

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  return [pscredential]::new($User, (ConvertTo-SecureString $Password -AsPlainText -Force))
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
    [int]$MaxAttempts = 12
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
      Start-Sleep -Seconds ([Math]::Min(10, $attempt * 2))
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

function Get-MountedWindowsVolume {
  param([string]$VhdPath)

  $mounted = Mount-VHD -Path $VhdPath -Passthru -ErrorAction Stop
  $disk = $mounted | Get-Disk -ErrorAction Stop
  $accessPaths = New-Object System.Collections.Generic.List[string]
  try {
    foreach ($partition in @(Get-Partition -DiskNumber $disk.Number -ErrorAction Stop)) {
      if ([string]$partition.Type -eq 'Reserved') {
        continue
      }
      $volume = $partition | Get-Volume -ErrorAction SilentlyContinue
      $root = $null
      if ($volume -and -not [string]::IsNullOrWhiteSpace($volume.DriveLetter)) {
        $root = "$($volume.DriveLetter):\"
      } else {
        $mountRoot = Join-Path $env:TEMP ("aglit-vhd-mount-{0}-{1}-{2}" -f $disk.Number, $partition.PartitionNumber, [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $mountRoot -Force | Out-Null
        $mountAccessPath = if ($mountRoot.EndsWith('\')) { $mountRoot } else { "$mountRoot\" }
        try {
          Add-PartitionAccessPath -DiskNumber $disk.Number -PartitionNumber $partition.PartitionNumber -AccessPath $mountAccessPath -ErrorAction Stop
        } catch {
          Remove-Item -LiteralPath $mountRoot -Force -ErrorAction SilentlyContinue
          continue
        }
        $accessPaths.Add($mountAccessPath) | Out-Null
        $root = $mountAccessPath
        $mountDeadline = (Get-Date).AddSeconds(10)
        while (-not (Test-Path -LiteralPath $root -ErrorAction SilentlyContinue) -and (Get-Date) -lt $mountDeadline) {
          Start-Sleep -Milliseconds 250
        }
      }
      $systemHiveCandidate = if ($root) { Join-Path $root 'Windows\System32\Config\SYSTEM' } else { '' }
      if ($root -and (Test-Path -LiteralPath $systemHiveCandidate -ErrorAction SilentlyContinue)) {
        return [pscustomobject]@{
          DiskNumber = $disk.Number
          Root = $root
          TemporaryAccessPaths = @($accessPaths)
        }
      }
    }
  } catch {
    Dismount-VHD -Path $VhdPath -ErrorAction SilentlyContinue
    throw
  }

  Dismount-VHD -Path $VhdPath -ErrorAction SilentlyContinue
  throw "Unable to find offline Windows volume in VHD: $VhdPath"
}

$vm = Get-VM -Name $VmName -ErrorAction Stop
$disk = Get-VMHardDiskDrive -VMName $VmName -ErrorAction Stop | Select-Object -First 1
if ($null -eq $disk -or [string]::IsNullOrWhiteSpace([string]$disk.Path)) {
  throw "Unable to resolve VHD path for VM $VmName"
}
$vhdPath = [string]$disk.Path

if ($vm.State -ne 'Off') {
  Write-Output "[windows-credential-recovery] stopping VM $VmName"
  Stop-VM -Name $VmName -Force -TurnOff -ErrorAction Stop
}

$mountedVolume = $null
$offlineHiveName = 'AGLIT_OFFLINE_SYSTEM'
$offlineHiveLoaded = $false
try {
  $mountedVolume = Get-MountedWindowsVolume -VhdPath $vhdPath
  $windowsRoot = $mountedVolume.Root
  $recoveryDir = Join-Path $windowsRoot 'ProgramData\Aglit AI\managed-guest-recovery'
  New-Item -ItemType Directory -Path $recoveryDir -Force | Out-Null
  $cmdPath = Join-Path $recoveryDir 'recover-managed-windows-account.cmd'
  $guestCmdPath = 'C:\ProgramData\Aglit AI\managed-guest-recovery\recover-managed-windows-account.cmd'
  $logPath = 'C:\ProgramData\Aglit AI\managed-guest-recovery\recover-managed-windows-account.log'
  $serviceName = 'AglitManagedGuestCredentialRecovery'
  $escapedUser = $GuestUser.Replace('"', '\"')
  $escapedPassword = $GuestPassword.Replace('"', '\"')
  $cmd = @"
@echo off
setlocal
set LOG=$logPath
echo started %DATE% %TIME% > "%LOG%"
net user "$escapedUser" "$escapedPassword" /add /y >> "%LOG%" 2>&1
net user "$escapedUser" "$escapedPassword" /active:yes >> "%LOG%" 2>&1
net localgroup Administrators "$escapedUser" /add >> "%LOG%" 2>&1
sc.exe config $serviceName start= disabled >> "%LOG%" 2>&1
sc.exe delete $serviceName >> "%LOG%" 2>&1
echo finished %DATE% %TIME% >> "%LOG%"
endlocal
"@
  Set-Content -LiteralPath $cmdPath -Value $cmd -Encoding ASCII

  $systemHive = Join-Path $windowsRoot 'Windows\System32\Config\SYSTEM'
  & reg.exe load "HKLM\$offlineHiveName" $systemHive | Out-Null
  $offlineHiveLoaded = $true
  $currentControlSetNumber = (Get-ItemProperty -Path "HKLM:\$offlineHiveName\Select" -Name Current -ErrorAction Stop).Current
  $controlSet = ('ControlSet{0:D3}' -f [int]$currentControlSetNumber)
  $serviceKey = "HKLM:\$offlineHiveName\$controlSet\Services\$serviceName"
  New-Item -Path $serviceKey -Force | Out-Null
  New-ItemProperty -Path $serviceKey -Name Type -PropertyType DWord -Value 16 -Force | Out-Null
  New-ItemProperty -Path $serviceKey -Name Start -PropertyType DWord -Value 2 -Force | Out-Null
  New-ItemProperty -Path $serviceKey -Name ErrorControl -PropertyType DWord -Value 1 -Force | Out-Null
  New-ItemProperty -Path $serviceKey -Name ObjectName -PropertyType String -Value 'LocalSystem' -Force | Out-Null
  New-ItemProperty -Path $serviceKey -Name ImagePath -PropertyType ExpandString -Value "cmd.exe /c `"$guestCmdPath`"" -Force | Out-Null
  Write-Output "[windows-credential-recovery] installed temporary offline service $serviceName"
} finally {
  if ($offlineHiveLoaded) {
    [gc]::Collect()
    Start-Sleep -Milliseconds 200
    & reg.exe unload "HKLM\$offlineHiveName" | Out-Null
  }
  if ($mountedVolume) {
    foreach ($accessPath in @($mountedVolume.TemporaryAccessPaths)) {
      try {
        Remove-PartitionAccessPath -DiskNumber $mountedVolume.DiskNumber -AccessPath $accessPath -ErrorAction SilentlyContinue
      } catch {}
      try {
        Remove-Item -LiteralPath $accessPath -Force -ErrorAction SilentlyContinue
      } catch {}
    }
  }
  Dismount-VHD -Path $vhdPath -ErrorAction SilentlyContinue
}

Write-Output "[windows-credential-recovery] starting VM $VmName"
Start-VM -Name $VmName -ErrorAction Stop
$deadline = (Get-Date).AddSeconds([Math]::Max(30, $BootWaitSeconds))
do {
  Start-Sleep -Seconds 3
  $heartbeat = Get-VMIntegrationService -VMName $VmName -Name 'Heartbeat' -ErrorAction SilentlyContinue
  if ($heartbeat -and $heartbeat.PrimaryStatusDescription -match 'OK') {
    break
  }
} while ((Get-Date) -lt $deadline)

$domainPrefixes = @('WinDev2407Eval', $VmName) |
  Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
  Select-Object -Unique
$candidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword -DomainPrefixes $domainPrefixes
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $candidates

Invoke-GuestCommandWithRetry -VmName $VmName -Credential $guestAccess.Credential -ScriptBlock {
  $serviceName = 'AglitManagedGuestCredentialRecovery'
  try {
    sc.exe delete $serviceName | Out-Null
  } catch {}
  $recoveryDir = Join-Path $env:ProgramData 'Aglit AI\managed-guest-recovery'
  if (Test-Path -LiteralPath $recoveryDir) {
    Remove-Item -LiteralPath $recoveryDir -Recurse -Force -ErrorAction SilentlyContinue
  }
} -MaxAttempts 3 | Out-Null

[pscustomobject]@{
  status = 'ok'
  vmName = $VmName
  vhdPath = $vhdPath
  guestCredentialUser = [string]$guestAccess.User
} | ConvertTo-Json -Compress
