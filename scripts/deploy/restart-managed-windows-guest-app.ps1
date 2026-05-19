param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [int]$WaitSeconds = 20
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

$result = Invoke-Command -VMName $VmName -Credential $cred -ArgumentList $WaitSeconds -ScriptBlock {
  param($WaitSeconds)

  $runtimeProfileRoot = 'C:\Users\User'
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $runnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $cmdPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $markerPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force
  Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2

  foreach ($path in @($markerPath, $stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }

  $launchMethod = $null
  if (Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue) {
    $launchMethod = 'scheduled-task'
    Start-ScheduledTask -TaskName 'Aglit AI Prod Startup'
  } elseif (Test-Path -LiteralPath $runnerPath) {
    $launchMethod = 'startup-runner-direct-fallback'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runnerPath
  } elseif (Test-Path -LiteralPath $cmdPath) {
    $launchMethod = 'startup-cmd-direct-fallback'
    & cmd.exe /d /c $cmdPath
  } else {
    throw "No managed Windows startup launcher found under $startupDir"
  }

  Start-Sleep -Seconds $WaitSeconds

  $taskInfo = try {
    Get-ScheduledTaskInfo -TaskName 'Aglit AI Prod Startup' |
      Select-Object LastRunTime, LastTaskResult, NumberOfMissedRuns
  } catch {
    $_.Exception.Message
  }

  [ordered]@{
    guestUser = $env:USERNAME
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
    ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.LocalPort -in 49117, 49118, 49217, 49218 } |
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
