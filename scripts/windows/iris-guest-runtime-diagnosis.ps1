param(
  [int]$TimeoutSec = 20
)

$ErrorActionPreference = 'Stop'

function Write-JsonLine {
  param(
    [string]$Stage,
    [hashtable]$Data = @{}
  )

  $payload = [ordered]@{
    stage = $Stage
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
  }
  foreach ($key in $Data.Keys) {
    $payload[$key] = $Data[$key]
  }
  $payload | ConvertTo-Json -Depth 8 -Compress
}

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credential = New-Object System.Management.Automation.PSCredential('WinDev2407Eval\User', $password)
$startedAt = Get-Date
$job = Start-Job -ScriptBlock {
  param($Credential)
  Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $Credential -ScriptBlock {
    function Test-Endpoint {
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
          status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
          error = $_.Exception.Message
        }
      }
    }

    $processes = @(
      Get-CimInstance Win32_Process |
        Where-Object { $_.Name -in @('Aglit AI.exe', 'cloudflared.exe') } |
        Select-Object ProcessId, ParentProcessId, SessionId, Name, ExecutablePath, CommandLine, CreationDate
    )

    $portOwners = @()
    foreach ($port in @(49117, 49118, 49119)) {
      $connections = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
      foreach ($connection in $connections) {
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" -ErrorAction SilentlyContinue
        $portOwners += [ordered]@{
          port = [int]$port
          pid = [int]$connection.OwningProcess
          processName = if ($owner) { [string]$owner.Name } else { $null }
          sessionId = if ($owner) { [int]$owner.SessionId } else { $null }
          path = if ($owner) { [string]$owner.ExecutablePath } else { $null }
        }
      }
    }

    $tasks = @()
    foreach ($taskName in @('Aglit AI Prod Startup', 'Aglit AI Prod Interactive Recovery')) {
      try {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
        $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
        $tasks += [ordered]@{
          name = $taskName
          exists = $true
          state = [string]$task.State
          taskPath = [string]$task.TaskPath
          lastRunTime = if ($info) { [string]$info.LastRunTime } else { $null }
          lastTaskResult = if ($info) { [int]$info.LastTaskResult } else { $null }
          nextRunTime = if ($info) { [string]$info.NextRunTime } else { $null }
        }
      } catch {
        $tasks += [ordered]@{
          name = $taskName
          exists = $false
        }
      }
    }

    $logTails = [ordered]@{}
    foreach ($path in @(
      'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
      'C:\Users\User\AppData\Roaming\Aglit AI\logs\renderer.log',
      'C:\Users\User\aglit-startup-stdout.log',
      'C:\Users\User\aglit-startup-stderr.log',
      'C:\Users\User\aglit-install-launch-stdout.log',
      'C:\Users\User\aglit-install-launch-stderr.log'
    )) {
      if (Test-Path -LiteralPath $path) {
        $item = Get-Item -LiteralPath $path
        $logTails[$path] = [ordered]@{
          lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
          length = [int64]$item.Length
          tail = @(Get-Content -LiteralPath $path -Tail 60 -ErrorAction SilentlyContinue)
        }
      } else {
        $logTails[$path] = [ordered]@{ missing = $true }
      }
    }

    [ordered]@{
      ok = $true
      nowUtc = (Get-Date).ToUniversalTime().ToString('o')
      identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
      quser = (quser 2>&1 | Out-String).Trim()
      qwinsta = (qwinsta 2>&1 | Out-String).Trim()
      processes = $processes
      portOwners = $portOwners
      tasks = $tasks
      health = Test-Endpoint 'http://127.0.0.1:49117/health'
      tunnelHealth = Test-Endpoint 'http://127.0.0.1:49118/health'
      remoteUserAccess = Test-Endpoint 'http://127.0.0.1:49117/system/remote-user-access'
      logs = $logTails
    }
  }
} -ArgumentList $credential

if (-not (Wait-Job -Job $job -Timeout $TimeoutSec)) {
  Stop-Job -Job $job -ErrorAction SilentlyContinue
  Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  Write-JsonLine -Stage 'guest_runtime_diagnosis_timeout' -Data @{
    ok = $false
    elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
  }
  exit 124
}

try {
  $result = Receive-Job -Job $job -ErrorAction Stop
  Write-JsonLine -Stage 'guest_runtime_diagnosis' -Data @{
    ok = $true
    elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
    result = $result
  }
} catch {
  Write-JsonLine -Stage 'guest_runtime_diagnosis_error' -Data @{
    ok = $false
    elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
    error = $_.Exception.Message
  }
  exit 1
} finally {
  Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
}
