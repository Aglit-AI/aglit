param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [string]$DeviceId = '7ff0961a4b103a28',
  [string]$DeviceName = 'Demo Windows',
  [int]$WaitSeconds = 8
)

$ErrorActionPreference = 'Stop'

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  New-Object System.Management.Automation.PSCredential(
    $User,
    (ConvertTo-SecureString $Password -AsPlainText -Force)
  )
}

function Resolve-GuestCredential {
  param(
    [string]$VmName,
    [string]$PreferredUser,
    [string]$Password
  )

  $seen = @{}
  foreach ($user in @($PreferredUser, 'User', 'aglit', 'aglitvm')) {
    if ([string]::IsNullOrWhiteSpace($user)) {
      continue
    }
    $key = $user.ToLowerInvariant()
    if ($seen.ContainsKey($key)) {
      continue
    }
    $seen[$key] = $true
    $cred = New-GuestCredential -User $user -Password $Password
    try {
      Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock { $env:USERNAME } -ErrorAction Stop | Out-Null
      return $cred
    } catch {
      continue
    }
  }

  throw "Unable to establish PowerShell Direct access to $VmName with any known guest user."
}

$cred = Resolve-GuestCredential -VmName $VmName -PreferredUser $GuestUser -Password $GuestPassword

$result = Invoke-Command -VMName $VmName -Credential $cred -ArgumentList $DeviceId, $DeviceName, $WaitSeconds -ScriptBlock {
  param($DeviceId, $DeviceName, $WaitSeconds)

  $body = @{
    enableAnywhereAccess = $true
    isDemoComputer = $true
    demoModeEnabled = $true
    remoteAccessDeviceId = $DeviceId
    remoteAccessDeviceName = $DeviceName
  } | ConvertTo-Json -Depth 4 -Compress

  $update = Invoke-WebRequest -UseBasicParsing -Method PUT -Uri 'http://127.0.0.1:49117/system/user-settings' -ContentType 'application/json' -Body $body -TimeoutSec 10 |
    Select-Object -ExpandProperty Content
  Start-Sleep -Seconds $WaitSeconds
  $status = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 10 |
    Select-Object -ExpandProperty Content

  [ordered]@{
    update = $update
    status = $status
    cloudflaredProcesses = @(Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
      Select-Object Id, StartTime, SessionId, Path)
  }
}

$result | ConvertTo-Json -Depth 8
