$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $paths = @(
    'C:\Users\User\aglit-startup-stdout.log',
    'C:\Users\User\aglit-startup-stderr.log',
    'C:\Users\User\aglit-manual-launch-stdout.log',
    'C:\Users\User\aglit-manual-launch-stderr.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\renderer.log'
  )
  $entries = foreach ($path in $paths) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $item = Get-Item -LiteralPath $path
    [ordered]@{
      path = $path
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      length = $item.Length
      tail = @(Get-Content -LiteralPath $path -Tail 80 -ErrorAction SilentlyContinue)
    }
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    logs = @($entries)
  } | ConvertTo-Json -Depth 5
}
