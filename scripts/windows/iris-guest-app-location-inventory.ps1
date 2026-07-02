$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  Get-ChildItem -Path 'C:\Users' -Directory -ErrorAction Stop |
    ForEach-Object {
      $path = Join-Path $_.FullName 'Apps\Aglit AI Prod\Aglit AI.exe'
      [ordered]@{
        user = $_.Name
        exists = Test-Path -LiteralPath $path
        path = $path
      }
    } |
    ConvertTo-Json -Depth 4
}
