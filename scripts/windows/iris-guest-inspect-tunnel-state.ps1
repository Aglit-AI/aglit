$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $appRoot = Join-Path $root 'Apps\Aglit AI Prod'

  function Try-Get {
    param([string]$Url)
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 10
      return [ordered]@{
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      return [ordered]@{
        ok = $false
        error = $_.Exception.Message
        status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
      }
    }
  }

  $processes = @(
    Get-CimInstance Win32_Process |
      Where-Object { $_.Name -in @('Aglit AI.exe', 'cloudflared.exe') } |
      Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, CreationDate
  )

  $tunnelFiles = @()
  foreach ($base in @($appData, $appRoot, $root)) {
    if (-not (Test-Path -LiteralPath $base)) { continue }
    $tunnelFiles += Get-ChildItem -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -match 'tunnel|cloudflare|remote-access|remoteUserAccess|remote-user-access' -or
        $_.FullName -match 'remote-access'
      } |
      Select-Object -First 120 FullName, Length, LastWriteTimeUtc
  }

  $trycloudflareMentions = @()
  $runtimeLogs = [ordered]@{}
  foreach ($path in @(
    (Join-Path $appData 'logs\main.log'),
    (Join-Path $root 'aglit-startup-stdout.log'),
    (Join-Path $root 'aglit-startup-stderr.log'),
    (Join-Path $root 'aglit-install-launch-stdout.log'),
    (Join-Path $root 'aglit-install-launch-stderr.log'),
    (Join-Path $root 'startup-marker.txt'),
    (Join-Path $root 'aglit-force-prod-stdout.log'),
    (Join-Path $root 'aglit-force-prod-stderr.log')
  )) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path
      $runtimeLogs[$path] = [ordered]@{
        lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
        length = $item.Length
        tail = @(Get-Content -LiteralPath $path -Tail 80)
      }
      $trycloudflareMentions += Select-String -LiteralPath $path -Pattern 'trycloudflare|cloudflared|tunnel|remote access' -CaseSensitive:$false -ErrorAction SilentlyContinue |
        Select-Object -Last 120 |
        ForEach-Object { "$path :: $($_.Line)" }
    }
  }

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    processes = $processes
    status = Try-Get 'http://127.0.0.1:49117/system/remote-user-access'
    health = Try-Get 'http://127.0.0.1:49117/health'
    tunnelHealth = Try-Get 'http://127.0.0.1:49118/health'
    tunnelFiles = $tunnelFiles
    runtimeLogs = $runtimeLogs
    trycloudflareMentions = $trycloudflareMentions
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
