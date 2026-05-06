$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  function Invoke-Raw($url) {
    try {
      $response = Invoke-WebRequest -Method GET -Uri $url -UseBasicParsing -TimeoutSec 10
      return [ordered]@{
        Success = $true
        StatusCode = [int]$response.StatusCode
        ContentType = [string]$response.Headers['Content-Type']
        ContentPrefix = ([string]$response.Content).Substring(0, [Math]::Min(200, [string]$response.Content.Length))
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
      $contentPrefix = if ($body) { ([string]$body).Substring(0, [Math]::Min(200, [string]$body.Length)) } else { $null }
      return [ordered]@{
        Success = $false
        StatusCode = if ($resp) { [int]$resp.StatusCode } else { $null }
        ContentType = if ($resp) { [string]$resp.Headers['Content-Type'] } else { $null }
        ContentPrefix = $contentPrefix
        Error = $_.Exception.Message
      }
    }
  }

  $workspaceId = 'a9b8cf38f60a4b03b1ab0cda8a6ca69c'
  $deviceId = '7ff0961a4b103a28'
  $ports = @(49117, 49118, 49119, 49120, 49121, 49217, 49218)

  $results = [ordered]@{}
  foreach ($port in $ports) {
    $results["port_$port"] = [ordered]@{
      Consolidated = Invoke-Raw ("http://127.0.0.1:{0}/remote-access/api/chats/auth?workspaceId={1}&deviceId={2}" -f $port, $workspaceId, $deviceId)
      Legacy = Invoke-Raw ("http://127.0.0.1:{0}/remote-access/workspaces/api/chats/auth?workspaceId={1}&deviceId={2}" -f $port, $workspaceId, $deviceId)
      Health = Invoke-Raw ("http://127.0.0.1:{0}/health" -f $port)
    }
  }

  $results | ConvertTo-Json -Depth 8
}
