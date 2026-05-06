$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  $configPath = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
  $config = Get-Content -Path $configPath -Raw | ConvertFrom-Json
  $helperPath = [string]$config.helperPath
  if (-not (Test-Path $helperPath)) {
    throw "SDK helper not found: $helperPath"
  }

  function Invoke-SdkIpc {
    param(
      [string]$Method,
      [string]$Path,
      [object]$Body = $null
    )

    $request = @{
      configPath = $configPath
      timeoutMs = 15000
      request = @{
        method = $Method
        path = $Path
      }
    }

    if ($null -ne $Body) {
      $request.request.body = $Body
      $request.request.headers = @{ 'content-type' = 'application/json' }
    }

    $payload = $request | ConvertTo-Json -Depth 8 -Compress
    $result = $payload | & $helperPath
    return $result | ConvertFrom-Json
  }

  [pscustomobject]@{
    Settings = Invoke-SdkIpc -Method 'GET' -Path '/system/settings'
    UserSettings = Invoke-SdkIpc -Method 'GET' -Path '/system/user-settings'
    RemoteUserAccess = Invoke-SdkIpc -Method 'GET' -Path '/system/remote-user-access'
  } | ConvertTo-Json -Depth 10
}
