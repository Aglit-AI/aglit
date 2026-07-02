$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  function Read-JsonEndpoint {
    param([string]$Url)
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 5
      return [ordered]@{
        ok = $true
        status = [int]$response.StatusCode
        body = [string]$response.Content
      }
    } catch {
      return [ordered]@{
        ok = $false
        error = $_.Exception.Message
      }
    }
  }

  $version = Read-JsonEndpoint 'http://127.0.0.1:48348/json/version'
  $list = Read-JsonEndpoint 'http://127.0.0.1:48348/json/list'
  $pages = @()
  if ($list.ok) {
    try {
      $pages = @($list.body | ConvertFrom-Json)
    } catch {
      $pages = @()
    }
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    version = $version
    pages = @($pages | ForEach-Object {
      [ordered]@{
        id = [string]$_.id
        type = [string]$_.type
        title = [string]$_.title
        url = [string]$_.url
        webSocketDebuggerUrl = [string]$_.webSocketDebuggerUrl
      }
    })
  } | ConvertTo-Json -Depth 8
}
