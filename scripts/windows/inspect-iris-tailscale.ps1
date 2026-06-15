$ErrorActionPreference = 'Continue'

[ordered]@{
  host = $env:COMPUTERNAME
  service = Get-CimInstance Win32_Service |
    Where-Object { $_.Name -eq 'Tailscale' } |
    Select-Object Name,State,StartMode,PathName,StartName,ExitCode,ProcessId
  processes = @(Get-CimInstance Win32_Process |
    Where-Object { $_.Name -match 'tailscale' } |
    Select-Object ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath)
  scheduledTasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue |
    Where-Object { $_.TaskName -match 'Tailscale|tailscale' -or $_.TaskPath -match 'Tailscale|tailscale' } |
    Select-Object TaskName,TaskPath,State)
  tailscaleStatus = ((& tailscale status 2>&1) -join "`n")
  tailscaleIp = ((& tailscale ip -4 2>&1) -join "`n")
} | ConvertTo-Json -Depth 6 -Compress
