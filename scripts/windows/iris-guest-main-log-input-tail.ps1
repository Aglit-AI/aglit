$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $logPath = 'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log'
  if (-not (Test-Path -LiteralPath $logPath)) {
    return
  }

  Get-Content -LiteralPath $logPath -Tail 800 |
    Select-String -Pattern 'WindowsAutomation|WebRTC input|remote-desktop/webrtc/input|directDesktop|click:start|SendInput|mouseDown|mouseUp' |
    Select-Object -Last 160 |
    ForEach-Object { $_.Line }
}
