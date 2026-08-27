param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD'
)

$ErrorActionPreference = 'Stop'

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  New-Object System.Management.Automation.PSCredential(
    $User,
    (ConvertTo-SecureString $Password -AsPlainText -Force)
  )
}

function Resolve-GuestCredential {
  param(
    [string]$VmName,
    [string]$PreferredUser,
    [string]$Password
  )

  $seen = @{}
  foreach ($user in @($PreferredUser, 'User', 'aglit', 'aglitvm')) {
    if ([string]::IsNullOrWhiteSpace($user)) {
      continue
    }
    $key = $user.ToLowerInvariant()
    if ($seen.ContainsKey($key)) {
      continue
    }
    $seen[$key] = $true
    $cred = New-GuestCredential -User $user -Password $Password
    try {
      Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock { $env:USERNAME } -ErrorAction Stop | Out-Null
      return @{
        User = $user
        Credential = $cred
      }
    } catch {
      continue
    }
  }

  throw "Unable to establish PowerShell Direct access to $VmName with any known guest user."
}

$resolved = Resolve-GuestCredential -VmName $VmName -PreferredUser $GuestUser -Password $GuestPassword
$cred = $resolved.Credential

$result = Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
  $runtimeProfileRoot = 'C:\Users\User'
  $appDataRoot = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
  $mainLogPath = Join-Path $appDataRoot 'logs\main.log'
  $bootstrapLogPath = Join-Path $appDataRoot 'bootstrap.log'
  $tunnelsPath = Join-Path $appDataRoot 'remote-access\user-tunnels.json'
  $mappingsPath = Join-Path $appDataRoot 'remote-access\mappings.json'

  $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in 49117, 49118, 49217, 49218 } |
    Select-Object LocalPort, OwningProcess

  $health = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $remoteUserAccess = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $os = Get-CimInstance Win32_OperatingSystem
  $startupTask = Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue
  $startupTaskInfo = Get-ScheduledTaskInfo -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue

  [ordered]@{
    guestUser = $env:USERNAME
    appProcesses = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
      Select-Object ProcessName, Id, StartTime, SessionId, Path)
    cloudflaredProcesses = @(Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
      Select-Object ProcessName, Id, StartTime, SessionId, Path)
    managedRunnerProcesses = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*Start Aglit AI Prod*' } |
        Select-Object Name, ProcessId, SessionId, ExecutablePath, CommandLine
    )
    startupTask = if ($startupTask) {
      [ordered]@{
        state = [string]$startupTask.State
        principalUserId = [string]$startupTask.Principal.UserId
        principalLogonType = [string]$startupTask.Principal.LogonType
        lastRunTime = $startupTaskInfo.LastRunTime
        lastTaskResult = $startupTaskInfo.LastTaskResult
      }
    } else {
      $null
    }
    temporaryRecoveryTaskExists = [bool](Get-ScheduledTask -TaskName 'Aglit AI Prod Interactive Recovery' -ErrorAction SilentlyContinue)
    ports = @($ports)
    health = $health
    remoteUserAccess = $remoteUserAccess
    freePhysicalMemoryKb = [long]$os.FreePhysicalMemory
    totalVisibleMemoryKb = [long]$os.TotalVisibleMemorySize
    processorCount = [Environment]::ProcessorCount
    affinityMaskMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Machine')
    affinityCpuMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Machine')
    startupStdoutTail = if (Test-Path -LiteralPath $stdoutPath) {
      @(Get-Content -LiteralPath $stdoutPath -Tail 80 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    startupStderrTail = if (Test-Path -LiteralPath $stderrPath) {
      @(Get-Content -LiteralPath $stderrPath -Tail 120 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    mainLogTail = if (Test-Path -LiteralPath $mainLogPath) {
      @(Get-Content -LiteralPath $mainLogPath -Tail 120 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    bootstrapLogTail = if (Test-Path -LiteralPath $bootstrapLogPath) {
      @(Get-Content -LiteralPath $bootstrapLogPath -Tail 80 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    userTunnels = if (Test-Path -LiteralPath $tunnelsPath) {
      [string](Get-Content -LiteralPath $tunnelsPath -Raw)
    } else {
      ''
    }
    mappings = if (Test-Path -LiteralPath $mappingsPath) {
      [string](Get-Content -LiteralPath $mappingsPath -Raw)
    } else {
      ''
    }
  }
}

$result | ConvertTo-Json -Depth 8
