$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  foreach ($path in @(
    'C:\Users\aglit\aglit-manual-launch-stdout.log',
    'C:\Users\aglit\aglit-manual-launch-stderr.log'
  )) {
    Write-Output "--- $path ---"
    if (Test-Path -LiteralPath $path) {
      [string[]](Get-Content -LiteralPath $path -Tail 120)
    } else {
      Write-Output 'missing'
    }
  }
}
