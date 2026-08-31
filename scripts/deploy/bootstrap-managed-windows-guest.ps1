param(
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [int]$TargetDiskSizeGb = 200,
  [int]$TargetDisplayWidth = 1440,
  [int]$TargetDisplayHeight = 900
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

Write-Output "[windows-bootstrap] enabling Hyper-V Guest Service Interface"
$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface'
}

if ($TargetDisplayWidth -le 0 -or $TargetDisplayHeight -le 0) {
  throw "Managed Windows display dimensions must be positive: ${TargetDisplayWidth}x${TargetDisplayHeight}"
}
Write-Output ("[windows-bootstrap] enforcing Hyper-V display contract {0}x{1}" -f $TargetDisplayWidth, $TargetDisplayHeight)
Set-VMVideo `
  -VMName $VmName `
  -ResolutionType Single `
  -HorizontalResolution $TargetDisplayWidth `
  -VerticalResolution $TargetDisplayHeight `
  -ErrorAction Stop

Ensure-ManagedWindowsVmDiskSize -VmName $VmName -TargetSizeGb $TargetDiskSizeGb
Ensure-ManagedWindowsVmRunning -VmName $VmName

$guestDomainPrefixes = @('WinDev2407Eval', $VmName) |
  Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
  Select-Object -Unique
$credCandidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword -DomainPrefixes $guestDomainPrefixes
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $credCandidates
$cred = $guestAccess.Credential
Write-Output ("[windows-bootstrap] using guest credential candidate {0}" -f $guestAccess.User)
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
Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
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
