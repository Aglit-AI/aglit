$ErrorActionPreference = 'Stop'

$scriptPath = 'C:\Users\shiki\AppData\Local\Aglit\keep-awake-v4.ps1'
if (-not (Test-Path -LiteralPath $scriptPath)) {
  throw "Missing keep-awake script: $scriptPath"
}

Unregister-ScheduledTask -TaskName 'AglitKeepAwake' -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName 'AglitKeepAwake' `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description 'Keeps allens-windows awake for remote build/deploy work.' `
  -Force | Out-Null

Start-ScheduledTask -TaskName 'AglitKeepAwake'
Get-ScheduledTask -TaskName 'AglitKeepAwake' | Select-Object TaskName,State
