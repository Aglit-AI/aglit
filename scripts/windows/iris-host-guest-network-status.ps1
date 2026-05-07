$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$adapter = Get-VMNetworkAdapter -VMName $vmName -ErrorAction Stop
$ipCandidates = @($adapter.IPAddresses | Where-Object {
  $_ -match '^\d{1,3}(\.\d{1,3}){3}$' -and $_ -notlike '169.254.*'
})

$results = @()
foreach ($ip in $ipCandidates) {
  $health = $null
  $remoteAccess = $null
  $healthError = $null
  $remoteAccessError = $null

  try {
    $health = Invoke-WebRequest -UseBasicParsing -Uri "http://${ip}:49117/health" -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    $healthError = $_.Exception.Message
  }

  try {
    $remoteAccess = Invoke-WebRequest -UseBasicParsing -Uri "http://${ip}:49117/system/remote-user-access" -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    $remoteAccessError = $_.Exception.Message
  }

  $results += [ordered]@{
    ip = $ip
    health = $health
    healthError = $healthError
    remoteUserAccess = $remoteAccess
    remoteUserAccessError = $remoteAccessError
  }
}

[ordered]@{
  vmName = $vmName
  ipCandidates = $ipCandidates
  results = $results
} | ConvertTo-Json -Depth 8
