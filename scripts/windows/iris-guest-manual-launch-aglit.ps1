$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $exe = 'C:\Users\aglit\Apps\Aglit AI Prod\Aglit AI.exe'
  $wd = Split-Path -Parent $exe
  $stdout = 'C:\Users\aglit\aglit-manual-launch-stdout.log'
  $stderr = 'C:\Users\aglit\aglit-manual-launch-stderr.log'

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  foreach ($path in @($stdout, $stderr)) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  }

  $cmdLine = 'set NODE_ENV=production && set "AGLIT_RUNTIME_MODE=production" && set "AGLIT_IS_PACKAGED=1" && set "AGLIT_MANAGED_DEVICE=1" && set "AGLIT_MANAGED_START_HIDDEN=1" && set "AGLIT_DISABLE_BACKGROUND_THROTTLING=1" && set "AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1" && set "AGLIT_SKIP_STARTUP_RUNTIME_ENSURE=1" && set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && set "AGLIT_REMOTE_ACCESS_DEVICE_ID=7ff0961a4b103a28" && set "AGLIT_REMOTE_ACCESS_DEVICE_NAME=Iris" && set "AGLIT_MANAGED_WORKSPACE_IDS=eb57420296775912feb0cb28e0d54daf" && "' + $exe + '" --enable-logging --v=1 --aglit-managed-start-hidden 1>"' + $stdout + '" 2>"' + $stderr + '"'
  $process = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $wd -PassThru
  Start-Sleep -Seconds 10
  $process.Refresh()

  [ordered]@{
    cmdPid = $process.Id
    cmdHasExited = $process.HasExited
    cmdExitCode = if ($process.HasExited) { $process.ExitCode } else { $null }
    appProcesses = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | ForEach-Object {
      [ordered]@{ id = $_.Id; sessionId = $_.SessionId; path = $_.Path; startTime = $_.StartTime.ToUniversalTime().ToString('o') }
    })
    stdoutTail = if (Test-Path -LiteralPath $stdout) { @(Get-Content -LiteralPath $stdout -Tail 40) } else { @() }
    stderrTail = if (Test-Path -LiteralPath $stderr) { @(Get-Content -LiteralPath $stderr -Tail 40) } else { @() }
  } | ConvertTo-Json -Depth 6
}
