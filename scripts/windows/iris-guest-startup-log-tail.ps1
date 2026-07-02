$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $paths = @(
    'C:\Users\User\startup-marker.txt',
    'C:\Users\User\aglit-startup-stdout.log',
    'C:\Users\User\aglit-startup-stderr.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log'
  )

  foreach ($path in $paths) {
    Write-Output "--- $path ---"
    if (Test-Path -LiteralPath $path) {
      Get-Content -LiteralPath $path -Tail 180
    } else {
      Write-Output 'missing'
    }
  }
}
