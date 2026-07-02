$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $ports = @(49117, 49118, 49119)
  $rows = @()
  foreach ($port in $ports) {
    $connections = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    foreach ($connection in $connections) {
      $process = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
      $rows += [ordered]@{
        port = $port
        pid = $connection.OwningProcess
        processName = $process.ProcessName
        path = $process.Path
        sessionId = $process.SessionId
      }
    }
  }
  $rows | ConvertTo-Json -Depth 4
}
