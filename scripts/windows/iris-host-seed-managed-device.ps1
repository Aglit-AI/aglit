param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$RuntimeUser = 'User',
  [string]$ManagedDeviceId = '7ff0961a4b103a28',
  [string]$ManagedDeviceName = 'Demo Windows',
  [switch]$RestartGuest
)

$ErrorActionPreference = 'Stop'

$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface'
}

$runtimeProfileRoot = "C:\Users\$RuntimeUser"
$startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
$startupRunnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
$startupScriptPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'

$hostTempRoot = Join-Path $env:TEMP ("aglit-managed-seed-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $hostTempRoot -Force | Out-Null

try {
  $hostRunnerPath = Join-Path $hostTempRoot 'Start Aglit AI Prod.ps1'
  $hostCmdPath = Join-Path $hostTempRoot 'Start Aglit AI Prod.cmd'

  $startupPowerShell = @'
$ErrorActionPreference = 'Continue'
$managedDeviceId = '__MANAGED_DEVICE_ID__'
$managedDeviceName = '__MANAGED_DEVICE_NAME__'
$runtimeProfileRoot = $env:USERPROFILE
$appDataRoot = Join-Path $env:APPDATA 'Aglit AI'
$settingsPath = Join-Path $appDataRoot 'system-settings.json'
$startupLogPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
$stdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
$stderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
$appRoot = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod'
$exePath = Join-Path $appRoot 'Aglit AI.exe'

function Add-StartupLog {
  param([string]$Message)
  try {
    Add-Content -LiteralPath $startupLogPath -Value $Message
  } catch {}
}

Add-StartupLog "===== boot $(Get-Date -Format o) ====="
Add-StartupLog ("userprofile=" + $runtimeProfileRoot)
Add-StartupLog ("settings-path=" + $settingsPath)
Add-StartupLog ("exe-exists=" + (Test-Path -LiteralPath $exePath))
Add-StartupLog ("wd-exists=" + (Test-Path -LiteralPath $appRoot))

try {
  if (-not (Test-Path -LiteralPath $appDataRoot)) {
    New-Item -ItemType Directory -Path $appDataRoot -Force | Out-Null
  }

  $json = $null
  if (Test-Path -LiteralPath $settingsPath) {
    try {
      $raw = Get-Content -LiteralPath $settingsPath -Raw -ErrorAction Stop
      if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $json = $raw | ConvertFrom-Json -Depth 50
      }
    } catch {
      Add-StartupLog ("settings-read-error=" + $_.Exception.Message)
    }
  }
  if ($null -eq $json) {
    $json = [pscustomobject]@{}
  }
  if (-not $json.PSObject.Properties['settings']) {
    $json | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{})
  }

  $json.settings.enableAnywhereAccess = $true
  $json.settings.isDemoComputer = $true
  $json.settings.demoModeEnabled = $true
  $json.settings.remoteAccessDeviceId = $managedDeviceId
  $json.settings.remoteAccessDeviceName = $managedDeviceName
  $json.settings.updatedAt = [DateTime]::UtcNow.ToString('o')

  $json | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath $settingsPath -Encoding UTF8
  Add-StartupLog ("seeded-device-id=" + $managedDeviceId)
  Add-StartupLog ("seeded-device-name=" + $managedDeviceName)
} catch {
  Add-StartupLog ("settings-write-error=" + $_.Exception.Message)
}

try {
  foreach ($path in @($stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }
  $env:NODE_ENV = 'production'
  $env:AGLIT_RUNTIME_MODE = 'production'
  $env:AGLIT_IS_PACKAGED = '1'
  $env:AGLIT_REMOTE_ACCESS_DEVICE_ID = $managedDeviceId
  $env:AGLIT_REMOTE_ACCESS_DEVICE_NAME = $managedDeviceName
  $env:ELECTRON_ENABLE_LOGGING = '1'
  $env:ELECTRON_ENABLE_STACK_DUMPING = '1'

  $p = Start-Process -FilePath $exePath -ArgumentList '--enable-logging', '--v=1' -WorkingDirectory $appRoot -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru
  Add-StartupLog ("pid=" + $p.Id)
  Start-Sleep -Seconds 15
  $p.Refresh()
  Add-StartupLog ("hasExited=" + $p.HasExited)
  if ($p.HasExited) {
    Add-StartupLog ("exitCode=" + $p.ExitCode)
  }
} catch {
  Add-StartupLog ("start-error=" + $_.Exception.Message)
}

try {
  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | ForEach-Object {
    Add-StartupLog ("proc=" + $_.Id)
  }
} catch {}
try {
  Get-NetTCPConnection -LocalPort 49117,49118,49119,49120,49121 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Add-StartupLog ("listen=" + $_.LocalPort + ":" + $_.OwningProcess)
  }
} catch {}
'@

  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_ID__', $ManagedDeviceId.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_NAME__', $ManagedDeviceName.Replace("'", "''"))
  Set-Content -LiteralPath $hostRunnerPath -Value $startupPowerShell -Encoding UTF8

  $startupCmd = @"
@echo off
>> "%USERPROFILE%\startup-marker.txt" echo ===== boot %DATE% %TIME% =====
powershell -NoProfile -ExecutionPolicy Bypass -File "$startupRunnerPath"
"@
  Set-Content -LiteralPath $hostCmdPath -Value $startupCmd -Encoding ASCII

  Copy-VMFile -Name $VmName -SourcePath $hostRunnerPath -DestinationPath $startupRunnerPath -CreateFullPath -FileSource Host -Force
  Copy-VMFile -Name $VmName -SourcePath $hostCmdPath -DestinationPath $startupScriptPath -CreateFullPath -FileSource Host -Force

  if ($RestartGuest) {
    Restart-VM -Name $VmName -Force -Confirm:$false | Out-Null
  }

  [ordered]@{
    vmName = $VmName
    runtimeUser = $RuntimeUser
    runtimeProfileRoot = $runtimeProfileRoot
    startupRunnerPath = $startupRunnerPath
    startupScriptPath = $startupScriptPath
    managedDeviceId = $ManagedDeviceId
    managedDeviceName = $ManagedDeviceName
    restarted = [bool]$RestartGuest
  } | ConvertTo-Json -Depth 4
} finally {
  Remove-Item -LiteralPath $hostTempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
