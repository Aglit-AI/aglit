param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'User',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [int]$EndpointTimeoutSec = 2,
  [int]$TailLines = 80
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$password = ConvertTo-SecureString $GuestPassword -AsPlainText -Force
$credential = New-Object System.Management.Automation.PSCredential($GuestUser, $password)

Invoke-Command -VMName $VmName -Credential $credential -ScriptBlock {
  param([int]$EndpointTimeoutSec, [int]$TailLines)

  $ErrorActionPreference = 'Continue'
  $ProgressPreference = 'SilentlyContinue'

  function Test-Endpoint {
    param([string]$Url)
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec $EndpointTimeoutSec
      return [ordered]@{
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      return [ordered]@{
        ok = $false
        status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
        error = $_.Exception.Message
      }
    }
  }

  $processes = @(
    Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
      Select-Object ProcessName, Id, SessionId, Path, StartTime
  )

  $ports = @()
  foreach ($port in @(49117, 49118, 49119, 49120)) {
    foreach ($connection in @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
      $process = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
      $ports += [ordered]@{
        port = [int]$port
        pid = [int]$connection.OwningProcess
        processName = if ($process) { [string]$process.ProcessName } else { $null }
        sessionId = if ($process) { [int]$process.SessionId } else { $null }
        path = if ($process) { [string]$process.Path } else { $null }
      }
    }
  }

  $tasks = @()
  foreach ($taskName in @('Aglit AI Prod Startup', 'Aglit AI Prod Interactive Recovery')) {
    try {
      $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
      $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
      $tasks += [ordered]@{
        taskName = $taskName
        exists = $true
        state = [string]$task.State
        triggerCount = @($task.Triggers).Count
        lastRunTime = if ($info) { [string]$info.LastRunTime } else { $null }
        lastTaskResult = if ($info) { $info.LastTaskResult } else { $null }
      }
    } catch {
      $tasks += [ordered]@{
        taskName = $taskName
        exists = $false
      }
    }
  }

  $logs = [ordered]@{}
  foreach ($path in @(
    'C:\Users\User\AppData\Roaming\Aglit AI\bootstrap.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\remote-access.log',
    'C:\Users\User\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.log',
    'C:\Users\User\aglit-startup-stdout.log',
    'C:\Users\User\aglit-startup-stderr.log'
  )) {
    if (Test-Path -LiteralPath $path -PathType Leaf) {
      $item = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
      $logs[$path] = [ordered]@{
        exists = $true
        lastWriteTimeUtc = if ($item) { $item.LastWriteTimeUtc.ToString('o') } else { $null }
        length = if ($item) { [int64]$item.Length } else { $null }
        tail = @((Get-Content -LiteralPath $path -Tail $TailLines -ErrorAction SilentlyContinue)) -join "`n"
      }
    } else {
      $logs[$path] = [ordered]@{ exists = $false }
    }
  }

  $quserText = try {
    (quser 2>&1 | Out-String).Trim()
  } catch {
    $_.Exception.Message
  }

  [ordered]@{
    ok = $true
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    quser = $quserText
    processes = $processes
    ports = $ports
    tasks = $tasks
    health = Test-Endpoint 'http://127.0.0.1:49117/health'
    remoteUserAccess = Test-Endpoint 'http://127.0.0.1:49117/system/remote-user-access'
    tunnelHealth = Test-Endpoint 'http://127.0.0.1:49118/health'
    logs = $logs
  } | ConvertTo-Json -Depth 8
} -ArgumentList $EndpointTimeoutSec, $TailLines
