param(
  [string]$SessionId = '77dc9c10-61b8-43b8-8f0e-9052b68f03f9'
)

$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential('User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  param($SessionId)

  $sessionRoot = "C:\Users\User\AppData\Roaming\Aglit AI\agents\aglit-agle-agent\sessions\$SessionId"
  $paths = @(
    (Join-Path $sessionRoot 'codex-cli.log'),
    (Join-Path $sessionRoot 'todo-list.json'),
    (Join-Path $sessionRoot 'timeline\chunk-000000.jsonl'),
    (Join-Path $sessionRoot 'timeline\chunk-000001.jsonl')
  )

  $toolUse = Join-Path $sessionRoot 'tool-use'
  if (Test-Path -LiteralPath $toolUse) {
    $paths += @(Get-ChildItem -LiteralPath $toolUse -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime |
      Select-Object -Last 30 |
      ForEach-Object { $_.FullName })
  }

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    sessionRoot = $sessionRoot
    exists = Test-Path -LiteralPath $sessionRoot
    files = @(
      foreach ($path in $paths) {
        if (-not (Test-Path -LiteralPath $path)) { continue }
        $item = Get-Item -LiteralPath $path
        [ordered]@{
          path = $path
          length = $item.Length
          lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
          tail = @(Get-Content -LiteralPath $path -Tail 80 -ErrorAction SilentlyContinue)
        }
      }
    )
  } | ConvertTo-Json -Depth 7
} -ArgumentList $SessionId
