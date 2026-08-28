$ErrorActionPreference = 'Stop'
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $root = 'C:\Users\User'
  $paths = @(
    (Join-Path $root 'startup-marker.txt'),
    (Join-Path $root 'aglit-startup-stdout.log'),
    (Join-Path $root 'aglit-startup-stderr.log'),
    (Join-Path $root 'aglit-install-launch-stdout.log'),
    (Join-Path $root 'aglit-install-launch-stderr.log'),
    (Join-Path $root 'AppData\Roaming\Aglit AI\logs\main.log')
  )
  $logs = [ordered]@{}
  foreach ($path in $paths) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path
      $logs[$path] = [ordered]@{
        exists = $true
        lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
        length = $item.Length
        tail = @(Get-Content -LiteralPath $path -Tail 50 | ForEach-Object { [string]$_ })
      }
    } else {
      $logs[$path] = [ordered]@{ exists = $false }
    }
  }
  $processes = @(Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
    Select-Object Id, ProcessName, Path)
  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    processes = $processes
    logs = $logs
  } | ConvertTo-Json -Depth 6
}
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
