$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential('User', $password)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $sessionRoot = 'C:\Users\User\AppData\Roaming\Aglit AI\agents\aglit-agle-agent\sessions\77dc9c10-61b8-43b8-8f0e-9052b68f03f9'
  $log = Join-Path $sessionRoot 'codex-cli.log'
  [ordered]@{
    exists = Test-Path -LiteralPath $log
    path = $log
    tail = if (Test-Path -LiteralPath $log) { @(Get-Content -LiteralPath $log -Tail 100) } else { @() }
  } | ConvertTo-Json -Depth 4
}
