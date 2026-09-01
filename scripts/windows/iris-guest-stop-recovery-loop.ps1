param([switch]$StopApp)

$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ArgumentList ([bool]$StopApp) -ScriptBlock {
  param([bool]$StopApp)
  foreach ($taskName in @('Aglit AI Prod Interactive Recovery')) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  }
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Name -in @('powershell.exe', 'cmd.exe') -and
      $_.CommandLine -match 'aglit-interactive-recovery|Start Aglit AI Prod'
    } |
    ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
  if ($StopApp) {
    Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
      Stop-Process -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    remaining = @(
      Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
        Select-Object Id, SessionId, Path
    )
  } | ConvertTo-Json -Depth 4
}
