$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $appData = Join-Path $env:APPDATA 'Aglit AI'
  $devData = Join-Path $env:APPDATA 'Aglit AI (Dev)'
  $roots = @($appData, $devData) | Where-Object { Test-Path $_ }

  $ipcFiles = foreach ($root in $roots) {
    Get-ChildItem -Path $root -Recurse -Filter 'sdk-ipc.json' -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty FullName
  }

  $oauthFiles = foreach ($root in $roots) {
    Get-ChildItem -Path $root -Recurse -Filter 'oauth*.json' -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty FullName
  }

  $apiMentions = @()
  foreach ($root in $roots) {
    $mainLog = Join-Path $root 'logs\main.log'
    if (Test-Path $mainLog) {
      $apiMentions += Select-String `
        -Path $mainLog `
        -Pattern 'sdk-ipc|API server|listening|RemoteAccess|remote access auth not ready|cloudflared|tunnel' `
        -CaseSensitive:$false `
        -ErrorAction SilentlyContinue |
        Select-Object -Last 80 |
        ForEach-Object { $_.Line }
    }
  }

  [pscustomobject]@{
    Roots = $roots
    IpcFiles = $ipcFiles
    OauthFiles = $oauthFiles
    ApiMentions = $apiMentions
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
