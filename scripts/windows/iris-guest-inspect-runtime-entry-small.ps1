$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $resources = 'C:\Users\User\Apps\Aglit AI Prod\resources'
  $main = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
  $real = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.real.js'
  $asar = Join-Path $resources 'app.asar'

  function FileInfoSmall([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{ path = $Path; exists = $false }
    }
    $item = Get-Item -LiteralPath $Path
    $bytesToRead = [Math]::Min(4096, [int]$item.Length)
    $buffer = New-Object byte[] $bytesToRead
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      [void]$stream.Read($buffer, 0, $bytesToRead)
    } finally {
      $stream.Dispose()
    }
    $head = [System.Text.Encoding]::UTF8.GetString($buffer)
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash
      head = $head
      containsBootstrap = $head.Contains('resourcesPath=')
      containsTrace = $head.Contains('require_start')
      containsMainReal = $head.Contains('main.real.js')
      containsNodePath = $head.Contains('NODE_PATH')
      containsMainTsLoaded = $head.Contains('main_ts_loaded')
    }
  }

  $processes = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -like 'Aglit*' -or $_.CommandLine -like '*Aglit AI*' } |
      Select-Object Name, ProcessId, CommandLine, ExecutablePath
  )

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    process = $processes
    appAsar = if (Test-Path -LiteralPath $asar) {
      $item = Get-Item -LiteralPath $asar
      [ordered]@{
        path = $asar
        exists = $true
        length = $item.Length
        lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      }
    } else {
      [ordered]@{ path = $asar; exists = $false }
    }
    main = FileInfoSmall $main
    real = FileInfoSmall $real
  } | ConvertTo-Json -Depth 6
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
