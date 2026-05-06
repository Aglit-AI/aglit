$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  $root = 'C:\Users\aglit.WINDEV2407EVAL\Apps\Aglit AI Prod'
  $matches = Get-ChildItem -Path $root -Recurse -Directory -ErrorAction SilentlyContinue |
    Where-Object {
      $_.FullName -match 'openai' -or
      $_.FullName -match 'enterprise-workspace' -or
      $_.FullName -match 'defaults\\workspaces'
    } |
    Select-Object -First 200 -ExpandProperty FullName

  [pscustomobject]@{
    Root = $root
    Matches = @($matches)
  } | ConvertTo-Json -Depth 6
}
