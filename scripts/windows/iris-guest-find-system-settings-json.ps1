$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $roots = @(
    'C:\Users\User\AppData\Roaming',
    'C:\Users\aglit.WINDEV2407EVAL\AppData\Roaming',
    'C:\Users\aglit\AppData\Roaming'
  ) | Where-Object { Test-Path $_ }

  $matches = foreach ($root in $roots) {
    Get-ChildItem -Path $root -Recurse -File -Filter 'system-settings.json' -ErrorAction SilentlyContinue |
      Select-Object FullName
  }

  [pscustomobject]@{
    Roots = $roots
    Matches = $matches | Select-Object -First 20
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
