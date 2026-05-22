$ErrorActionPreference = 'Stop'

$managedDeviceId = '7ff0961a4b103a28'
$managedDeviceName = 'Demo Windows'
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  param(
    [string]$ManagedDeviceId,
    [string]$ManagedDeviceName
  )

  $candidatePaths = @(
    'C:\Users\User\AppData\Roaming\Aglit AI\system-settings.json',
    'C:\Users\aglit.WINDEV2407EVAL\AppData\Roaming\Aglit AI\system-settings.json',
    'C:\Users\aglit\AppData\Roaming\Aglit AI\system-settings.json'
  )

  $settingsPath = $candidatePaths | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $settingsPath) {
    throw 'Unable to find system-settings.json under expected Aglit AI user-data paths.'
  }

  $raw = Get-Content -LiteralPath $settingsPath -Raw
  $json = if ([string]::IsNullOrWhiteSpace($raw)) { @{} } else { $raw | ConvertFrom-Json -Depth 20 }
  if (-not $json.settings) {
    $json | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{})
  }

  $json.settings.remoteAccessDeviceId = $ManagedDeviceId
  $json.settings.remoteAccessDeviceName = $ManagedDeviceName
  $json.settings.isDemoComputer = $true
  $json.settings.demoModeEnabled = $true

  $json | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $settingsPath -Encoding UTF8

  $remoteUserAccess = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 5 |
    Select-Object -ExpandProperty Content

  [pscustomobject]@{
    SettingsPath = $settingsPath
    RemoteUserAccess = $remoteUserAccess
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock -ArgumentList $managedDeviceId, $managedDeviceName
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
