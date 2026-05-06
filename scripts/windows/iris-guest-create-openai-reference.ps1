$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  function Invoke-Json {
    param(
      [string]$Method,
      [string]$Url,
      [object]$Body = $null
    )

    $params = @{
      Method = $Method
      Uri = $Url
      TimeoutSec = 30
      UseBasicParsing = $true
    }

    if ($null -ne $Body) {
      $params.ContentType = 'application/json'
      $params.Body = ($Body | ConvertTo-Json -Depth 12 -Compress)
    }

    $response = Invoke-WebRequest @params
    return $response.Content | ConvertFrom-Json
  }

  $workspaceId = 'a9b8cf38f60a4b03b1ab0cda8a6ca69c'
  $allowedEmailPatterns = @('*@openai.com', 'allen@aglit.ai')

  $create = Invoke-Json -Method 'POST' -Url 'http://127.0.0.1:49117/system/package-resources/references' -Body @{
    id = $workspaceId
    slug = 'openai-aglit'
    displayName = 'OpenAI'
    sourceType = 'package'
    source = 'package:openai-aglit'
    scopeType = 'company'
    scopeId = 'openai.com'
    companyId = 'openai.com'
    companyName = 'OpenAI'
    remoteAccessAllowedEmailPatterns = $allowedEmailPatterns
    metadata = @{
      companyId = 'openai.com'
      companyName = 'OpenAI'
      remoteAccessAllowedEmailPatterns = $allowedEmailPatterns
    }
  }

  $references = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/package-resources/references'
  $authRaw = Invoke-WebRequest -Method GET -Uri ("http://127.0.0.1:49117/remote-access/workspaces/api/chats/auth?workspaceId={0}&deviceId=7ff0961a4b103a28" -f $workspaceId) -UseBasicParsing -TimeoutSec 30

  [pscustomobject]@{
    Create = $create
    References = $references
    AuthRaw = $authRaw.Content
  } | ConvertTo-Json -Depth 12
}
