$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $paths = @(
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
    'C:\Users\User\AppData\Roaming\Aglit AI (Dev)\logs\main.log',
    'C:\Users\User\aglit-force-prod-stdout.log',
    'C:\Users\User\aglit-force-prod-stderr.log',
    'C:\Users\User\aglit-launch-stdout.log',
    'C:\Users\User\aglit-launch-stderr.log'
  )

  $items = foreach ($path in $paths) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path
      [pscustomobject]@{
        Path = $path
        LastWriteTime = $item.LastWriteTime
        Length = $item.Length
        Tail = @([string[]](Get-Content -LiteralPath $path -Tail 60))
      }
    } else {
      [pscustomobject]@{
        Path = $path
        Missing = $true
      }
    }
  }

  $items | ConvertTo-Json -Depth 8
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
