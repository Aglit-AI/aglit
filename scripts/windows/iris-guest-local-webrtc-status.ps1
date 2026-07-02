$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  function Get-Endpoint {
    param([string]$Path)
    $url = "http://127.0.0.1:49117$Path"
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 5
      [ordered]@{
        path = $Path
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      [ordered]@{
        path = $Path
        ok = $false
        status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { $null }
        error = $_.Exception.Message
      }
    }
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    host = Get-Endpoint '/chats/remote-desktop/webrtc/host'
    sessions = Get-Endpoint '/chats/remote-desktop/webrtc/sessions?since=0'
  } | ConvertTo-Json -Depth 8
}
