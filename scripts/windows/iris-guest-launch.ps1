$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Resolve-ProfileRoot([string]$UserName) {
    $usersRoot = 'C:\Users'
    $exact = Join-Path $usersRoot $UserName
    if (Test-Path -LiteralPath $exact) {
      return $exact
    }
    return Get-ChildItem -Path $usersRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ieq $UserName -or $_.Name -like "$UserName.*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }

  $winlogon = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $runtimeUser = $winlogon.DefaultUserName
  $runtimeProfileRoot = Resolve-ProfileRoot $runtimeUser
  $startupFile = if ($runtimeProfileRoot) {
    Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.cmd'
  } else {
    $null
  }
  $startupMarker = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'startup-marker.txt' } else { $null }
  $exe = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod\Aglit AI.exe' } else { $null }

  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
    throw "Aglit executable not found: $exe"
  }

  if ($startupMarker -and (Test-Path -LiteralPath $startupMarker)) {
    Remove-Item -LiteralPath $startupMarker -Force -ErrorAction SilentlyContinue
  }
  $appRoot = Split-Path -Parent $exe
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-launch-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-launch-stderr.log'
  foreach ($path in @($stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }
  $cmdLine = "set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && `"$exe`" --enable-logging --v=1 1>`"$stdoutPath`" 2>`"$stderrPath`""
  $launch = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $appRoot -PassThru
  $health = $null
  $deadline = (Get-Date).AddSeconds(45)
  do {
    Start-Sleep -Seconds 3
    $launch.Refresh()
    try {
      $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
        Select-Object -ExpandProperty Content
      break
    } catch {}
  } while ((Get-Date) -lt $deadline -and -not $launch.HasExited)

  $appProcess = @(Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
      Select-Object ProcessName, Id, Path)
  $appIds = @($appProcess | ForEach-Object { $_.Id })
  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.OwningProcess -in $appIds -or $_.LocalPort -in 49117,49118,49119,49120,49121 } |
      Select-Object LocalAddress, LocalPort, OwningProcess)

  [ordered]@{
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    Exe = $exe
    StdoutPath = $stdoutPath
    StdoutTail = if (Test-Path -LiteralPath $stdoutPath) { @([string[]](Get-Content -LiteralPath $stdoutPath -Tail 40)) } else { @() }
    StderrPath = $stderrPath
    StderrTail = if (Test-Path -LiteralPath $stderrPath) { @([string[]](Get-Content -LiteralPath $stderrPath -Tail 40)) } else { @() }
    StartupContent = if ($startupFile -and (Test-Path -LiteralPath $startupFile)) { [string](Get-Content -LiteralPath $startupFile -Raw) } else { $null }
    StartupMarkerTail = if ($startupMarker -and (Test-Path -LiteralPath $startupMarker)) { @([string[]](Get-Content -LiteralPath $startupMarker -Tail 40)) } else { @() }
    Launch = [ordered]@{
      Id = $launch.Id
      HasExited = $launch.HasExited
      ExitCode = $(if ($launch.HasExited) { $launch.ExitCode } else { $null })
    }
    Health = $health
    RecentAppEvents = @(
      Get-WinEvent -FilterHashtable @{
        LogName = 'Application'
        StartTime = (Get-Date).AddMinutes(-5)
      } -ErrorAction SilentlyContinue |
        Where-Object {
          $_.ProviderName -in @('Application Error', 'Windows Error Reporting', '.NET Runtime') -or
          $_.Message -like '*Aglit AI*'
        } |
        Select-Object -First 10 TimeCreated, ProviderName, Id, LevelDisplayName, Message
    )
    Processes = $appProcess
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
