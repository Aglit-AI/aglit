$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  function Invoke-Raw($url) {
    try {
      $response = Invoke-WebRequest -Method GET -Uri $url -UseBasicParsing -TimeoutSec 20
      return [ordered]@{
        Success = $true
        StatusCode = [int]$response.StatusCode
        Content = [string]$response.Content
      }
    } catch {
      $resp = $_.Exception.Response
      $body = $null
      if ($resp) {
        try {
          $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
          $body = $reader.ReadToEnd()
        } catch {
        }
      }
      return [ordered]@{
        Success = $false
        StatusCode = if ($resp) { [int]$resp.StatusCode } else { $null }
        Content = [string]$body
        Error = $_.Exception.Message
      }
    }
  }

  $workspaceId = 'a9b8cf38f60a4b03b1ab0cda8a6ca69c'
  $deviceId = '7ff0961a4b103a28'

  [ordered]@{
    Consolidated = Invoke-Raw ("http://127.0.0.1:49118/remote-access/api/chats/auth?workspaceId={0}&deviceId={1}" -f $workspaceId, $deviceId)
    Legacy = Invoke-Raw ("http://127.0.0.1:49117/remote-access/workspaces/api/chats/auth?workspaceId={0}&deviceId={1}" -f $workspaceId, $deviceId)
  } | ConvertTo-Json -Depth 8
}
