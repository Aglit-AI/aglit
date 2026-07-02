$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $events = Get-WinEvent -FilterHashtable @{
    LogName = 'Application'
    StartTime = (Get-Date).AddMinutes(-45)
  } -MaxEvents 80 -ErrorAction SilentlyContinue |
    Where-Object {
      $_.ProviderName -like '*Application Error*' -or
      $_.ProviderName -like '*Windows Error Reporting*' -or
      $_.Message -like '*Aglit AI*' -or
      $_.Message -like '*Electron*' -or
      $_.Message -like '*node.dll*'
    } |
    Select-Object -First 20 TimeCreated, ProviderName, Id, LevelDisplayName, Message

  $events | ConvertTo-Json -Depth 6
}
