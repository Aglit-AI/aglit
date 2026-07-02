$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $result = [ordered]@{
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    health = $null
    healthError = $null
    files = @()
  }

  try {
    $result.health = (Invoke-WebRequest `
      -UseBasicParsing `
      -TimeoutSec 10 `
      -Uri 'http://127.0.0.1:49118/remote-access/api/health').Content
  } catch {
    $result.healthError = $_.Exception.Message
  }

  $paths = @(
    'C:\Users\User\Apps\Aglit AI Prod\resources\app\dist-electron\desktop-app\build-info.json',
    'C:\Users\User\Apps\Aglit AI Prod\resources\app\build-info.json',
    'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\build-info.json',
    'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json',
    'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\desktop-app\build-info.json'
  )

  foreach ($path in $paths) {
    $exists = Test-Path -LiteralPath $path
    $result.files += [ordered]@{
      path = $path
      exists = $exists
      content = if ($exists) { Get-Content -LiteralPath $path -Raw } else { $null }
    }
  }

  $result | ConvertTo-Json -Depth 6
}
