$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $exe = 'C:\Users\User\Apps\Aglit AI Prod\Aglit AI.exe'
  $wd = Split-Path -Parent $exe
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "Missing executable: $exe"
  }

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  $taskName = 'Aglit AI Prod Interactive Recovery'
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

  $cmd = @"
`$env:NODE_ENV = 'production'
`$env:AGLIT_RUNTIME_MODE = 'production'
`$env:AGLIT_IS_PACKAGED = '1'
`$env:AGLIT_MANAGED_DEVICE = '1'
`$env:AGLIT_MANAGED_START_HIDDEN = '1'
`$env:AGLIT_DISABLE_BACKGROUND_THROTTLING = '1'
`$env:AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS = '1'
`$env:AGLIT_SKIP_STARTUP_RUNTIME_ENSURE = '1'
`$env:ELECTRON_ENABLE_LOGGING = '1'
`$env:ELECTRON_ENABLE_STACK_DUMPING = '1'
Set-Location -LiteralPath '$wd'
Start-Process -FilePath '$exe' -ArgumentList '--enable-logging', '--v=1', '--aglit-managed-start-hidden' -WorkingDirectory '$wd'
"@
  $launcher = 'C:\Users\User\AppData\Local\Temp\aglit-interactive-recovery.ps1'
  Set-Content -LiteralPath $launcher -Value $cmd -Encoding UTF8
  Unblock-File -LiteralPath $launcher -ErrorAction SilentlyContinue

  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`""
  $principal = New-ScheduledTaskPrincipal -UserId 'User' -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 8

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
  } | ConvertTo-Json -Depth 5
}
