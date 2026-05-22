$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  $matches = Get-ChildItem -Path 'C:\Users' -Filter 'system-settings.json' -Recurse -ErrorAction SilentlyContinue |
    Where-Object {
      $_.FullName -match 'Aglit'
    } |
    Select-Object FullName, Length, LastWriteTime

  $matches | ConvertTo-Json -Depth 5
}
