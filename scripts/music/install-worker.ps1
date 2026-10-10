param([Parameter(Mandatory=$true)][string]$WorkerRoot,[Parameter(Mandatory=$true)][string]$PythonPath)
$ErrorActionPreference='Stop'
$script=Join-Path $WorkerRoot 'worker.py'; $config=Join-Path $WorkerRoot 'worker-config.json'
if(!(Test-Path $script) -or !(Test-Path $config) -or !(Test-Path $PythonPath)){throw 'Worker files/environment missing'}
$parsed=Get-Content $config -Raw | ConvertFrom-Json
if($parsed.origin -ne 'https://console.aglit.ai' -or !(Test-Path $parsed.private_key)){throw 'Invalid production worker configuration'}
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute $PythonPath -Argument ('"'+$script+'" --config "'+$config+'"') -WorkingDirectory $WorkerRoot
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$name='Aglit Music GPU Worker'
$previous=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($previous -and $previous.State -eq 'Running'){throw 'Worker already running; stop this exact task deliberately before upgrading'}
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State
