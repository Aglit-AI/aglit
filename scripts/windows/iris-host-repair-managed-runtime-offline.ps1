param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$RuntimeUser = 'User',
  [string]$ManagedDeviceId = '7ff0961a4b103a28',
  [string]$ManagedDeviceName = 'Demo Windows'
)

$ErrorActionPreference = 'Stop'

$vm = Get-VM -Name $VmName -ErrorAction Stop
$wasRunning = $vm.State -eq 'Running'
if ($wasRunning) {
  Stop-VM -Name $VmName -Force -Confirm:$false | Out-Null
}

$vhdPath = (Get-VMHardDiskDrive -VMName $VmName -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Path)
if (-not $vhdPath) {
  throw "Unable to resolve VHD path for $VmName"
}

$mounted = $null
try {
  $mounted = Mount-VHD -Path $vhdPath -Passthru -ErrorAction Stop
  $disk = $mounted | Get-Disk
  $osVolume = $disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter } | Sort-Object Size -Descending | Select-Object -First 1
  if (-not $osVolume) {
    throw "Unable to resolve mounted OS volume for $vhdPath"
  }

  $driveRoot = "$($osVolume.DriveLetter):\"
  $runtimeProfileRoot = Join-Path $driveRoot "Users\$RuntimeUser"
  $appRoot = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod'
  $appExe = Join-Path $appRoot 'Aglit AI.exe'
  $appAsar = Join-Path $appRoot 'resources\app.asar'
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $startupCmdPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $startupPs1Path = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $appDataRoot = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  $systemSettingsPath = Join-Path $appDataRoot 'system-settings.json'
  $startupMarkerPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
  $startupStdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $startupStderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'

  foreach ($dir in @($startupDir, $appDataRoot)) {
    if (-not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
  }

  $settings = @{}
  if (Test-Path -LiteralPath $systemSettingsPath) {
    try {
      $raw = Get-Content -LiteralPath $systemSettingsPath -Raw -ErrorAction Stop
      if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $parsed = $raw | ConvertFrom-Json -Depth 50
        if ($parsed) {
          $settings = $parsed
        }
      }
    } catch {}
  }
  if (-not $settings.settings) {
    $settings.settings = [ordered]@{}
  }
  $settings.settings.enableAnywhereAccess = $true
  $settings.settings.isDemoComputer = $true
  $settings.settings.demoModeEnabled = $true
  $settings.settings.remoteAccessDeviceId = $ManagedDeviceId
  $settings.settings.remoteAccessDeviceName = $ManagedDeviceName
  $settings.settings.updatedAt = [DateTime]::UtcNow.ToString('o')
  $settings | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath $systemSettingsPath -Encoding UTF8

  $startupCmd = @'
@echo off
>> "%USERPROFILE%\startup-marker.txt" echo ===== boot %DATE% %TIME% =====
if not exist "%APPDATA%\Aglit AI" mkdir "%APPDATA%\Aglit AI"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Join-Path `$env:APPDATA 'Aglit AI\system-settings.json'; `$j = @{}; if (Test-Path -LiteralPath `$p) { try { `$raw = Get-Content -LiteralPath `$p -Raw; if (-not [string]::IsNullOrWhiteSpace(`$raw)) { `$j = `$raw | ConvertFrom-Json -Depth 50 } } catch {} }; if (-not `$j.settings) { `$j | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{}) }; `$j.settings.enableAnywhereAccess = `$true; `$j.settings.isDemoComputer = `$true; `$j.settings.demoModeEnabled = `$true; `$j.settings.remoteAccessDeviceId = '__MANAGED_DEVICE_ID__'; `$j.settings.remoteAccessDeviceName = '__MANAGED_DEVICE_NAME__'; `$j.settings.updatedAt = [DateTime]::UtcNow.ToString('o'); `$j | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath `$p -Encoding UTF8"
if exist "%USERPROFILE%\aglit-startup-stdout.log" del /f /q "%USERPROFILE%\aglit-startup-stdout.log"
if exist "%USERPROFILE%\aglit-startup-stderr.log" del /f /q "%USERPROFILE%\aglit-startup-stderr.log"
set NODE_ENV=production
set AGLIT_RUNTIME_MODE=production
set AGLIT_IS_PACKAGED=1
set AGLIT_REMOTE_ACCESS_DEVICE_ID=__MANAGED_DEVICE_ID__
set AGLIT_REMOTE_ACCESS_DEVICE_NAME=__MANAGED_DEVICE_NAME__
set ELECTRON_ENABLE_LOGGING=1
set ELECTRON_ENABLE_STACK_DUMPING=1
"%USERPROFILE%\Apps\Aglit AI Prod\Aglit AI.exe" --enable-logging --v=1 1>>"%USERPROFILE%\aglit-startup-stdout.log" 2>>"%USERPROFILE%\aglit-startup-stderr.log"
'@
  $startupCmd = $startupCmd.Replace('__MANAGED_DEVICE_ID__', $ManagedDeviceId)
  $startupCmd = $startupCmd.Replace('__MANAGED_DEVICE_NAME__', $ManagedDeviceName)
  Set-Content -LiteralPath $startupCmdPath -Value $startupCmd -Encoding ASCII

  if (Test-Path -LiteralPath $startupPs1Path) {
    Remove-Item -LiteralPath $startupPs1Path -Force -ErrorAction SilentlyContinue
  }

  $resourcesDir = Join-Path $appRoot 'resources'
  if (Test-Path -LiteralPath $resourcesDir) {
    & takeown.exe /F $resourcesDir /R /D Y | Out-Null
    & icacls.exe $resourcesDir /reset /T /C | Out-Null
    & icacls.exe $resourcesDir /grant:r '*S-1-5-32-545:(OI)(CI)M' /T /C | Out-Null
    & icacls.exe $resourcesDir /grant:r "${RuntimeUser}:(OI)(CI)F" /T /C | Out-Null
  }
  if (Test-Path -LiteralPath $appRoot) {
    & icacls.exe $appRoot /grant '*S-1-5-32-545:(OI)(CI)M' /T /C | Out-Null
    & icacls.exe $appRoot /grant "${RuntimeUser}:(OI)(CI)F" /T /C | Out-Null
  }

  foreach ($logPath in @($startupMarkerPath, $startupStdoutPath, $startupStderrPath)) {
    if (Test-Path -LiteralPath $logPath) {
      Remove-Item -LiteralPath $logPath -Force -ErrorAction SilentlyContinue
    }
  }

  [ordered]@{
    vmName = $VmName
    vhdPath = $vhdPath
    mountedDrive = $driveRoot
    runtimeProfileRoot = $runtimeProfileRoot
    appExeExists = (Test-Path -LiteralPath $appExe)
    appAsarExists = (Test-Path -LiteralPath $appAsar)
    startupCmdPath = $startupCmdPath
    startupPs1Removed = (-not (Test-Path -LiteralPath $startupPs1Path))
    systemSettingsPath = $systemSettingsPath
    managedDeviceId = $ManagedDeviceId
    managedDeviceName = $ManagedDeviceName
  } | ConvertTo-Json -Depth 6
} finally {
  if ($mounted) {
    Dismount-VHD -Path $vhdPath -ErrorAction SilentlyContinue
  }
  Start-VM -Name $VmName | Out-Null
}
