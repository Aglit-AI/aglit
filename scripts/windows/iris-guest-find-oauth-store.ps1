$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $roots = @(
    Join-Path $env:APPDATA 'Aglit AI',
    Join-Path $env:LOCALAPPDATA 'Aglit AI',
    Join-Path $env:APPDATA 'Aglit AI (Dev)',
    Join-Path $env:LOCALAPPDATA 'Aglit AI (Dev)'
  ) | Where-Object { Test-Path $_ }

  $matches = foreach ($root in $roots) {
    Get-ChildItem -Path $root -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match 'oauth|session|storage|user' } |
      Select-Object Name, FullName, Mode, Length, LastWriteTime
  }

  [ordered]@{
    Roots = $roots
    Matches = @($matches)
  } | ConvertTo-Json -Depth 6
}
