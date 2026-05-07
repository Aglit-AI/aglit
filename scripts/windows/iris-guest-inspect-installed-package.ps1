$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $root = 'C:\Users\User\Apps\Aglit AI Prod'
  $resources = Join-Path $root 'resources'
  $asar = Join-Path $resources 'app.asar'
  $unpackedMain = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
  $unpackedRoot = Join-Path $resources 'app.asar.unpacked'

  function Get-StringPresence {
    param([string]$Path, [string[]]$Needles)
    if (-not (Test-Path -LiteralPath $Path)) {
      return @{}
    }
    $content = [System.IO.File]::ReadAllText($Path)
    $result = [ordered]@{}
    foreach ($needle in $Needles) {
      $result[$needle] = $content.Contains($needle)
    }
    return $result
  }

  function Get-BinaryStringPresence {
    param([string]$Path, [string[]]$Needles)
    if (-not (Test-Path -LiteralPath $Path)) {
      return @{}
    }
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $text = [System.Text.Encoding]::UTF8.GetString($bytes)
    $result = [ordered]@{}
    foreach ($needle in $Needles) {
      $result[$needle] = $text.Contains($needle)
    }
    return $result
  }

  $resourceChildren = if (Test-Path -LiteralPath $resources) {
    @(Get-ChildItem -LiteralPath $resources -Force | Select-Object Name, Length, LastWriteTimeUtc)
  } else {
    @()
  }
  $unpackedChildren = if (Test-Path -LiteralPath $unpackedRoot) {
    @(Get-ChildItem -LiteralPath $unpackedRoot -Force | Select-Object Name, Length, LastWriteTimeUtc)
  } else {
    @()
  }

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    appRootExists = Test-Path -LiteralPath $root
    resourcesExists = Test-Path -LiteralPath $resources
    appAsar = if (Test-Path -LiteralPath $asar) {
      $item = Get-Item -LiteralPath $asar
      [ordered]@{
        path = $asar
        length = $item.Length
        lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
        strings = Get-BinaryStringPresence -Path $asar -Needles @(
          'electron-bootstrap.js',
          'resourcesPath=',
          'bootstrap.log',
          'main_ts_loaded',
          'Unable to locate Electron runtime entrypoint'
        )
      }
    } else {
      [ordered]@{ path = $asar; exists = $false }
    }
    unpackedMain = if (Test-Path -LiteralPath $unpackedMain) {
      $item = Get-Item -LiteralPath $unpackedMain
      [ordered]@{
        path = $unpackedMain
        length = $item.Length
        lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
        strings = Get-StringPresence -Path $unpackedMain -Needles @(
          'StartupMilestone',
          'WINDOWS_STARTUP_PROCESS_COMMAND_TIMEOUT_MS',
          'initializeServices_enter',
          'AutoUpdaterService(storageManager)',
          'main_ts_loaded'
        )
      }
    } else {
      [ordered]@{ path = $unpackedMain; exists = $false }
    }
    resourceChildren = $resourceChildren
    unpackedChildren = $unpackedChildren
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
