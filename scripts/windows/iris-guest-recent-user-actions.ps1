$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $root = 'C:\Users\User\AppData\Roaming\Aglit AI\sessions'
  if (-not (Test-Path -LiteralPath $root)) {
    return
  }

  $cutoff = (Get-Date).ToUniversalTime().AddMinutes(-10)
  Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTimeUtc -ge $cutoff } |
    Select-Object -First 30 |
    ForEach-Object {
      $sessionDir = $_
      $actions = Join-Path $sessionDir.FullName 'user-actions.json'
      if (Test-Path -LiteralPath $actions) {
        [ordered]@{
          sessionId = $sessionDir.Name
          sessionLastWriteTime = $sessionDir.LastWriteTimeUtc.ToString('o')
          userActionsLastWriteTime = (Get-Item -LiteralPath $actions).LastWriteTimeUtc.ToString('o')
          tail = @(Get-Content -LiteralPath $actions -Tail 80)
        }
      }
    } |
    Sort-Object userActionsLastWriteTime -Descending |
    Select-Object -First 10 |
    ConvertTo-Json -Depth 6
}
