$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  $ipcPath = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
  if (-not (Test-Path $ipcPath)) {
    throw "IPC file not found: $ipcPath"
  }
  Get-Content -Path $ipcPath -Raw
}
