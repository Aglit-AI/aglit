param(
  [int]$PsDirectTimeoutSec = 10,
  [switch]$SkipPsDirect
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

  $payload | ConvertTo-Json -Compress -Depth 8
}

Write-JsonLine -Stage 'host_ssh_ok' -Data @{
  computerName = $env:COMPUTERNAME
  userName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
}

$vm = Get-VM -Name 'Aglit-Windows-VM' -ErrorAction Stop
Write-JsonLine -Stage 'vm_state' -Data @{
  name = $vm.Name
  state = [string]$vm.State
  status = [string]$vm.Status
  uptimeSeconds = [int64]$vm.Uptime.TotalSeconds
  memoryAssigned = [int64]$vm.MemoryAssigned
}

$integrationServices = @(
  Get-VMIntegrationService -VMName 'Aglit-Windows-VM' |
    Select-Object Name, Enabled, PrimaryStatusDescription, SecondaryStatusDescription
)
Write-JsonLine -Stage 'vm_integration_services' -Data @{
  services = $integrationServices
}

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit', 'WinDev2407Eval\User', 'WinDev2407Eval\aglit')
$psDirectResults = @()

if ($SkipPsDirect) {
  Write-JsonLine -Stage 'summary' -Data @{
    ok = $false
    skippedPsDirect = $true
    reason = 'PSDirect skipped by caller.'
  }
  return
}

foreach ($userName in $credentialCandidates) {
  Write-JsonLine -Stage 'psdirect_attempt' -Data @{ userName = $userName }
  $startedAt = Get-Date
  $credential = New-Object System.Management.Automation.PSCredential($userName, $password)
  $job = Start-Job -ScriptBlock {
    param($Credential)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $Credential -ScriptBlock {
      [ordered]@{
        computerName = $env:COMPUTERNAME
        userName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        nowUtc = (Get-Date).ToUniversalTime().ToString('o')
      }
    }
  } -ArgumentList $credential

  try {
    $completed = Wait-Job -Job $job -Timeout $PsDirectTimeoutSec
    if (-not $completed) {
      Stop-Job -Job $job -ErrorAction SilentlyContinue
      $result = [ordered]@{
        userName = $userName
        ok = $false
        timedOut = $true
        elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      }
      $psDirectResults += $result
      Write-JsonLine -Stage 'psdirect_timeout' -Data $result
      continue
    }

    $guestResult = Receive-Job -Job $job -ErrorAction Stop
    $result = [ordered]@{
      userName = $userName
      ok = $true
      timedOut = $false
      elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      result = $guestResult
    }
    $psDirectResults += $result
    Write-JsonLine -Stage 'psdirect_ok' -Data $result
    break
  } catch {
    $result = [ordered]@{
      userName = $userName
      ok = $false
      timedOut = $false
      elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      error = $_.Exception.Message
    }
    $psDirectResults += $result
    Write-JsonLine -Stage 'psdirect_error' -Data $result
  } finally {
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  }
}

Write-JsonLine -Stage 'summary' -Data @{
  ok = [bool](@($psDirectResults | Where-Object { $_.ok }).Count -gt 0)
  psDirectResults = $psDirectResults
}
