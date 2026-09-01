$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('aglit', 'User')
$scriptBlock = {
  $roots = @(Get-ChildItem -LiteralPath 'C:\Users' -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notin @('All Users', 'Default', 'Default User', 'Public') } |
    ForEach-Object { $_.FullName })

  $paths = @()
  foreach ($root in $roots) {
    $paths += @(
      (Join-Path $root 'aglit-startup-stdout.log'),
      (Join-Path $root 'aglit-startup-stderr.log'),
      (Join-Path $root 'aglit-install-launch-stdout.log'),
      (Join-Path $root 'aglit-install-launch-stderr.log'),
      (Join-Path $root 'aglit-force-prod-stdout.log'),
      (Join-Path $root 'aglit-force-prod-stderr.log'),
      (Join-Path $root 'aglit-manual-launch-stdout.log'),
      (Join-Path $root 'aglit-manual-launch-stderr.log'),
      (Join-Path $root 'AppData\Roaming\Aglit AI\logs\main.log')
    )
  }

  $result = [ordered]@{}
  foreach ($path in $paths) {
    if (-not (Test-Path -LiteralPath $path)) {
      $result[$path] = [ordered]@{
        exists = $false
        lines = @()
      }
      continue
    }
    $item = Get-Item -LiteralPath $path
    $result[$path] = [ordered]@{
      exists = $true
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      length = $item.Length
      # Materialize file lines as plain strings before crossing the PowerShell
      # Direct boundary. Otherwise remoting serializes FileInfo/provider state
      # for every line and turns a small log tail into megabytes of CLIXML.
      text = ((Get-Content -LiteralPath $path -Tail 220 -ErrorAction SilentlyContinue |
        ForEach-Object { [string]$_ }) -join [Environment]::NewLine)
    }
  }

  $processes = Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' -or $_.ProcessName -eq 'node' } |
    Select-Object Id, SessionId, ProcessName, Path, StartTime

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    processes = $processes
    logs = $result
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
