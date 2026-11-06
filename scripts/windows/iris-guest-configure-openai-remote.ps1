$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD)) {
  throw 'Set AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD for the original guest account.'
}

$password = ConvertTo-SecureString $env:AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Invoke-Json {
    param(
      [string]$Method,
      [string]$Url,
      [object]$Body = $null
    )

    $params = @{
      Method = $Method
      Uri = $Url
      TimeoutSec = 20
      UseBasicParsing = $true
    }

    if ($null -ne $Body) {
      $params.ContentType = 'application/json'
      $params.Body = ($Body | ConvertTo-Json -Depth 8 -Compress)
    }

    $response = Invoke-WebRequest @params
    return $response.Content | ConvertFrom-Json
  }

  $employeeId = 'openai-lucas-agent'
  $allowedEmailPatterns = @('*@openai.com', 'allen@aglit.ai')

  $configure = Invoke-Json -Method 'POST' -Url 'http://127.0.0.1:49117/system/configure-agent-remote' -Body @{
    employeeId = $employeeId
  }

  $chatConfig = Invoke-Json -Method 'PUT' -Url ("http://127.0.0.1:49117/remote-access/agent/{0}/chat-config" -f $employeeId) -Body @{
    authMode = 'email'
    allowedEmailPatterns = $allowedEmailPatterns
  }

  $auth = Invoke-Json -Method 'GET' -Url 'http://127.0.0.1:49117/remote-access/workspaces/api/chats/auth?workspaceId=a9b8cf38f60a4b03b1ab0cda8a6ca69c&deviceId=7ff0961a4b103a28'

  [pscustomobject]@{
    Configure = $configure
    ChatConfig = $chatConfig
    Auth = $auth
  } | ConvertTo-Json -Depth 10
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
