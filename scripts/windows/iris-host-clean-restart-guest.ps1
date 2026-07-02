param(
  [string]$VmName = 'Aglit-Windows-VM',
  [int]$ShutdownTimeoutSec = 90,
  [int]$StartTimeoutSec = 90
)

$ErrorActionPreference = 'Stop'

function Write-JsonLine {
  param(
    [string]$Stage,
    [hashtable]$Data = @{}
  )

  $payload = [ordered]@{
    stage = $Stage
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
  }
  foreach ($key in $Data.Keys) {
    $payload[$key] = $Data[$key]
  }
  $payload | ConvertTo-Json -Compress -Depth 5
}

$vm = Get-VM -Name $VmName -ErrorAction Stop
Write-JsonLine -Stage 'before' -Data @{
  name = $vm.Name
  state = [string]$vm.State
  status = [string]$vm.Status
  uptimeSeconds = [int64]$vm.Uptime.TotalSeconds
}

if ($vm.State -ne 'Off') {
  Stop-VM -Name $VmName -Shutdown -ErrorAction Stop
  $deadline = (Get-Date).AddSeconds($ShutdownTimeoutSec)
  do {
    Start-Sleep -Seconds 2
    $vm = Get-VM -Name $VmName -ErrorAction Stop
    Write-JsonLine -Stage 'shutdown_wait' -Data @{ state = [string]$vm.State }
    if ($vm.State -eq 'Off') {
      break
    }
  } while ((Get-Date) -lt $deadline)

  if ($vm.State -ne 'Off') {
    throw "Clean shutdown timed out after ${ShutdownTimeoutSec}s; VM state=$($vm.State)."
  }
}

Start-VM -Name $VmName -ErrorAction Stop
$deadline = (Get-Date).AddSeconds($StartTimeoutSec)
do {
  Start-Sleep -Seconds 2
  $vm = Get-VM -Name $VmName -ErrorAction Stop
  $heartbeat = Get-VMIntegrationService -VMName $VmName -Name Heartbeat -ErrorAction SilentlyContinue
  Write-JsonLine -Stage 'startup_wait' -Data @{
    state = [string]$vm.State
    status = [string]$vm.Status
    heartbeat = if ($heartbeat) { [string]$heartbeat.PrimaryStatusDescription } else { $null }
  }
  if ($vm.State -eq 'Running' -and [string]$heartbeat.PrimaryStatusDescription -eq 'OK') {
    break
  }
} while ((Get-Date) -lt $deadline)

$vm = Get-VM -Name $VmName -ErrorAction Stop
$services = @(
  Get-VMIntegrationService -VMName $VmName |
    Select-Object Name, Enabled, PrimaryStatusDescription, SecondaryStatusDescription
)
Write-JsonLine -Stage 'after' -Data @{
  name = $vm.Name
  state = [string]$vm.State
  status = [string]$vm.Status
  uptimeSeconds = [int64]$vm.Uptime.TotalSeconds
  integrationServices = $services
}
