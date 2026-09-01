param(
  [string]$VmName = 'Aglit-Windows-VM'
)

$ErrorActionPreference = 'Stop'

function Test-Port {
  param(
    [string]$Address,
    [int]$Port
  )

  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $async = $client.BeginConnect($Address, $Port, $null, $null)
    $ok = $async.AsyncWaitHandle.WaitOne(1500, $false)
    if ($ok) {
      $client.EndConnect($async)
    }
    $client.Close()
    return [ordered]@{
      address = $Address
      port = $Port
      reachable = [bool]$ok
    }
  } catch {
    return [ordered]@{
      address = $Address
      port = $Port
      reachable = $false
      error = $_.Exception.Message
    }
  }
}

$vm = Get-VM -Name $VmName -ErrorAction Stop
$services = @(Get-VMIntegrationService -VMName $VmName |
  Select-Object Name, Enabled, PrimaryStatusDescription, SecondaryStatusDescription)
$adapters = @(Get-VMNetworkAdapter -VMName $VmName |
  Select-Object Name, Status, SwitchName, MacAddress, IPAddresses)

$guestIps = @(
  $adapters |
    ForEach-Object { $_.IPAddresses } |
    Where-Object { $_ -and $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -notmatch '^169\.254\.' } |
    Select-Object -Unique
)

$portChecks = @()
foreach ($ip in $guestIps) {
  # Include guest-management fallbacks so recovery can avoid a VM reboot when
  # PowerShell Direct is temporarily unhealthy.
  foreach ($port in @(22, 135, 445, 5985, 5986, 49117, 49118, 49119)) {
    $portChecks += Test-Port -Address $ip -Port $port
  }
}

$recentEvents = @()
foreach ($logName in @('Microsoft-Windows-Hyper-V-Worker-Admin', 'Microsoft-Windows-Hyper-V-VMMS-Admin')) {
  try {
    $recentEvents += Get-WinEvent -FilterHashtable @{ LogName = $logName; StartTime = (Get-Date).AddMinutes(-30) } -ErrorAction SilentlyContinue |
      Where-Object { $_.Message -like "*$VmName*" } |
      Select-Object -First 20 TimeCreated, LogName, Id, LevelDisplayName, Message
  } catch {}
}

[ordered]@{
  nowUtc = (Get-Date).ToUniversalTime().ToString('o')
  host = $env:COMPUTERNAME
  vm = ($vm | Select-Object Name, State, Status, Uptime, CPUUsage, MemoryAssigned, MemoryDemand, AutomaticStartAction, AutomaticStopAction, Generation)
  services = $services
  adapters = $adapters
  guestIps = $guestIps
  guestPortChecks = $portChecks
  recentEvents = $recentEvents
} | ConvertTo-Json -Depth 8
