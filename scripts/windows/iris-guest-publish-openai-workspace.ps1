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
      $params.Body = ($Body | ConvertTo-Json -Depth 10 -Compress)
    }

    $response = Invoke-WebRequest @params
    return $response.Content | ConvertFrom-Json
  }

  $referencesResponse = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/package-resources/references'
  $references = @($referencesResponse.references)
  $reference = $references | Where-Object { $_.slug -eq 'openai-aglit' } | Select-Object -First 1
  if (-not $reference -or -not $reference.id) {
    throw 'OpenAI workspace reference not found on guest.'
  }

  $allowedEmailPatterns = @('*@openai.com', 'allen@aglit.ai')
  $publish = Invoke-Json -Method 'POST' -Url ("http://127.0.0.1:49117/system/package-resources/references/{0}/publish" -f $reference.id) -Body @{
    scopeType = 'company'
    scopeId = 'openai.com'
    companyId = 'openai.com'
    companyName = 'OpenAI'
    remoteAccessAllowedEmailPatterns = $allowedEmailPatterns
  }

  $postReferences = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/system/package-resources/references'
  $postReference = @($postReferences.references) | Where-Object { $_.id -eq $reference.id } | Select-Object -First 1
  $authRaw = Invoke-WebRequest -Method GET -Uri 'http://127.0.0.1:49117/remote-access/workspaces/api/chats/auth?workspaceId=a9b8cf38f60a4b03b1ab0cda8a6ca69c&deviceId=7ff0961a4b103a28' -UseBasicParsing -TimeoutSec 30

  [pscustomobject]@{
    ReferenceId = $reference.id
    Publish = $publish
    PublishedReference = $postReference
    AuthRaw = $authRaw.Content
  } | ConvertTo-Json -Depth 12
}
