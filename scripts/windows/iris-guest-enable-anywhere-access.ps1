$ErrorActionPreference = 'Stop'

$managedDeviceId = '7ff0961a4b103a28'
$managedDeviceName = 'Demo Windows'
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
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
