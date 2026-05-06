$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  function Invoke-Json {
    param(
      [string]$Method,
      [string]$Url,
      [object]$Body = $null
    )

    $params = @{
      Method = $Method
      Uri = $Url
      TimeoutSec = 15
      UseBasicParsing = $true
    }

    if ($null -ne $Body) {
      $params.ContentType = 'application/json'
      $params.Body = ($Body | ConvertTo-Json -Depth 8 -Compress)
    }

    $response = Invoke-WebRequest @params
    return $response.Content | ConvertFrom-Json
  }

  [pscustomobject]@{
    SystemSettings = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/settings'
    UserSettings = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/user-settings'
    RemoteUserAccess = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/remote-user-access'
  } | ConvertTo-Json -Depth 10
}
