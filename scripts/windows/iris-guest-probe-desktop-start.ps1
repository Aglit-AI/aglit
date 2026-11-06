$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD)) {
  throw 'Set AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD for the original guest account.'
}
$ProgressPreference = 'SilentlyContinue'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString $env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  function Post-Json {
    param(
      [string]$Url,
      [object]$Body
    )
    $started = Get-Date
    try {
      $json = $Body | ConvertTo-Json -Depth 5
      $response = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $Url -Body $json -ContentType 'application/json' -TimeoutSec 12
      [ordered]@{
        url = $Url
        ok = $true
        status = [int]$response.StatusCode
        elapsedMs = [int]((Get-Date) - $started).TotalMilliseconds
        body = [string]$response.Content
      }
    } catch {
      [ordered]@{
        url = $Url
        ok = $false
        status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
        elapsedMs = [int]((Get-Date) - $started).TotalMilliseconds
        error = $_.Exception.Message
      }
    }
  }

  $sessionId = 'codex-iris-probe-' + [guid]::NewGuid().ToString('n')
  $body = @{
    sessionId = $sessionId
    displayId = 1
    streamTransport = 'webrtc'
    reason = 'Codex Iris local desktop start probe'
    employeeId = 'thrshld-ai-lucas-agent'
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    sessionId = $sessionId
    remoteAccess = Post-Json "http://127.0.0.1:49118/remote-access/api/chats/$sessionId/live-streams/desktop/start?workspaceId=eb57420296775912feb0cb28e0d54daf&deviceId=7ff0961a4b103a28&employeeId=thrshld-ai-lucas-agent" $body
    localApi = Post-Json "http://127.0.0.1:49117/chats/$sessionId/live-streams/desktop/start?employeeId=thrshld-ai-lucas-agent" $body
  } | ConvertTo-Json -Depth 8
}
