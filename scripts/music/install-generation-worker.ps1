param([Parameter(Mandatory=$true)][string]$WorkerRoot,[Parameter(Mandatory=$true)][string]$NodePath)
$ErrorActionPreference='Stop'
$script=Join-Path $WorkerRoot 'generation-worker.cjs';$config=Join-Path $WorkerRoot 'generation-config.json'
if(!(Test-Path $script) -or !(Test-Path $config) -or !(Test-Path $NodePath)){throw 'Generation adapter files missing'}
$parsed=Get-Content $config -Raw|ConvertFrom-Json
if($parsed.device_id -ne 'ac89116073c26299' -or $parsed.agent_id -ne 'aglit-joe-agent' -or $parsed.port -ne 49117){throw 'Generation adapter is restricted to the Joe pilot'}
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute $NodePath -Argument ('"'+$script+'" "'+$config+'"') -WorkingDirectory $WorkerRoot
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$name='Aglit Music Generation Worker'
$previous=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if($previous -and $previous.State -eq 'Running'){throw 'Stop this exact task before upgrading'}
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force|Out-Null
Start-ScheduledTask -TaskName $name
Get-ScheduledTask -TaskName $name | Select-Object TaskName,State
