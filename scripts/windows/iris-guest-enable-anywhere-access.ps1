$ErrorActionPreference = 'Stop'

$isEglitHost = $env:COMPUTERNAME -eq 'DESKTOP-M7SSBMQ'
$managedDeviceId = if ($isEglitHost) { 'ecc0ab8810cb1ebf' } else { '7ff0961a4b103a28' }
$managedDeviceName = if ($isEglitHost) { 'Eglit' } else { 'Iris' }
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Invoke-Json {
    param(
      [string]$Method,
      [string]$Url,
      [object]$Body = $null
    )

    $params = @{
      Method = $Method
      Uri = $Url
      TimeoutSec = 20
      UseBasicParsing = $true
    }

    if ($null -ne $Body) {
      $params.ContentType = 'application/json'
      $params.Body = ($Body | ConvertTo-Json -Depth 8 -Compress)
    }

    $response = Invoke-WebRequest @params
    return $response.Content | ConvertFrom-Json
  }

  $existingCloudflared = @(Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like 'cloudflared*' })
  if ($existingCloudflared.Count -eq 0) {
    Invoke-Json -Method 'PUT' -Url 'http://127.0.0.1:49117/system/user-settings' -Body @{
      enableAnywhereAccess = $false
      isDemoComputer = $true
      demoModeEnabled = $true
      remoteAccessDeviceId = $managedDeviceId
      remoteAccessDeviceName = $managedDeviceName
    } | Out-Null
    Start-Sleep -Seconds 2
  }

  $update = Invoke-Json -Method 'PUT' -Url 'http://127.0.0.1:49117/system/user-settings' -Body @{
    enableAnywhereAccess = $true
    isDemoComputer = $true
    demoModeEnabled = $true
    remoteAccessDeviceId = $managedDeviceId
    remoteAccessDeviceName = $managedDeviceName
  }

  Start-Sleep -Seconds 8

  $status = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/remote-user-access'
  $system = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/settings'
  $cloudflared = Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like 'cloudflared*' } |
    Select-Object ProcessName, Id, Path

  [pscustomobject]@{
    Update = $update
    SystemSettings = $system
    RemoteUserAccess = $status
    Cloudflared = $cloudflared
  } | ConvertTo-Json -Depth 10
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    $job = Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock -AsJob
    $completed = Wait-Job -Job $job -Timeout 45
    if (-not $completed) {
      Stop-Job -Job $job -ErrorAction SilentlyContinue
      Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
      $lastError = "Timed out waiting for $userName"
      continue
    }
    $result = Receive-Job -Job $job -ErrorAction Stop
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
    $result
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
