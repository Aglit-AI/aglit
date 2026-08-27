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

  return New-Object System.Management.Automation.PSCredential(
    $User,
    (ConvertTo-SecureString $Password -AsPlainText -Force)
  )
}

function Get-GuestCredentialCandidates {
  param(
    [string]$PreferredUser,
    [string]$Password
  )

  $candidates = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  foreach ($user in @($PreferredUser, 'User', 'aglit')) {
    if ([string]::IsNullOrWhiteSpace($user)) {
      continue
    }
    $normalized = $user.ToLowerInvariant()
    if ($seen.ContainsKey($normalized)) {
      continue
    }
    $seen[$normalized] = $true
    $candidates.Add([pscustomobject]@{
      User = $user
      Credential = New-GuestCredential -User $user -Password $Password
    }) | Out-Null
  }

  return $candidates
}

function Resolve-WorkingGuestCredential {
  param(
    [string]$VmName,
    [object[]]$Candidates
  )

  $errors = New-Object System.Collections.Generic.List[string]
  foreach ($candidate in $Candidates) {
    try {
      Invoke-Command -VMName $VmName -Credential $candidate.Credential -ScriptBlock { $env:USERNAME } -ErrorAction Stop | Out-Null
      return $candidate
    } catch {
      $errors.Add(("{0}: {1}" -f $candidate.User, $_.Exception.Message)) | Out-Null
    }
  }

  throw "Unable to establish PowerShell Direct session with any guest credential candidate. $($errors -join ' | ')"
}

$credCandidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $credCandidates
$cred = $guestAccess.Credential

$result = Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
  $app = Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
    Select-Object ProcessName, Id, SessionId, Path
  $cloudflared = Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
    Select-Object ProcessName, Id, SessionId, Path
  $managedRunnerProcesses = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*Start Aglit AI Prod*' } |
    Select-Object Name, ProcessId, SessionId, ExecutablePath, CommandLine
  $startupTask = Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue
  $startupTaskInfo = Get-ScheduledTaskInfo -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue
  $os = Get-CimInstance Win32_OperatingSystem
  $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -ge 49117 -and $_.LocalPort -le 49121 } |
    Select-Object LocalAddress, LocalPort, OwningProcess

  $health = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $auth = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49118/remote-access/api/auth?workspaceId=probe&deviceId=probe-device&mode=chat' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    if ($_.Exception.Response) {
      $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
      $reader.ReadToEnd()
    } else {
      "ERR: $($_.Exception.Message)"
    }
  }

  [ordered]@{
    guestUser = $using:guestAccess.User
    app = $app
    cloudflared = $cloudflared
    managedRunnerProcesses = @($managedRunnerProcesses)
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
    ports = $ports
    health = $health
    auth = $auth
    freePhysicalMemoryKb = [long]$os.FreePhysicalMemory
    totalVisibleMemoryKb = [long]$os.TotalVisibleMemorySize
    processorCount = [Environment]::ProcessorCount
    affinityMaskMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Machine')
    affinityCpuMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Machine')
    topMemoryProcesses = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Sort-Object { [uint64]$_.WorkingSetSize } -Descending |
        Select-Object -First 20 Name, ProcessId, SessionId, WorkingSetSize, PrivatePageCount, ExecutablePath, CommandLine
    )
  }
}

$result | ConvertTo-Json -Depth 6
