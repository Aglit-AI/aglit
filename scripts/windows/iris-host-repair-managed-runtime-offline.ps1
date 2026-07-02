param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$RuntimeUser = 'User',
  [string]$ManagedDeviceId = '7ff0961a4b103a28',
  [string]$ManagedDeviceName = 'Iris',
  [string]$ManagedWorkspaceIds = 'eb57420296775912feb0cb28e0d54daf',
  [string]$RuntimePayloadArchive = ''
)

$ErrorActionPreference = 'Stop'

function Copy-DirectoryContents {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Destination
  )
  if (-not (Test-Path -LiteralPath $Source)) {
    throw "Source directory does not exist: $Source"
  }
  if (-not (Test-Path -LiteralPath $Destination)) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  }
  Get-ChildItem -LiteralPath $Source -Force | ForEach-Object {
    if (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      return
    }
    if ($_.PSIsContainer) {
      $childDestination = Join-Path $Destination $_.Name
      New-Item -ItemType Directory -Path $childDestination -Force | Out-Null
      & robocopy $_.FullName $childDestination /E /XJ /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -gt 7) {
        throw "robocopy failed copying $($_.FullName) to $childDestination with exit code $LASTEXITCODE"
      }
    } else {
      Copy-Item -LiteralPath $_.FullName -Destination $Destination -Force
    }
  }
}

function Resolve-IncomingDistElectron {
  param([Parameter(Mandatory = $true)][string]$Root)
  foreach ($candidate in @(
    (Join-Path $Root 'dist-electron'),
    (Join-Path $Root 'app.asar.unpacked\dist-electron'),
    (Join-Path $Root 'resources\app.asar.unpacked\dist-electron')
  )) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  $directDesktopMain = Join-Path $Root 'desktop-app\electron\main.js'
  if (Test-Path -LiteralPath $directDesktopMain) {
    return $Root
  }
  return $null
}

function Remove-ExtractedReparsePoints {
  param([Parameter(Mandatory = $true)][string]$Root)
  Get-ChildItem -LiteralPath $Root -Force -Recurse -Attributes ReparsePoint -ErrorAction SilentlyContinue |
    Sort-Object { $_.FullName.Length } -Descending |
    ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Force -Recurse -ErrorAction SilentlyContinue
    }
}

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
$extractRoot = $null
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
  $resourcesDir = Join-Path $appRoot 'resources'
  $runtimeRoot = Join-Path $resourcesDir 'app.asar.unpacked'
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
  $settings.settings.toolApprovalMode = 'intelligent'
  $settings.settings.updatedAt = [DateTime]::UtcNow.ToString('o')
  $settings | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath $systemSettingsPath -Encoding UTF8

  $startupCmd = @'
@echo off
>> "%USERPROFILE%\startup-marker.txt" echo ===== boot %DATE% %TIME% =====
if not exist "%APPDATA%\Aglit AI" mkdir "%APPDATA%\Aglit AI"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Join-Path `$env:APPDATA 'Aglit AI\system-settings.json'; `$j = [pscustomobject]@{}; if (Test-Path -LiteralPath `$p) { try { `$raw = Get-Content -LiteralPath `$p -Raw; if (-not [string]::IsNullOrWhiteSpace(`$raw)) { `$j = `$raw | ConvertFrom-Json -Depth 50 } } catch {} }; if (-not `$j.PSObject.Properties['settings'] -or `$null -eq `$j.settings) { `$j | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{}) -Force }; `$s = `$j.settings; `$s | Add-Member -NotePropertyName enableAnywhereAccess -NotePropertyValue `$true -Force; `$s | Add-Member -NotePropertyName isDemoComputer -NotePropertyValue `$true -Force; `$s | Add-Member -NotePropertyName demoModeEnabled -NotePropertyValue `$true -Force; `$s | Add-Member -NotePropertyName toolApprovalMode -NotePropertyValue 'intelligent' -Force; `$s | Add-Member -NotePropertyName remoteAccessDeviceId -NotePropertyValue '__MANAGED_DEVICE_ID__' -Force; `$s | Add-Member -NotePropertyName remoteAccessDeviceName -NotePropertyValue '__MANAGED_DEVICE_NAME__' -Force; `$s | Add-Member -NotePropertyName updatedAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force; `$j | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath `$p -Encoding UTF8"
if exist "%USERPROFILE%\aglit-startup-stdout.log" del /f /q "%USERPROFILE%\aglit-startup-stdout.log"
if exist "%USERPROFILE%\aglit-startup-stderr.log" del /f /q "%USERPROFILE%\aglit-startup-stderr.log"
set NODE_ENV=production
set AGLIT_RUNTIME_MODE=production
set AGLIT_IS_PACKAGED=1
set AGLIT_MANAGED_DEVICE=1
set AGLIT_MANAGED_START_HIDDEN=1
set AGLIT_DISABLE_BACKGROUND_THROTTLING=1
set AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1
set AGLIT_SKIP_STARTUP_RUNTIME_ENSURE=1
set "AGLIT_RUNTIME_ROOT=%USERPROFILE%\Apps\Aglit AI Prod\resources\app.asar.unpacked"
set AGLIT_REMOTE_ACCESS_DEVICE_ID=__MANAGED_DEVICE_ID__
set AGLIT_MANAGED_DEVICE_ID=__MANAGED_DEVICE_ID__
set AGLIT_REMOTE_ACCESS_DEVICE_NAME=__MANAGED_DEVICE_NAME__
set AGLIT_MANAGED_WORKSPACE_IDS=__MANAGED_WORKSPACE_IDS__
set ELECTRON_ENABLE_LOGGING=1
set ELECTRON_ENABLE_STACK_DUMPING=1
"%USERPROFILE%\Apps\Aglit AI Prod\Aglit AI.exe" --enable-logging --v=1 --aglit-managed-start-hidden 1>>"%USERPROFILE%\aglit-startup-stdout.log" 2>>"%USERPROFILE%\aglit-startup-stderr.log"
'@
  $startupCmd = $startupCmd.Replace('__MANAGED_DEVICE_ID__', $ManagedDeviceId)
  $startupCmd = $startupCmd.Replace('__MANAGED_DEVICE_NAME__', $ManagedDeviceName)
  $startupCmd = $startupCmd.Replace('__MANAGED_WORKSPACE_IDS__', $ManagedWorkspaceIds)
  Set-Content -LiteralPath $startupCmdPath -Value $startupCmd -Encoding ASCII

  if (Test-Path -LiteralPath $startupPs1Path) {
    Remove-Item -LiteralPath $startupPs1Path -Force -ErrorAction SilentlyContinue
  }

  $payloadApplied = $false
  $incomingDistElectron = ''
  if (-not [string]::IsNullOrWhiteSpace($RuntimePayloadArchive)) {
    if (-not (Test-Path -LiteralPath $RuntimePayloadArchive -PathType Leaf)) {
      throw "Runtime payload archive not found: $RuntimePayloadArchive"
    }
    $extractRoot = Join-Path $env:TEMP ("aglit-iris-runtime-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
    & tar.exe -xf $RuntimePayloadArchive -C $extractRoot
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to extract runtime payload archive: $RuntimePayloadArchive"
    }
    Remove-ExtractedReparsePoints -Root $extractRoot
    $incomingDistElectron = Resolve-IncomingDistElectron -Root $extractRoot
    if ([string]::IsNullOrWhiteSpace($incomingDistElectron) -or -not (Test-Path -LiteralPath $incomingDistElectron)) {
      throw "Runtime payload archive is missing dist-electron: $RuntimePayloadArchive"
    }
    New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
    $destinationDistElectron = Join-Path $runtimeRoot 'dist-electron'
    if (Test-Path -LiteralPath $destinationDistElectron) {
      Remove-Item -LiteralPath $destinationDistElectron -Recurse -Force
    }
    Copy-DirectoryContents -Source $incomingDistElectron -Destination $destinationDistElectron
    foreach ($resourceName in @('workspaces', 'action-tools', 'chrome-extension', 'managed-windows-payload.json')) {
      $incoming = Join-Path $extractRoot $resourceName
      if (Test-Path -LiteralPath $incoming) {
        $destination = Join-Path $resourcesDir $resourceName
        if ((Get-Item -LiteralPath $incoming).PSIsContainer) {
          Copy-DirectoryContents -Source $incoming -Destination $destination
        } else {
          Copy-Item -LiteralPath $incoming -Destination $destination -Force
        }
      }
    }
    $payloadApplied = $true
  }

  # Avoid recursive ACL rewrites from the host namespace. The mounted guest user
  # profile already owns this tree, and host-side account names do not reliably
  # map to guest SIDs.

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
    runtimePayloadApplied = $payloadApplied
    incomingDistElectron = $incomingDistElectron
    installedElectronMainExists = (Test-Path -LiteralPath (Join-Path $runtimeRoot 'dist-electron\desktop-app\electron\main.js'))
    installedApiExists = (Test-Path -LiteralPath (Join-Path $runtimeRoot 'dist-electron\desktop-app\api\src\services\sdk\local-sdk-server.js'))
    startupCmdPath = $startupCmdPath
    startupPs1Removed = (-not (Test-Path -LiteralPath $startupPs1Path))
    systemSettingsPath = $systemSettingsPath
    managedDeviceId = $ManagedDeviceId
    managedDeviceName = $ManagedDeviceName
  } | ConvertTo-Json -Depth 6
} finally {
  if ($extractRoot -and (Test-Path -LiteralPath $extractRoot)) {
    Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($mounted) {
    Dismount-VHD -Path $vhdPath -ErrorAction SilentlyContinue
  }
  Start-VM -Name $VmName | Out-Null
}
