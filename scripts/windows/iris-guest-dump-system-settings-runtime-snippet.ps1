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

  $lines = Get-Content -Path $path
  $start = 335
  $end = 355
  $snippet = for ($i = $start; $i -le $end; $i++) {
    if ($i -lt $lines.Length) {
      [pscustomobject]@{
        LineNumber = $i + 1
        Text = $lines[$i]
      }
    }
  }

  [pscustomobject]@{
    Path = $path
    Exists = $true
    Snippet = $snippet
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
