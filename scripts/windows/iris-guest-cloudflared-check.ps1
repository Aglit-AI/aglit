$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $binary = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\runtime\node_modules\cloudflared\bin\cloudflared.exe'
  $exists = Test-Path -LiteralPath $binary
  $version = $null
  $exitCode = $null
  if ($exists) {
    $version = & $binary --version 2>&1 | Out-String
    $exitCode = $LASTEXITCODE
  }

  [ordered]@{
    NowUtc = (Get-Date).ToUniversalTime().ToString('o')
    Binary = $binary
    Exists = $exists
    Version = if ($version) { $version.Trim() } else { $null }
    ExitCode = $exitCode
  } | ConvertTo-Json -Depth 4
}
