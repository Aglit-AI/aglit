$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  Stop-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.Name -in @('Aglit AI.exe', 'cmd.exe', 'powershell.exe') -and
      (
        $_.CommandLine -like '*Aglit AI Prod*' -or
        $_.CommandLine -like '*AGLIT_MANAGED_DEVICE*' -or
        $_.CommandLine -like '*Start Aglit AI Prod*'
      )
    } |
    ForEach-Object {
      try {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      } catch {}
    }

  Start-Sleep -Seconds 2
  [ordered]@{
    task = Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue |
      Select-Object TaskName, State
    processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -eq 'Aglit AI.exe' -or
        ($_.CommandLine -like '*Aglit AI Prod*' -and $_.Name -in @('cmd.exe', 'powershell.exe'))
      } |
      Select-Object ProcessId, Name, CommandLine)
  } | ConvertTo-Json -Depth 6
}
