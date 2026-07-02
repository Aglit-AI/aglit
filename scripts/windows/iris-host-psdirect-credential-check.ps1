param(
  [int]$TimeoutSec = 8
)

$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit', 'WinDev2407Eval\User', 'WinDev2407Eval\aglit')
$rows = @()

foreach ($userName in $credentialCandidates) {
  $credential = New-Object System.Management.Automation.PSCredential($userName, $password)
  $startedAt = Get-Date
  $job = Start-Job -ScriptBlock {
    param($Credential)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $Credential -ScriptBlock {
      [ordered]@{
        computerName = $env:COMPUTERNAME
        userName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
      }
    }
  } -ArgumentList $credential

  try {
    $completed = Wait-Job -Job $job -Timeout $TimeoutSec
    if (-not $completed) {
      Stop-Job -Job $job -ErrorAction SilentlyContinue
      $rows += [ordered]@{
        userName = $userName
        ok = $false
        timedOut = $true
        elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      }
      continue
    }

    $result = Receive-Job -Job $job -ErrorAction Stop
    $rows += [ordered]@{
      userName = $userName
      ok = $true
      timedOut = $false
      elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      result = $result
    }
  } catch {
    $rows += [ordered]@{
      userName = $userName
      ok = $false
      timedOut = $false
      elapsedMs = [int]((Get-Date) - $startedAt).TotalMilliseconds
      error = $_.Exception.Message
    }
  } finally {
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  }
}

$rows | ConvertTo-Json -Depth 5
