param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = $env:AGLIT_WINDOWS_GUEST_PASSWORD,
  [int]$WaitSeconds = 45
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrEmpty($GuestPassword)) {
  throw 'Set AGLIT_WINDOWS_GUEST_PASSWORD (or pass -GuestPassword) to the managed Windows guest password. It is stored in Apple Passwords / Keychain on Agle; see scripts/vm/windows/README.md.'
}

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

$result = Invoke-Command -VMName $VmName -Credential $cred -ArgumentList $WaitSeconds -ScriptBlock {
  param($WaitSeconds)

  $runtimeProfileRoot = 'C:\Users\User'
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $runnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $cmdPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $markerPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
  $scheduledTaskName = 'Aglit AI Prod Startup'
  $recoveryTaskName = 'Aglit AI Prod Interactive Recovery'

  $stalePowerShellDirectWorkersStopped = @()
  $osBeforeRecovery = Get-CimInstance Win32_OperatingSystem
  if ([long]$osBeforeRecovery.FreePhysicalMemory -lt (8 * 1024 * 1024)) {
    $staleBefore = (Get-Date).AddMinutes(-2)
    $powerShellDirectWorkers = @(
      Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
          $_.ProcessId -and
          $_.ProcessId -ne $PID -and
          $_.CommandLine -like '*-V2SocketServerMode*'
        }
    )
    foreach ($worker in $powerShellDirectWorkers) {
      $workerProcess = Get-Process -Id $worker.ProcessId -ErrorAction SilentlyContinue
      if (
        $workerProcess -and
        $workerProcess.StartTime -lt $staleBefore
      ) {
        $stalePowerShellDirectWorkersStopped += [pscustomobject][ordered]@{
          processId = [int]$worker.ProcessId
          startTime = $workerProcess.StartTime
          workingSet64 = [long]$workerProcess.WorkingSet64
        }
        Stop-Process -Id $worker.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
    if ($stalePowerShellDirectWorkersStopped.Count -gt 0) {
      Start-Sleep -Seconds 3
    }
  }

  $neutralAffinityMaskApplied = $null
  $configuredAffinityMask = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Machine')
  $configuredAffinityCpu = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Machine')
  if (
    [string]::IsNullOrWhiteSpace($configuredAffinityMask) -and
    [string]::IsNullOrWhiteSpace($configuredAffinityCpu)
  ) {
    $usableProcessorCount = [Math]::Min(62, [Math]::Max(1, [Environment]::ProcessorCount))
    $allProcessorMask = ([Int64]1 -shl $usableProcessorCount) - 1
    $neutralAffinityMaskApplied = '0x{0:x}' -f $allProcessorMask
    [Environment]::SetEnvironmentVariable(
      'AGLIT_MANAGED_APP_AFFINITY_MASK',
      $neutralAffinityMaskApplied,
      'Machine'
    )
  }

  $interactiveExplorer = @(
    Get-CimInstance Win32_Process -Filter "Name = 'explorer.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.SessionId -eq 1 } |
      Select-Object -First 1
  )[0]
  if ($null -eq $interactiveExplorer) {
    throw 'Managed Windows guest has no Explorer process in interactive session 1.'
  }
  $interactiveOwner = Invoke-CimMethod -InputObject $interactiveExplorer -MethodName GetOwner
  if ($interactiveOwner.ReturnValue -ne 0 -or [string]::IsNullOrWhiteSpace($interactiveOwner.User)) {
    throw "Unable to resolve the interactive session 1 owner (GetOwner=$($interactiveOwner.ReturnValue))."
  }
  $interactiveUserId = if ([string]::IsNullOrWhiteSpace($interactiveOwner.Domain)) {
    [string]$interactiveOwner.User
  } else {
    '{0}\{1}' -f $interactiveOwner.Domain, $interactiveOwner.User
  }

  foreach ($taskName in @($scheduledTaskName, $recoveryTaskName)) {
    try {
      Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    } catch {}
  }
  for ($stopAttempt = 1; $stopAttempt -le 16; $stopAttempt++) {
    $managedProcesses = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object {
          $_.ProcessId -and $_.ProcessId -ne $PID -and (
            $_.Name -ieq 'Aglit AI.exe' -or
            $_.Name -ieq 'cloudflared.exe' -or
            ($_.CommandLine -like '*Start Aglit AI Prod*') -or
            ($_.CommandLine -like '*Aglit AI Prod*')
          )
        }
    )
    if (-not $managedProcesses) {
      break
    }
    foreach ($managedProcess in $managedProcesses) {
      try {
        Stop-Process -Id $managedProcess.ProcessId -Force -ErrorAction SilentlyContinue
      } catch {}
    }
    Start-Sleep -Milliseconds 750
  }
  Start-Sleep -Seconds 2

  foreach ($path in @($markerPath, $stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }

  if (Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $recoveryTaskName -Confirm:$false
  }

  $launchMethod = 'scheduled-task-interactive-session-1'
  if (Test-Path -LiteralPath $runnerPath) {
    $taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runnerPath`""
  } elseif (Test-Path -LiteralPath $cmdPath) {
    $taskAction = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/d /c `"$cmdPath`""
  } else {
    throw "No managed Windows startup launcher found under $startupDir"
  }
  $taskTrigger = New-ScheduledTaskTrigger -AtLogOn -User $interactiveUserId
  # Preserve the normal interactive token required by Windows Graphics Capture.
  $taskPrincipal = New-ScheduledTaskPrincipal -UserId $interactiveUserId -LogonType Interactive -RunLevel Limited
  $taskSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask `
    -TaskName $scheduledTaskName `
    -Action $taskAction `
    -Trigger $taskTrigger `
    -Principal $taskPrincipal `
    -Settings $taskSettings `
    -Force | Out-Null
  $desktopPrincipal = (Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction Stop).Principal
  if ([string]$desktopPrincipal.RunLevel -ne 'Limited' -or [string]$desktopPrincipal.LogonType -ne 'Interactive') {
    throw 'Desktop startup must use a Limited interactive user token; elevation can deny Windows Graphics Capture.'
  }
  Start-ScheduledTask -TaskName $scheduledTaskName

  Start-Sleep -Seconds $WaitSeconds

  $taskInfo = try {
    Get-ScheduledTaskInfo -TaskName $scheduledTaskName |
      Select-Object LastRunTime, LastTaskResult, NumberOfMissedRuns
  } catch {
    $_.Exception.Message
  }

  [ordered]@{
    guestUser = $env:USERNAME
    interactiveUserId = $interactiveUserId
    launchMethod = $launchMethod
    runnerExists = Test-Path -LiteralPath $runnerPath
    cmdExists = Test-Path -LiteralPath $cmdPath
    taskInfo = $taskInfo
    appProcesses = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
      Select-Object Id, StartTime, SessionId, Path)
    explorerSessionIds = @(
      Get-Process -Name explorer -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty SessionId
    )
    cloudflaredProcesses = @(Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
      Select-Object Id, StartTime, SessionId, Path)
    recoveryTaskExists = [bool](Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue)
    stalePowerShellDirectWorkersStopped = @($stalePowerShellDirectWorkersStopped)
    neutralAffinityMaskApplied = $neutralAffinityMaskApplied
    freePhysicalMemoryKb = [long](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    taskState = [string](Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction SilentlyContinue).State
    taskPrincipalUserId = [string](Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction SilentlyContinue).Principal.UserId
    managedRunnerProcesses = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*Start Aglit AI Prod*' } |
        Select-Object Name, ProcessId, SessionId, ExecutablePath, CommandLine
    )
    ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.LocalPort -in 49117, 49118, 49119, 49217, 49218 } |
      Select-Object LocalPort, OwningProcess)
    markerTail = if (Test-Path -LiteralPath $markerPath) {
      @(Get-Content -LiteralPath $markerPath -Tail 40 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    stdoutTail = if (Test-Path -LiteralPath $stdoutPath) {
      @(Get-Content -LiteralPath $stdoutPath -Tail 40 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    stderrTail = if (Test-Path -LiteralPath $stderrPath) {
      @(Get-Content -LiteralPath $stderrPath -Tail 120 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
  }
}

$result | ConvertTo-Json -Depth 8
