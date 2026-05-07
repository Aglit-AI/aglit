$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $basePath = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked'
  if (-not (Test-Path $basePath)) {
    [pscustomobject]@{
      BasePath = $basePath
      Exists = $false
    } | ConvertTo-Json -Depth 6
    return
  }

  $matches = Get-ChildItem -Path $basePath -Recurse -File -Include *.js |
    Select-String -Pattern 'remoteAccessDeviceId' |
    Select-Object -First 20 Path, LineNumber, Line

  [pscustomobject]@{
    BasePath = $basePath
    Exists = $true
    Matches = $matches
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
