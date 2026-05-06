$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  function Resolve-ProfileRoot([string]$UserName) {
    $usersRoot = 'C:\Users'
    $exact = Join-Path $usersRoot $UserName
    if (Test-Path -LiteralPath $exact) {
      return $exact
    }
    return Get-ChildItem -Path $usersRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -ieq $UserName -or $_.Name -like "$UserName.*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }

  $winlogon = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $runtimeUser = $winlogon.DefaultUserName
  $runtimeProfileRoot = Resolve-ProfileRoot $runtimeUser
  $appProcess = @(Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
      Select-Object ProcessName, Id, Path)
  $appIds = @($appProcess | ForEach-Object { $_.Id })
  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.OwningProcess -in $appIds -or $_.LocalPort -in 49117,49118,49217,49218,49119,49120,49121 } |
      Select-Object LocalAddress, LocalPort, OwningProcess)
  $runtimeAppData = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI' } else { $null }
  $logDir = if ($runtimeAppData) { Join-Path $runtimeAppData 'logs' } else { $null }
  $mainLog = Join-Path $logDir 'main.log'
  $startupFile = if ($runtimeProfileRoot) {
    Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.cmd'
  } else {
    $null
  }
  $startupMarker = if ($runtimeProfileRoot) { Join-Path $runtimeProfileRoot 'startup-marker.txt' } else { $null }
  $ports = 49117, 49118, 49217, 49218

  function Try-GetJson($url) {
    try {
      $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
      [ordered]@{
        Success = $true
        StatusCode = [int]$response.StatusCode
        ContentType = $response.Headers['Content-Type']
        ContentPrefix = if ($response.Content) {
          [string]$response.Content.Substring(0, [Math]::Min(240, $response.Content.Length))
        } else {
          $null
        }
      }
    } catch {
      $webResponse = $_.Exception.Response
      [ordered]@{
        Success = $false
        StatusCode = if ($webResponse) { [int]$webResponse.StatusCode } else { $null }
        ContentType = if ($webResponse) { $webResponse.ContentType } else { $null }
        ContentPrefix = $null
        Error = $_.Exception.Message
      }
    }
  }

  $routeChecks = [ordered]@{}
  foreach ($port in $ports) {
    $base = "http://127.0.0.1:$port"
    $routeChecks["port_$port"] = [ordered]@{
      Consolidated = Try-GetJson "$base/remote-access/api/chats/auth"
      Legacy = Try-GetJson "$base/remote-access/workspaces/api/chats/auth"
      Health = Try-GetJson "$base/health"
    }
  }

  $remoteAccessDir = if ($runtimeAppData) { Join-Path $runtimeAppData 'remote-access' } else { $null }
  $mappingsPath = Join-Path $remoteAccessDir 'mappings.json'
  $sdkIpcPath = if ($runtimeAppData) { Join-Path $runtimeAppData 'ipc\sdk-ipc.json' } else { $null }

  [ordered]@{
    User = (whoami)
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    Processes = $appProcess
    Listen = $listen
    AppDataDirExists = if ($runtimeAppData) { Test-Path -LiteralPath $runtimeAppData } else { $false }
    StartupFileExists = if ($startupFile) { Test-Path -LiteralPath $startupFile } else { $false }
    StartupContent = if ($startupFile -and (Test-Path -LiteralPath $startupFile)) { [string](Get-Content -LiteralPath $startupFile -Raw) } else { $null }
    StartupMarkerTail = if ($startupMarker -and (Test-Path -LiteralPath $startupMarker)) { @([string[]](Get-Content -LiteralPath $startupMarker -Tail 120)) } else { @() }
    MainLogTail = if ($mainLog -and (Test-Path -LiteralPath $mainLog)) { @([string[]](Get-Content -LiteralPath $mainLog -Tail 120)) } else { @() }
    IpcExists = if ($sdkIpcPath) { Test-Path -LiteralPath $sdkIpcPath } else { $false }
    IpcContent = if ($sdkIpcPath -and (Test-Path -LiteralPath $sdkIpcPath)) { [string](Get-Content -LiteralPath $sdkIpcPath -Raw) } else { $null }
    CloudflaredProcesses = @(Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Select-Object ProcessName, Id, Path)
    MappingsFileExists = if ($mappingsPath) { Test-Path -LiteralPath $mappingsPath } else { $false }
    MappingsFileContent = if ($mappingsPath -and (Test-Path -LiteralPath $mappingsPath)) { [string](Get-Content -LiteralPath $mappingsPath -Raw) } else { $null }
    RouteChecks = $routeChecks
  } | ConvertTo-Json -Depth 8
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
