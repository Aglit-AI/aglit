$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    try {
      return (Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json)
    } catch {
      return @{
        parseError = $_.Exception.Message
        path = $Path
      }
    }
  }

  function Invoke-Json {
    param(
      [string]$Method,
      [string]$Url
    )

    $response = Invoke-WebRequest -Method $Method -Uri $Url -TimeoutSec 20 -UseBasicParsing
    return $response.Content | ConvertFrom-Json
  }

  $appData = [Environment]::GetFolderPath('ApplicationData')
  $candidatePaths = @(
    (Join-Path $appData 'Aglit AI\\system-settings.json'),
    (Join-Path $appData 'Aglit AI (Dev)\\system-settings.json'),
    'C:\Users\User\AppData\Roaming\Aglit AI\system-settings.json',
    'C:\Users\aglit.WINDEV2407EVAL\AppData\Roaming\Aglit AI\system-settings.json'
  )

  $files = foreach ($path in $candidatePaths | Select-Object -Unique) {
    [pscustomobject]@{
      path = $path
      exists = Test-Path -LiteralPath $path
      json = Read-JsonFile -Path $path
    }
  }

  [pscustomobject]@{
    appData = $appData
    files = $files
    apiSystemSettings = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/settings'
    apiRemoteUserAccess = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/remote-user-access'
  } | ConvertTo-Json -Depth 10
}
