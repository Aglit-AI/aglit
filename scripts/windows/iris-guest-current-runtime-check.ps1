param(
  [int]$EndpointTimeoutSec = 3
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credential = New-Object System.Management.Automation.PSCredential('User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $credential -ScriptBlock {
  param([int]$EndpointTimeoutSec)

  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  function Test-Endpoint {
    param([string]$Url)
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec $EndpointTimeoutSec
      [ordered]@{
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      [ordered]@{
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

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    quser = (quser 2>&1 | Out-String).Trim()
    appProcesses = $appProcesses
    portOwners = $portOwners
    recoveryTask = $recoveryTask
    localHealth = Test-Endpoint 'http://127.0.0.1:49117/health'
    remoteUserAccess = Test-Endpoint 'http://127.0.0.1:49117/system/remote-user-access'
    tunnelHealth = Test-Endpoint 'http://127.0.0.1:49118/health'
  } | ConvertTo-Json -Depth 8
} -ArgumentList $EndpointTimeoutSec
