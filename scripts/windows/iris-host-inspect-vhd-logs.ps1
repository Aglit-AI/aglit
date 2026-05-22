$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$vm = Get-VM -Name $vmName -ErrorAction Stop
$wasRunning = $vm.State -eq 'Running'
if ($wasRunning) {
  Stop-VM -Name $vmName -Force -Confirm:$false | Out-Null
}

$vhdPath = (Get-VMHardDiskDrive -VMName $vmName -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Path)
if (-not $vhdPath) {
  throw "Unable to resolve VHD path for $vmName"
}

$mounted = $null
try {
  $mounted = Mount-VHD -Path $vhdPath -Passthru -ErrorAction Stop
  $disk = $mounted | Get-Disk
  $volumes = $disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter }
  $osVolume = $volumes |
    Sort-Object Size -Descending |
    Select-Object -First 1
  if (-not $osVolume) {
    throw "Unable to resolve mounted OS volume for $vhdPath"
  }

  $driveRoot = "$($osVolume.DriveLetter):\"
  $runtimeProfileRoot = Join-Path $driveRoot 'Users\User'
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $userDataDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  $appRoot = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod'

  $readIfExists = {
    param([string]$Path)
    if (Test-Path -LiteralPath $Path) {
      return [string](Get-Content -LiteralPath $Path -Raw)
    }
    return $null
  }

  [ordered]@{
    vmName = $vmName
    vhdPath = $vhdPath
    mountedDrive = $driveRoot
    runtimeProfileRoot = $runtimeProfileRoot
    appExeExists = (Test-Path -LiteralPath (Join-Path $appRoot 'Aglit AI.exe'))
    startupRunnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
    startupRunner = & $readIfExists (Join-Path $startupDir 'Start Aglit AI Prod.ps1')
    startupCmdPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
    startupCmd = & $readIfExists (Join-Path $startupDir 'Start Aglit AI Prod.cmd')
    startupMarkerPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
    startupMarker = & $readIfExists (Join-Path $runtimeProfileRoot 'startup-marker.txt')
    startupStdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
    startupStdout = & $readIfExists (Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log')
    startupStderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
    startupStderr = & $readIfExists (Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log')
    systemSettingsPath = Join-Path $userDataDir 'system-settings.json'
    systemSettings = & $readIfExists (Join-Path $userDataDir 'system-settings.json')
  } | ConvertTo-Json -Depth 8
} finally {
  if ($mounted) {
    Dismount-VHD -Path $vhdPath -ErrorAction SilentlyContinue
  }
  if ($wasRunning) {
    Start-VM -Name $vmName | Out-Null
  }
}
