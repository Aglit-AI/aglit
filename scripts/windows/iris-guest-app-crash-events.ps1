$ErrorActionPreference = 'Stop'
$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential('User', $password)
Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $events = Get-WinEvent -FilterHashtable @{
    LogName = 'Application'
    StartTime = (Get-Date).AddHours(-2)
  } -ErrorAction SilentlyContinue |
    Where-Object {
      $_.ProviderName -in @('Application Error', 'Windows Error Reporting', '.NET Runtime') -or
      $_.Message -match 'Aglit|Electron|app.asar|node'
    } |
    Select-Object -First 30 TimeCreated, ProviderName, Id, LevelDisplayName, Message

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    events = @($events)
  } | ConvertTo-Json -Depth 6
}
