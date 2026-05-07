$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $path = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\dist-electron\desktop-app\api\src\services\system-settings-service.js'
  if (-not (Test-Path $path)) {
    [pscustomobject]@{
      Path = $path
      Exists = $false
    } | ConvertTo-Json -Depth 6
    return
  }

  $matches = Select-String -Path $path -Pattern 'remoteAccessDeviceId|remoteAccessDeviceName' |
    Select-Object LineNumber, Line

  [pscustomobject]@{
    Path = $path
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
