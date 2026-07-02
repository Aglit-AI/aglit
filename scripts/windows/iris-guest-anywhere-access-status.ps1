$ErrorActionPreference = 'Stop'

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential (
  New-Object System.Management.Automation.PSCredential(
    'WinDev2407Eval\aglit',
    (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
  )
) -ScriptBlock {
  $configPath = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
  $config = Get-Content -Path $configPath -Raw | ConvertFrom-Json

  function Invoke-SdkIpc {
    param(
      [string]$Method,
      [string]$Path,
      [object]$Body = $null
    )

    if ([string]$config.transport -ne 'pipe') {
      $helperPath = [string]$config.helperPath
      if (-not $helperPath -or -not (Test-Path $helperPath)) {
        throw "SDK helper not found: $helperPath"
      }

      $request = @{
        configPath = $configPath
        timeoutMs = 15000
        request = @{
          method = $Method
          path = $Path
        }
      }

      if ($null -ne $Body) {
        $request.request.body = $Body
        $request.request.headers = @{ 'content-type' = 'application/json' }
      }

      $payload = $request | ConvertTo-Json -Depth 8 -Compress
      $result = $payload | & $helperPath
      return $result | ConvertFrom-Json
    }

    $endpoint = [string]$config.endpoint
    if ($endpoint -notmatch '^\\\\\.\\pipe\\(.+)$') {
      throw "Unsupported SDK pipe endpoint: $endpoint"
    }

    $pipeName = $Matches[1]
    $client = [System.IO.Pipes.NamedPipeClientStream]::new(
      '.',
      $pipeName,
      [System.IO.Pipes.PipeDirection]::InOut,
      [System.IO.Pipes.PipeOptions]::None
    )
    $client.Connect(15000)
    $writer = [System.IO.StreamWriter]::new($client, [System.Text.UTF8Encoding]::new($false))
    $writer.AutoFlush = $true
    $reader = [System.IO.StreamReader]::new($client, [System.Text.UTF8Encoding]::new($false))

    $handshake = @{ type = 'handshake'; token = [string]$config.token } | ConvertTo-Json -Compress
    $writer.WriteLine($handshake)
    $handshakeResponse = $reader.ReadLine()
    $handshakePayload = $handshakeResponse | ConvertFrom-Json
    if (-not $handshakePayload.ok) {
      throw "SDK IPC handshake failed: $handshakeResponse"
    }

    $request = @{
      id = [guid]::NewGuid().ToString()
      request = @{
        method = $Method
        path = $Path
      }
    }
    if ($null -ne $Body) {
      $request.request.body = $Body
      $request.request.headers = @{ 'content-type' = 'application/json' }
    }

    $payload = $request | ConvertTo-Json -Depth 8 -Compress
    $writer.WriteLine($payload)
    $response = $reader.ReadLine()
    $client.Dispose()
    $result = $response | ConvertFrom-Json
    if (-not $result.ok) {
      throw "SDK IPC request failed: $response"
    }
    return $result.result
  }

  [pscustomobject]@{
    Settings = Invoke-SdkIpc -Method 'GET' -Path '/system/settings'
    UserSettings = Invoke-SdkIpc -Method 'GET' -Path '/system/user-settings'
    RemoteUserAccess = Invoke-SdkIpc -Method 'GET' -Path '/system/remote-user-access'
  } | ConvertTo-Json -Depth 10
}
