$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Resolve-ProfileRoot([string]$UserName) {
    $exact = Join-Path 'C:\Users' $UserName
    if (Test-Path -LiteralPath $exact) { return $exact }
    Get-ChildItem -Path 'C:\Users' -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ieq $UserName -or $_.Name -like "$UserName.*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }

  $runtimeUser = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').DefaultUserName
  $runtimeProfileRoot = Resolve-ProfileRoot $runtimeUser
  $appExe = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod\Aglit AI.exe' } else { $null }
  $appRoot = if ($appExe) { Split-Path -Parent $appExe } else { $null }
  $appAsar = if ($appRoot) { Join-Path $appRoot 'resources\app.asar' } else { $null }
  $distElectronMain = if ($appRoot) { Join-Path $appRoot 'resources\app.asar.unpacked\dist-electron\desktop-app\electron\main.js' } else { $null }
  $startupFile = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.cmd' } else { $null }
  $startupRunner = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1' } else { $null }
  $startupMarker = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'startup-marker.txt' } else { $null }
  $runtimeAppData = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI' } else { $null }
  $mainLog = if ($runtimeAppData) { Join-Path $runtimeAppData 'logs\main.log' } else { $null }

  $processes = @(Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue | Select-Object ProcessName, Id, Path)
  $pids = @($processes | ForEach-Object { $_.Id })
  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.OwningProcess -in $pids -or $_.LocalPort -in 49117,49118,49119,49120,49121 } |
    Select-Object LocalPort, OwningProcess)

  [ordered]@{
    User = whoami
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    AppExe = $appExe
    AppAsarExists = if ($appAsar) { Test-Path -LiteralPath $appAsar } else { $false }
    DistElectronMainExists = if ($distElectronMain) { Test-Path -LiteralPath $distElectronMain } else { $false }
    LastBootTime = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    StartupFileExists = if ($startupFile) { Test-Path -LiteralPath $startupFile } else { $false }
    StartupRunnerExists = if ($startupRunner) { Test-Path -LiteralPath $startupRunner } else { $false }
    StartupMarkerTail = if ($startupMarker -and (Test-Path -LiteralPath $startupMarker)) { @([string[]](Get-Content -LiteralPath $startupMarker -Tail 20)) } else { @() }
    AppDataDirExists = if ($runtimeAppData) { Test-Path -LiteralPath $runtimeAppData } else { $false }
    MainLogTail = if ($mainLog -and (Test-Path -LiteralPath $mainLog)) { @([string[]](Get-Content -LiteralPath $mainLog -Tail 20)) } else { @() }
    Processes = $processes
    Listen = $listen
  } | ConvertTo-Json -Depth 6
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}
throw $lastError
