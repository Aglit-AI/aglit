$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $resources = 'C:\Users\User\Apps\Aglit AI Prod\resources'
  $main = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
  $real = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.real.js'
  $asar = Join-Path $resources 'app.asar'

  function FileInfo([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{ path = $Path; exists = $false }
    }
    $item = Get-Item -LiteralPath $Path
    $head = [System.IO.File]::ReadAllText($Path)
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash
      head = $head.Substring(0, [Math]::Min(800, $head.Length))
      containsBootstrap = $head.Contains('resourcesPath=')
      containsMainTsLoaded = $head.Contains('main_ts_loaded')
      containsMainReal = $head.Contains('main.real.js')
      containsNodePath = $head.Contains('NODE_PATH')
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
    appAsar = [ordered]@{
      path = $asar
      exists = Test-Path -LiteralPath $asar
      length = if (Test-Path -LiteralPath $asar) { (Get-Item -LiteralPath $asar).Length } else { $null }
      lastWriteTimeUtc = if (Test-Path -LiteralPath $asar) { (Get-Item -LiteralPath $asar).LastWriteTimeUtc.ToString('o') } else { $null }
    }
    main = FileInfo $main
    real = FileInfo $real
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
