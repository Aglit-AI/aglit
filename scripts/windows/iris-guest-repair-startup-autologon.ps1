$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credential = New-Object System.Management.Automation.PSCredential('WinDev2407Eval\User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $credential -ScriptBlock {
  $ErrorActionPreference = 'Stop'

  $startupTaskName = 'Aglit AI Prod Startup'
  $recoveryTaskName = 'Aglit AI Prod Interactive Recovery'
  $startupScript = 'C:\Users\User\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1'
  $appExe = 'C:\Users\User\Apps\Aglit AI Prod\Aglit AI.exe'
  $managedPrivateKey = 'C:\Users\User\AppData\Roaming\Aglit AI\app-rsa-key.pem'

  if (-not (Test-Path -LiteralPath $appExe)) {
    throw "Missing packaged app: $appExe"
  }
  if (-not (Test-Path -LiteralPath $startupScript)) {
    throw "Missing startup script: $startupScript"
  }
  if (-not (Test-Path -LiteralPath $managedPrivateKey)) {
    throw "Missing managed device private key: $managedPrivateKey"
  }

  try {
    Stop-ScheduledTask -TaskName $startupTaskName -ErrorAction SilentlyContinue
  } catch {}
  try {
    Unregister-ScheduledTask -TaskName $startupTaskName -Confirm:$false -ErrorAction SilentlyContinue
  } catch {}

  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$startupScript`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User 'WINDEV2407EVAL\User'
  $principal = New-ScheduledTaskPrincipal -UserId 'User' -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $startupTaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

  try {
    Stop-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue
  } catch {}
  try {
    Unregister-ScheduledTask -TaskName $recoveryTaskName -Confirm:$false -ErrorAction SilentlyContinue
  } catch {}

  $winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Set-ItemProperty -Path $winlogon -Name AutoAdminLogon -Value '1' -Type String
  Set-ItemProperty -Path $winlogon -Name DefaultUserName -Value 'User' -Type String
  Set-ItemProperty -Path $winlogon -Name DefaultDomainName -Value 'WINDEV2407EVAL' -Type String
  Set-ItemProperty -Path $winlogon -Name DefaultPassword -Value 'REDACTED_GUEST_PASSWORD' -Type String

  $task = Get-ScheduledTask -TaskName $startupTaskName
  $info = Get-ScheduledTaskInfo -TaskName $startupTaskName
  $auto = Get-ItemProperty -Path $winlogon -Name AutoAdminLogon, DefaultUserName, DefaultDomainName, DefaultPassword
  $keyItem = Get-Item -LiteralPath $managedPrivateKey
  [ordered]@{
    stage = 'startup_autologon_repaired'
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    packagedApp = [ordered]@{
      path = $appExe
      exists = $true
    }
    managedPrivateKey = [ordered]@{
      path = $managedPrivateKey
      exists = $true
      length = [int64]$keyItem.Length
      lastWriteTimeUtc = $keyItem.LastWriteTimeUtc.ToString('o')
    }
    startupTask = [ordered]@{
      state = [string]$task.State
      userId = [string]$task.Principal.UserId
      logonType = [string]$task.Principal.LogonType
      action = (($task.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ';')
      lastTaskResult = [int]$info.LastTaskResult
    }
    recoveryTaskExists = [bool](Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue)
    autologon = [ordered]@{
      AutoAdminLogon = $auto.AutoAdminLogon
      DefaultUserName = $auto.DefaultUserName
      DefaultDomainName = $auto.DefaultDomainName
      DefaultPassword = if ($auto.DefaultPassword) { '<present>' } else { $null }
    }
  } | ConvertTo-Json -Depth 5

  shutdown.exe /r /t 5 /c 'Aglit Iris startup/autologon repair: rebooting into User console session.'
}
