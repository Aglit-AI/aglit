param(
  [int]$EndpointTimeoutSec = 4,
  [int]$CredentialTimeoutSec = 25,
  [switch]$ProgressJson
)

$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('aglit', 'User', 'WinDev2407Eval\aglit', 'WinDev2407Eval\User')

function Write-GateProgress {
  param(
    [string]$Phase,
    [hashtable]$Data = @{}
  )

  if (-not $ProgressJson) {
    return
  }

  $payload = [ordered]@{
    type = 'iris-runtime-gate-progress'
    phase = $Phase
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
  }
  foreach ($key in $Data.Keys) {
    $payload[$key] = $Data[$key]
  }

  $payload | ConvertTo-Json -Compress -Depth 4
}

$scriptBlock = {
  param([int]$EndpointTimeoutSec)

  $ErrorActionPreference = 'Stop'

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

  $appProcesses = @(
    Get-CimInstance Win32_Process |
      Where-Object { $_.Name -eq 'Aglit AI.exe' } |
      ForEach-Object {
        [ordered]@{
          pid = [int]$_.ProcessId
          parentPid = [int]$_.ParentProcessId
          sessionId = [int]$_.SessionId
          path = [string]$_.ExecutablePath
          commandLine = [string]$_.CommandLine
          creationDate = [string]$_.CreationDate
        }
      }
  )

  $cloudflaredProcesses = @(
    Get-CimInstance Win32_Process |
      Where-Object { $_.Name -eq 'cloudflared.exe' } |
      ForEach-Object {
        [ordered]@{
          pid = [int]$_.ProcessId
          parentPid = [int]$_.ParentProcessId
          sessionId = [int]$_.SessionId
          path = [string]$_.ExecutablePath
          commandLine = [string]$_.CommandLine
          creationDate = [string]$_.CreationDate
        }
      }
  )

  $portOwners = @()
  foreach ($port in @(49117, 49118, 49119)) {
    $connections = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    foreach ($connection in $connections) {
      $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" -ErrorAction SilentlyContinue
      $portOwners += [ordered]@{
        port = [int]$port
        pid = [int]$connection.OwningProcess
        processName = if ($process) { [string]$process.Name } else { $null }
        sessionId = if ($process) { [int]$process.SessionId } else { $null }
        path = if ($process) { [string]$process.ExecutablePath } else { $null }
      }
    }
  }

  $recoveryTask = $null
  try {
    $task = Get-ScheduledTask -TaskName 'Aglit AI Prod Interactive Recovery' -ErrorAction Stop
    $recoveryTask = [ordered]@{
      exists = $true
      state = [string]$task.State
      taskPath = [string]$task.TaskPath
    }
  } catch {
    $recoveryTask = [ordered]@{ exists = $false }
  }

  $runtimeLog = 'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log'
  $runtimeLogInfo = $null
  if (Test-Path -LiteralPath $runtimeLog) {
    $item = Get-Item -LiteralPath $runtimeLog
    $runtimeLogInfo = [ordered]@{
      path = $runtimeLog
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      length = [int64]$item.Length
      tail = @(Get-Content -LiteralPath $runtimeLog -Tail 80)
    }
  }

  $portOwnerPids = @($portOwners | ForEach-Object { $_.pid } | Sort-Object -Unique)
  $singlePortOwner = ($portOwnerPids.Count -eq 1)
  $portsOwnedBySessionOneApp = (
    $portOwners.Count -eq 3 -and
    $singlePortOwner -and
    (@($portOwners | Where-Object {
      $_.processName -eq 'Aglit AI.exe' -and
      $_.sessionId -eq 1 -and
      $_.path -eq 'C:\Users\User\Apps\Aglit AI Prod\Aglit AI.exe'
    }).Count -eq 3)
  )

  [ordered]@{
    ok = $true
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    quser = (quser 2>&1 | Out-String).Trim()
    qwinsta = (qwinsta 2>&1 | Out-String).Trim()
    appProcesses = $appProcesses
    cloudflaredProcesses = $cloudflaredProcesses
    portOwners = $portOwners
    gates = [ordered]@{
      activeConsoleUserSessionOne = ((quser 2>&1 | Out-String) -match 'User\s+console\s+1\s+Active')
      exactlyOneOwnerForAllPorts = $singlePortOwner
      portsOwnedBySessionOneApp = $portsOwnedBySessionOneApp
      temporaryRecoveryTaskAbsent = -not [bool]$recoveryTask.exists
    }
    recoveryTask = $recoveryTask
    localHealth = Test-Endpoint 'http://127.0.0.1:49117/health'
    remoteUserAccess = Test-Endpoint 'http://127.0.0.1:49117/system/remote-user-access'
    tunnelHealth = Test-Endpoint 'http://127.0.0.1:49118/health'
    runtimeLog = $runtimeLogInfo
  } | ConvertTo-Json -Depth 8
}

function Invoke-GuestGateWithTimeout {
  param(
    [System.Management.Automation.PSCredential]$Credential
  )

  $job = Invoke-Command `
    -VMName 'Aglit-Windows-VM' `
    -Credential $Credential `
    -ScriptBlock $scriptBlock `
    -ArgumentList $EndpointTimeoutSec `
    -AsJob
  try {
    $completed = Wait-Job -Job $job -Timeout $CredentialTimeoutSec
    if (-not $completed) {
      Stop-Job -Job $job -ErrorAction SilentlyContinue
      throw "Timed out waiting ${CredentialTimeoutSec}s for PowerShell Direct guest gate."
    }

    Receive-Job -Job $job -ErrorAction Stop
  } finally {
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  }
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    Write-GateProgress -Phase 'credential_attempt' -Data @{ userName = $userName }
    $credential = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-GuestGateWithTimeout -Credential $credential
    Write-GateProgress -Phase 'complete' -Data @{ userName = $userName }
    return
  } catch {
    $lastError = $_
    Write-GateProgress -Phase 'credential_failed' -Data @{
      userName = $userName
      error = $_.Exception.Message
    }
  }
}

throw $lastError
