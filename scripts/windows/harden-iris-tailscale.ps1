param(
  [string]$WifiProfileName = 'Aglit Labs Device Farm'
)

$ErrorActionPreference = 'Continue'

$tailscaleDir = Join-Path $env:ProgramData 'Tailscale'
$ensureScript = Join-Path $tailscaleDir 'ensure-tailscale-host.ps1'
$watchdogScript = Join-Path $tailscaleDir 'watchdog.ps1'
$logDir = Join-Path $env:ProgramData 'Aglit'
$keepAwakeDir = Join-Path $env:USERPROFILE 'Scripts'
$keepAwakeScript = Join-Path $keepAwakeDir 'aglit-keep-awake.ps1'

New-Item -ItemType Directory -Force -Path $tailscaleDir, $logDir, $keepAwakeDir | Out-Null

$ensureBody = @'
param()

$ErrorActionPreference = 'Continue'
$Log = 'C:\ProgramData\Tailscale\ensure.log'
$Tail = 'C:\Program Files\Tailscale\tailscale.exe'
$Stamp = Get-Date -Format s

function Write-EnsureLog($Message) {
  "[$Stamp] $Message" | Out-File $Log -Append
}

Write-EnsureLog 'START ensure'

try {
  Set-Service -Name Tailscale -StartupType Automatic -ErrorAction SilentlyContinue
  sc.exe failure Tailscale reset= 60 actions= restart/1000/restart/5000/restart/15000 | Out-Null
  sc.exe failureflag Tailscale 1 | Out-Null
  Start-Service -Name Tailscale -ErrorAction SilentlyContinue
} catch {
  Write-EnsureLog "service recovery setup failed: $($_.Exception.Message)"
}

try {
  Set-Service -Name sshd -StartupType Automatic -ErrorAction SilentlyContinue
  sc.exe failure sshd reset= 60 actions= restart/1000/restart/5000/restart/15000 | Out-Null
  sc.exe failureflag sshd 1 | Out-Null
  Start-Service -Name sshd -ErrorAction SilentlyContinue
} catch {
  Write-EnsureLog "sshd recovery setup failed: $($_.Exception.Message)"
}

Start-Sleep -Seconds 8

try {
  & $Tail up --accept-routes --accept-dns 2>&1 | Out-Null
} catch {
  Write-EnsureLog "tailscale up failed: $($_.Exception.Message)"
}

try {
  $statusRaw = & $Tail status --json 2>&1
  $status = $statusRaw | ConvertFrom-Json -ErrorAction Stop
  Write-EnsureLog "BackendState=$($status.BackendState)"
} catch {
  Write-EnsureLog 'status unavailable'
}

Write-EnsureLog 'DONE'
'@

$watchdogBody = @'
param()

$ErrorActionPreference = 'Continue'
$Tail = 'C:\Program Files\Tailscale\tailscale.exe'
$Log = 'C:\ProgramData\Tailscale\watchdog.log'
$Stamp = Get-Date -Format s

function Write-WatchdogLog($Message) {
  "[$Stamp] $Message" | Out-File $Log -Append
}

function Get-TailscaledMainProcesses {
  @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Name -eq 'tailscaled.exe' -and
      ($_.CommandLine -notmatch '\s/subproc\s')
    })
}

Write-WatchdogLog 'check'

$service = Get-CimInstance Win32_Service -Filter "Name='Tailscale'" -ErrorAction SilentlyContinue
if (-not $service -or $service.State -ne 'Running') {
  Write-WatchdogLog 'Tailscale service not running; starting'
  Start-Service -Name Tailscale -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 8
}

$mainProcesses = Get-TailscaledMainProcesses
if ($mainProcesses.Count -gt 1) {
  $servicePid = (Get-CimInstance Win32_Service -Filter "Name='Tailscale'" -ErrorAction SilentlyContinue).ProcessId
  $keepPid = if ($servicePid) {
    $servicePid
  } else {
    ($mainProcesses | Sort-Object ProcessId | Select-Object -First 1).ProcessId
  }
  $mainProcesses |
    Where-Object { $_.ProcessId -ne $keepPid } |
    ForEach-Object {
      Write-WatchdogLog "stopping duplicate main tailscaled pid=$($_.ProcessId)"
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
  Start-Sleep -Seconds 5
}

$backendState = $null
$needsRecovery = $false
try {
  $raw = & $Tail status --json 2>&1
  $json = $raw | ConvertFrom-Json -ErrorAction Stop
  $backendState = $json.BackendState
  $needsRecovery = -not $backendState -or $backendState -in @('NoState', 'Starting')
} catch {
  $needsRecovery = $true
}

if ($needsRecovery) {
  Write-WatchdogLog "unhealthy BackendState=$backendState; restarting service"
  Restart-Service -Name Tailscale -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 15
  try {
    & $Tail up --accept-routes --accept-dns 2>&1 | Out-Null
  } catch {}
  try {
    $after = (& $Tail status --json 2>&1) | ConvertFrom-Json -ErrorAction Stop
    Write-WatchdogLog "after recovery BackendState=$($after.BackendState)"
  } catch {
    Write-WatchdogLog 'after recovery status unavailable'
  }
} else {
  Write-WatchdogLog "ok BackendState=$backendState"
}
'@

$keepAwakeBody = @'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class NativePower {
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint esFlags);
}
"@

$ES_CONTINUOUS = 0x80000000
$ES_SYSTEM_REQUIRED = 0x00000001
$ES_DISPLAY_REQUIRED = 0x00000002
$ES_AWAYMODE_REQUIRED = 0x00000040

while ($true) {
  [NativePower]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED -bor $ES_DISPLAY_REQUIRED -bor $ES_AWAYMODE_REQUIRED) | Out-Null
  Start-Sleep -Seconds 20
}
'@

Set-Content -Path $ensureScript -Value $ensureBody -Encoding UTF8
Set-Content -Path $watchdogScript -Value $watchdogBody -Encoding UTF8
Set-Content -Path $keepAwakeScript -Value $keepAwakeBody -Encoding UTF8

try {
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change standby-timeout-dc 0 | Out-Null
  powercfg /change monitor-timeout-ac 0 | Out-Null
  powercfg /change monitor-timeout-dc 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-dc 0 | Out-Null
  powercfg /hibernate off | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
} catch {}

try {
  $wifiProfiles = @(netsh wlan show profiles 2>$null)
  if ($wifiProfiles -join "`n" -match [regex]::Escape($WifiProfileName)) {
    netsh wlan set profileparameter name="$WifiProfileName" connectionmode=auto | Out-Null
  }
} catch {}

try {
  Disable-ScheduledTask -TaskName 'TailscaleClientWatchdog' -ErrorAction SilentlyContinue | Out-Null
  Disable-ScheduledTask -TaskName 'TailscaleEnsureBoot' -ErrorAction SilentlyContinue | Out-Null
} catch {}

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest
$ensureAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$ensureScript`""
$ensureTriggers = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -AtLogOn)
)
Register-ScheduledTask -TaskName 'TailscaleBootEnsure' -Action $ensureAction -Trigger $ensureTriggers -Principal $principal -Force | Out-Null

$watchdogAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$watchdogScript`""
$watchdogTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration ([TimeSpan]::MaxValue)
Register-ScheduledTask -TaskName 'TailscaleWatchdog' -Action $watchdogAction -Trigger $watchdogTrigger -Principal $principal -Force | Out-Null

$keepAwakeAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$keepAwakeScript`""
$keepAwakeTrigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName 'Aglit Keep Awake' -Action $keepAwakeAction -Trigger $keepAwakeTrigger -Principal $principal -Force | Out-Null

Start-ScheduledTask -TaskName 'Aglit Keep Awake' -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName 'TailscaleBootEnsure' -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName 'TailscaleWatchdog' -ErrorAction SilentlyContinue

Start-Sleep -Seconds 5

[ordered]@{
  host = $env:COMPUTERNAME
  services = @(Get-Service -Name Tailscale,sshd -ErrorAction SilentlyContinue | Select-Object Name,Status,StartType)
  tasks = @(Get-ScheduledTask -TaskName 'Aglit Keep Awake','TailscaleBootEnsure','TailscaleEnsureBoot','TailscaleWatchdog','TailscaleClientWatchdog' -ErrorAction SilentlyContinue | Select-Object TaskName,State)
  tailscaleProcesses = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'tailscale' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine)
  tailscaleStatus = ((& 'C:\Program Files\Tailscale\tailscale.exe' status 2>&1) -join "`n")
  tailscaleIp = ((& 'C:\Program Files\Tailscale\tailscale.exe' ip -4 2>&1) -join "`n")
} | ConvertTo-Json -Depth 6 -Compress
