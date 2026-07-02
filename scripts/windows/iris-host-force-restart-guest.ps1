param(
  [string]$VmName = 'Aglit-Windows-VM',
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
  $payload | ConvertTo-Json -Compress -Depth 6
}

$vm = Get-VM -Name $VmName -ErrorAction Stop
Write-JsonLine -Stage 'before' -Data @{
  name = $vm.Name
  state = [string]$vm.State
  status = [string]$vm.Status
  uptimeSeconds = [int64]$vm.Uptime.TotalSeconds
}

if ($vm.State -ne 'Off') {
  Stop-VM -Name $VmName -TurnOff -Force -ErrorAction Stop
}

do {
  Start-Sleep -Seconds 1
  $vm = Get-VM -Name $VmName -ErrorAction Stop
} while ($vm.State -ne 'Off')
Write-JsonLine -Stage 'off' -Data @{ state = [string]$vm.State }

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
