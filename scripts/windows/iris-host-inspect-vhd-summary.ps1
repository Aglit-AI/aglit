$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$vm = Get-VM -Name $vmName -ErrorAction Stop
$wasRunning = $vm.State -eq 'Running'
if ($wasRunning) {
  Stop-VM -Name $vmName -Force -Confirm:$false | Out-Null
}

$vhdPath = (Get-VMHardDiskDrive -VMName $vmName -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Path)
$mounted = $null
try {
  $mounted = Mount-VHD -Path $vhdPath -Passthru -ErrorAction Stop
  $disk = $mounted | Get-Disk
  $osVolume = $disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter } | Sort-Object Size -Descending | Select-Object -First 1
  $driveRoot = "$($osVolume.DriveLetter):\"
  $runtimeProfileRoot = Join-Path $driveRoot 'Users\User'
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $userDataDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'

  function Get-TextTail {
    param([string]$Path, [int]$Lines = 20)
    if (-not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return [string](Get-Content -LiteralPath $Path -Tail $Lines)
  }

  function Get-TextRaw {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return [string](Get-Content -LiteralPath $Path -Raw)
  }

  $startupCmdPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $startupPs1Path = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $systemSettingsPath = Join-Path $userDataDir 'system-settings.json'

  [ordered]@{
    vmName = $vmName
    vhdPath = $vhdPath
    mountedDrive = $driveRoot
    startupCmdExists = (Test-Path -LiteralPath $startupCmdPath)
    startupCmd = Get-TextRaw -Path $startupCmdPath
    startupPs1Exists = (Test-Path -LiteralPath $startupPs1Path)
    startupPs1Length = if (Test-Path -LiteralPath $startupPs1Path) { (Get-Item -LiteralPath $startupPs1Path).Length } else { $null }
    systemSettingsExists = (Test-Path -LiteralPath $systemSettingsPath)
    systemSettings = Get-TextRaw -Path $systemSettingsPath
    startupMarkerTail = Get-TextTail -Path (Join-Path $runtimeProfileRoot 'startup-marker.txt')
    startupStderrTail = Get-TextTail -Path (Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log')
    startupStdoutTail = Get-TextTail -Path (Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log')
  } | ConvertTo-Json -Depth 8
} finally {
  if ($mounted) {
    Dismount-VHD -Path $vhdPath -ErrorAction SilentlyContinue
  }
  if ($wasRunning) {
    Start-VM -Name $vmName | Out-Null
  }
}
