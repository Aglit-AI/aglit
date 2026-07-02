$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $quser = (& quser 2>&1 | Out-String).Trim()
  $qwinsta = (& qwinsta 2>&1 | Out-String).Trim()
  $processes = @(
    Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
      Select-Object Id, SessionId, Path, StartTime
  )

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    quser = $quser
    qwinsta = $qwinsta
    processes = $processes
  } | ConvertTo-Json -Depth 5
}
