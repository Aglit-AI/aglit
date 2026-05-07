$ErrorActionPreference = 'Stop'

$managedDeviceId = '7ff0961a4b103a28'
$managedDeviceName = 'Demo Windows'
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  param(
    [string]$ManagedDeviceId,
    [string]$ManagedDeviceName
  )

  function Resolve-ProfileRoot([string]$UserName) {
    $usersRoot = 'C:\Users'
    $exact = Join-Path $usersRoot $UserName
    if (Test-Path -LiteralPath $exact) { return $exact }
    return Get-ChildItem -Path $usersRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ieq $UserName -or $_.Name -like "$UserName.*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }

  $winlogon = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $runtimeUser = $winlogon.DefaultUserName
  $runtimeProfileRoot = Resolve-ProfileRoot $runtimeUser
  $exe = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod\Aglit AI.exe'
  $wd = Split-Path -Parent $exe
  $stdout = Join-Path $runtimeProfileRoot 'aglit-force-prod-stdout.log'
  $stderr = Join-Path $runtimeProfileRoot 'aglit-force-prod-stderr.log'

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  foreach ($path in @($stdout, $stderr)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }

  $cmdLine = "set NODE_ENV=production && set `"AGLIT_RUNTIME_MODE=production`" && set `"AGLIT_IS_PACKAGED=1`" && set `"AGLIT_REMOTE_ACCESS_DEVICE_ID=$ManagedDeviceId`" && set `"AGLIT_REMOTE_ACCESS_DEVICE_NAME=$ManagedDeviceName`" && set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && `"$exe`" --enable-logging --v=1 1>`"$stdout`" 2>`"$stderr`""
  $launch = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $wd -PassThru

  $health = $null
  $deadline = (Get-Date).AddSeconds(60)
  do {
    Start-Sleep -Seconds 3
    $launch.Refresh()
    try {
      $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
        Select-Object -ExpandProperty Content
      break
    } catch {}
  } while ((Get-Date) -lt $deadline -and -not $launch.HasExited)

  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in 49117,49118,49119,49120,49121 } |
    Select-Object LocalPort, OwningProcess)

  [ordered]@{
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    Exe = $exe
    Launch = [ordered]@{
      Id = $launch.Id
      HasExited = $launch.HasExited
      ExitCode = $(if ($launch.HasExited) { $launch.ExitCode } else { $null })
    }
    Health = $health
    StdoutTail = if (Test-Path -LiteralPath $stdout) { @([string[]](Get-Content -LiteralPath $stdout -Tail 80)) } else { @() }
    StderrTail = if (Test-Path -LiteralPath $stderr) { @([string[]](Get-Content -LiteralPath $stderr -Tail 80)) } else { @() }
    Listen = $listen
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock -ArgumentList $managedDeviceId, $managedDeviceName
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
