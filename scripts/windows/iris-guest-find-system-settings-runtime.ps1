$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $basePath = 'C:\Users\User\Apps\Aglit AI Prod\resources'
  $matches = Get-ChildItem -Path $basePath -Recurse -File -Filter 'system-settings-service.js' -ErrorAction SilentlyContinue |
    Select-Object -First 20 FullName

  [pscustomobject]@{
    BasePath = $basePath
    Matches = $matches
  } | ConvertTo-Json -Depth 6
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
