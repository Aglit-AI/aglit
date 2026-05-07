$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $pattern = @(
    'WebRTC',
    'webrtc',
    'live-stream',
    'LiveStream',
    'desktop/start',
    'session-assets',
    'tools/execute',
    'RemoteDesktop'
  )
  $last = 180
  $logPath = 'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log'
  if (-not (Test-Path -LiteralPath $logPath)) {
    return (@{
      path = $logPath
      exists = $false
    } | ConvertTo-Json -Depth 4)
  }

  $matches = Select-String -LiteralPath $logPath -Pattern $pattern | Select-Object -Last $last
  return (@{
    path = $logPath
    exists = $true
    lastWriteTime = (Get-Item -LiteralPath $logPath).LastWriteTimeUtc.ToString('o')
    patterns = $pattern
    lines = @($matches | ForEach-Object { $_.Line })
  } | ConvertTo-Json -Depth 6)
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
