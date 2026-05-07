$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $root = 'C:\Users\User'
  $appRoot = Join-Path $root 'Apps\Aglit AI Prod'
  $exe = Join-Path $appRoot 'Aglit AI.exe'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $logs = Join-Path $appData 'logs'
  $startupRunner = Join-Path $root 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1'

  Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  foreach ($path in @(
    (Join-Path $appData 'bootstrap.log'),
    (Join-Path $logs 'startup-profile.jsonl'),
    (Join-Path $logs 'main.log'),
    (Join-Path $root 'aglit-startup-stdout.log'),
    (Join-Path $root 'aglit-startup-stderr.log'),
    (Join-Path $root 'aglit-install-launch-stdout.log'),
    (Join-Path $root 'aglit-install-launch-stderr.log'),
    (Join-Path $env:TEMP 'aglit-early-main-error.log')
  )) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }

  if (Test-Path -LiteralPath $startupRunner) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startupRunner
  } else {
    $cmdLine = "set NODE_ENV=production && set `"AGLIT_RUNTIME_MODE=production`" && set `"AGLIT_IS_PACKAGED=1`" && set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && set `"AGLIT_REMOTE_ACCESS_DEVICE_ID=7ff0961a4b103a28`" && set `"AGLIT_REMOTE_ACCESS_DEVICE_NAME=Demo Windows`" && set `"AGLIT_BOOTSTRAP_LOG_PATH=$appData\bootstrap.log`" && `"$exe`" --enable-logging --v=1 1>`"$root\aglit-install-launch-stdout.log`" 2>`"$root\aglit-install-launch-stderr.log`""
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $appRoot | Out-Null
  }

  $deadline = (Get-Date).AddSeconds(75)
  $checks = @()
  do {
    $listen = @(
      Get-NetTCPConnection -LocalPort 49117,49118,49120 -State Listen -ErrorAction SilentlyContinue |
        Select-Object LocalPort, OwningProcess
    )
    $processes = @(
      Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
        Select-Object ProcessName, Id, Path
    )
    $checks += [ordered]@{
      t = (Get-Date).ToUniversalTime().ToString('o')
      listen = $listen
      processes = $processes
    }
    if (($listen | Where-Object { $_.LocalPort -eq 49117 })) {
      break
    }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)

  function Try-Get {
    param([string]$Url)
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 5
      return [ordered]@{
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      return [ordered]@{
        ok = $false
        error = $_.Exception.Message
      }
    }
  }

  function Read-Tail {
    param([string]$Path, [int]$Lines = 80)
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{ path = $Path; exists = $false }
    }
    $item = Get-Item -LiteralPath $Path
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      tail = @([string[]](Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue))
    }
  }

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    checks = $checks
    health = Try-Get 'http://127.0.0.1:49117/health'
    remoteUserAccess = Try-Get 'http://127.0.0.1:49117/system/remote-user-access'
    traces = [ordered]@{
      bootstrapLog = Read-Tail -Path (Join-Path $appData 'bootstrap.log') -Lines 80
      startupProfile = Read-Tail -Path (Join-Path $logs 'startup-profile.jsonl') -Lines 140
      mainLog = Read-Tail -Path (Join-Path $logs 'main.log') -Lines 80
      startupStdout = Read-Tail -Path (Join-Path $root 'aglit-startup-stdout.log') -Lines 80
      startupStderr = Read-Tail -Path (Join-Path $root 'aglit-startup-stderr.log') -Lines 80
      installStdout = Read-Tail -Path (Join-Path $root 'aglit-install-launch-stdout.log') -Lines 80
      installStderr = Read-Tail -Path (Join-Path $root 'aglit-install-launch-stderr.log') -Lines 80
      earlyMainError = Read-Tail -Path (Join-Path $env:TEMP 'aglit-early-main-error.log') -Lines 80
    }
  } | ConvertTo-Json -Depth 9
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
