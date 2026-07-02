$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $task = Get-ScheduledTask -TaskName 'Aglit AI Prod Interactive Recovery' -ErrorAction SilentlyContinue
  [ordered]@{
    ok = -not [bool]$task
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    recoveryTask = if ($task) {
      [ordered]@{
        exists = $true
        taskName = [string]$task.TaskName
        state = [string]$task.State
        taskPath = [string]$task.TaskPath
      }
    } else {
      [ordered]@{ exists = $false }
    }
  } | ConvertTo-Json -Compress -Depth 4
}
