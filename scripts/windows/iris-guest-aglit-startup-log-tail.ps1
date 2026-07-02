$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $paths = @(
    'C:\Users\aglit\startup-marker.txt',
    'C:\Users\aglit\aglit-startup-stdout.log',
    'C:\Users\aglit\aglit-startup-stderr.log'
  )
  foreach ($path in $paths) {
    Write-Output "--- $path ---"
    if (Test-Path -LiteralPath $path) {
      Get-Content -LiteralPath $path -Tail 120
    } else {
      Write-Output 'missing'
    }
  }
  Write-Output '--- scheduled-task ---'
  Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue |
    Select-Object TaskName, State |
    ConvertTo-Json -Compress
  Get-ScheduledTaskInfo -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue |
    Select-Object LastRunTime, LastTaskResult, NextRunTime, NumberOfMissedRuns |
    ConvertTo-Json -Compress
}
