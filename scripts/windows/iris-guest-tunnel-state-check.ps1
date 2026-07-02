$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $root = 'C:\Users\User\AppData\Roaming\Aglit AI'
  $remoteAccess = Join-Path $root 'remote-access'
  $logs = Join-Path $root 'logs'

  $processes = Get-CimInstance Win32_Process |
    Where-Object { $_.Name -match 'cloudflared|Aglit AI' } |
    Select-Object ProcessId, ParentProcessId, Name, CommandLine

  $files = Get-ChildItem -LiteralPath $remoteAccess -Force -ErrorAction SilentlyContinue |
    Select-Object Name, Length, LastWriteTime

  $userTunnelsPath = Join-Path $remoteAccess 'user-tunnels.json'
  $userTunnels = if (Test-Path -LiteralPath $userTunnelsPath) {
    Get-Content -LiteralPath $userTunnelsPath -Raw
  } else {
    $null
  }

  $logMatches = @()
  foreach ($path in @(
    (Join-Path $logs 'main.log'),
    (Join-Path $logs 'api.log'),
    (Join-Path $logs 'startup-profile.jsonl'),
    (Join-Path $root 'aglit-startup-stderr.log')
  )) {
    if (-not (Test-Path -LiteralPath $path)) { continue }
    $tailPath = Join-Path $env:TEMP ("aglit-tail-" + [System.IO.Path]::GetFileName($path) + ".txt")
    Get-Content -LiteralPath $path -Tail 500 -ErrorAction SilentlyContinue | Set-Content -LiteralPath $tailPath -Encoding UTF8
    $matches = Select-String -LiteralPath $tailPath -Pattern 'cf-named|cloudflared|UserRemoteAccess|RemoteAccess|tunnel|connector|49118|502|530|error|failed' -CaseSensitive:$false |
      Select-Object -Last 80 |
      ForEach-Object { $_.Line }
    Remove-Item -LiteralPath $tailPath -Force -ErrorAction SilentlyContinue
    if ($matches) {
      $logMatches += [ordered]@{
        Path = $path
        Tail = $matches
      }
    }
  }

  [ordered]@{
    NowUtc = (Get-Date).ToUniversalTime().ToString('o')
    Processes = $processes
    RemoteAccessFiles = $files
    UserTunnels = $userTunnels
    LogMatches = $logMatches
  } | ConvertTo-Json -Depth 8
}
