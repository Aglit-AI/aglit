$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $staleBefore = (Get-Date).AddMinutes(-2)
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.ProcessId -ne $PID -and
      $_.CommandLine -like '*-V2SocketServerMode*'
    } |
    ForEach-Object {
      $worker = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
      if ($worker -and $worker.StartTime -lt $staleBefore) {
        Stop-Process -Id $worker.Id -Force -ErrorAction SilentlyContinue
      }
    }
  Start-Sleep -Seconds 3

  $exe = 'C:\Users\User\Apps\Aglit AI Prod\Aglit AI.exe'
  $wd = Split-Path -Parent $exe
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Missing executable: $exe"
  }

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
  $taskName = 'Aglit AI Prod Startup'
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  $machineEnvironment = [ordered]@{
    NODE_ENV = 'production'
    AGLIT_RUNTIME_MODE = 'production'
    AGLIT_IS_PACKAGED = '1'
    AGLIT_MANAGED_DEVICE = '1'
    AGLIT_MANAGED_START_HIDDEN = '1'
    AGLIT_DISABLE_BACKGROUND_THROTTLING = '1'
    AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS = '1'
    AGLIT_SKIP_STARTUP_RUNTIME_ENSURE = '1'
    AGLIT_REMOTE_ACCESS_DEVICE_ID = '7ff0961a4b103a28'
    AGLIT_REMOTE_ACCESS_DEVICE_NAME = 'Iris'
    AGLIT_MANAGED_WORKSPACE_IDS = 'eb57420296775912feb0cb28e0d54daf'
    ELECTRON_ENABLE_LOGGING = '1'
    ELECTRON_ENABLE_STACK_DUMPING = '1'
  }
  foreach ($entry in $machineEnvironment.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Machine')
  }

  $action = New-ScheduledTaskAction -Execute $exe -Argument '--enable-logging --v=1 --aglit-managed-start-hidden' -WorkingDirectory $wd
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User 'User'
  $principal = New-ScheduledTaskPrincipal -UserId 'User' -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 12
  $startupTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    quser = (& quser 2>&1 | Out-String).Trim()
    processes = @(
      Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
        Select-Object Id, SessionId, Path, StartTime
    )
    ports = @(
      Get-NetTCPConnection -LocalPort 49117,49118,49119 -State Listen -ErrorAction SilentlyContinue |
        Select-Object LocalPort, OwningProcess
    )
    startupTaskState = if ($startupTask) { [string]$startupTask.State } else { $null }
  } | ConvertTo-Json -Depth 5
}
