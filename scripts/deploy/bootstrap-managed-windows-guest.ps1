param(
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [int]$TargetDiskSizeGb = 200
)

$ErrorActionPreference = 'Stop'

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  $securePassword = ConvertTo-SecureString $Password -AsPlainText -Force
  return [pscredential]::new($User, $securePassword)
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

Write-Output "[windows-bootstrap] enabling Hyper-V Guest Service Interface"
$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface'
}

Ensure-ManagedWindowsVmDiskSize -VmName $VmName -TargetSizeGb $TargetDiskSizeGb

$cred = New-GuestCredential -User $GuestUser -Password $GuestPassword
Write-Output "[windows-bootstrap] configuring guest power policy and expanding C: partition"
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change standby-timeout-dc 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-dc 0 | Out-Null
  powercfg /change monitor-timeout-ac 0 | Out-Null
  powercfg /change monitor-timeout-dc 0 | Out-Null
  powercfg /hibernate off | Out-Null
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
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  $ids = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($id in @('bbobmchijgohbkajmidhccpdgmdfinno', 'eachkimkigjndnpfnaonddkfhpmahpkf')) {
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

  Set-ItemProperty -Path $policyPath -Name ExtensionSettings -Type String -Value ($settings | ConvertTo-Json -Depth 20 -Compress)
  Write-Output ("Installed Chrome file URL policy for extension ids: {0}" -f (($ids.GetEnumerator() | Sort-Object) -join ', '))
} -MaxAttempts 3 | Out-Null

Write-Output "[windows-bootstrap] managed Windows guest bootstrap complete"
