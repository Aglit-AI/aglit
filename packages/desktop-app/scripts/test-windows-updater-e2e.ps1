param(
  [string]$BaselineInstaller,
  [string]$TargetReleaseDir,
  [string]$TargetVersion,
  [int]$FeedPort = 5500,
  [int]$BridgePort = 0
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$Message) {
  Write-Host "[E2E] $Message"
}

function Resolve-RequiredPath([string]$InputPath, [string]$Label) {
  if ([string]::IsNullOrWhiteSpace($InputPath)) {
    throw "$Label was not provided."
  }
  $resolved = (Resolve-Path -LiteralPath $InputPath).Path
  if (-not (Test-Path -LiteralPath $resolved)) {
    throw "$Label does not exist: $InputPath"
  }
  return $resolved
}

function Wait-HttpOk([string]$Url, [int]$TimeoutSec = 60) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 5
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
        return $true
      }
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  return $false
}

function Invoke-BridgePost([string]$Path) {
  $uri = "http://127.0.0.1:$BridgePort$Path"
  return Invoke-RestMethod -Method Post -Uri $uri -ContentType "application/json" -Body "{}" -TimeoutSec 30
}

function Stop-AglitProcesses() {
  Get-Process -Name "Aglit AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "Aglit.AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "electron" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ($_.Path -like "*\Aglit AI\*" -or $_.Path -like "*\Aglit.AI\*") } |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "chrome-native-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

function Clear-PendingUpdateState() {
  Remove-Item -LiteralPath (Join-Path $env:APPDATA "Aglit AI\pending-update-install.json") -Force -ErrorAction SilentlyContinue
  $pendingDirs = @(
    (Join-Path $env:LOCALAPPDATA "@aglit-aidesktop-app-updater\pending"),
    (Join-Path $env:LOCALAPPDATA "@aglit-ai-updater\pending")
  )
  foreach ($dir in $pendingDirs) {
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Get-FreeTcpPort() {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ($listener.LocalEndpoint).Port
  $listener.Stop()
  return $port
}

function Stop-ProcessOnPort([int]$Port) {
  try {
    $conns = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Port -ErrorAction SilentlyContinue
    if (-not $conns) { return }
    $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($pid in $pids) {
      if ($pid -and $pid -ne $PID) {
        Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}

function Install-Silent([string]$InstallerPath) {
  Write-Step "Installing baseline: $InstallerPath"
  $p = Start-Process -FilePath $InstallerPath -ArgumentList "/S" -PassThru
  $null = $p.WaitForExit(300000)
  if (-not $p.HasExited) {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    throw "Installer timed out after 5 minutes: $InstallerPath"
  }
  if ($p.ExitCode -ne 0) {
    throw "Installer failed with exit code $($p.ExitCode): $InstallerPath"
  }
}

function Get-AppVersion([string]$ExePath) {
  if (-not (Test-Path -LiteralPath $ExePath)) {
    return $null
  }
  return (Get-Item -LiteralPath $ExePath).VersionInfo.ProductVersion
}

function Wait-ForVersion([string]$ExePath, [string]$ExpectedVersion, [int]$TimeoutSec = 420) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $ver = Get-AppVersion -ExePath $ExePath
    if ($ver -and $ver.StartsWith($ExpectedVersion)) {
      return $ver
    }
    Start-Sleep -Seconds 2
  }
  return $null
}

function Read-TextSafe([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    return ""
  }
  try {
    return Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
  } catch {
    return ""
  }
}

function Wait-ForLogPattern([string]$LogPath, [string]$Pattern, [int]$TimeoutSec = 300) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $text = Read-TextSafe -Path $LogPath
    if ($text -match $Pattern) {
      return $true
    }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Run-UpdateScenario(
  [string]$Name,
  [string]$BaselineInstallerPath,
  [string]$AppExePath,
  [string]$MainLogPath,
  [string]$ExpectedVersion,
  [bool]$ForceFullDownload
) {
  Write-Step "=== Scenario: $Name ==="
  Stop-AglitProcesses
  Stop-ProcessOnPort -Port $BridgePort
  Clear-PendingUpdateState

  if (Test-Path -LiteralPath $MainLogPath) {
    Remove-Item -LiteralPath $MainLogPath -Force -ErrorAction SilentlyContinue
  }

  Install-Silent -InstallerPath $BaselineInstallerPath

  $cacheDirs = @(
    (Join-Path $env:LOCALAPPDATA "@aglit-aidesktop-app-updater"),
    (Join-Path $env:LOCALAPPDATA "@aglit-ai-updater")
  )

  if ($ForceFullDownload) {
    foreach ($dir in $cacheDirs) {
      Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Write-Step "Forced full-download path by removing updater cache directories."
  }

  $prevFeed = $env:AGLIT_UPDATE_FEED_URL
  $prevDebug = $env:AGLIT_AUTOUPDATE_DEBUG
  $prevAuto = $env:AGLIT_AUTO_INSTALL_UPDATES
  $prevBridgePort = $env:ELECTRON_BRIDGE_PORT
  $prevRemoteEnabled = $env:AGLIT_REMOTE_ACCESS_ENABLED
  $prevWebhookPort = $env:REMOTE_WEBHOOK_PORT
  $prevDisablePending = $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL

  $env:AGLIT_UPDATE_FEED_URL = "http://127.0.0.1:$FeedPort"
  $env:AGLIT_AUTOUPDATE_DEBUG = "1"
  $env:AGLIT_AUTO_INSTALL_UPDATES = "1"
  $env:ELECTRON_BRIDGE_PORT = "$BridgePort"
  $env:AGLIT_REMOTE_ACCESS_ENABLED = "0"
  $env:REMOTE_WEBHOOK_PORT = (Get-FreeTcpPort).ToString()
  $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = "1"

  try {
    $appProcess = Start-Process -FilePath $AppExePath -PassThru
    Write-Step "Launched app PID $($appProcess.Id)"

    $bridgeOk = Wait-HttpOk -Url "http://127.0.0.1:$BridgePort/bridge/health" -TimeoutSec 90
    if (-not $bridgeOk) {
      throw "Bridge health check failed."
    }

    Write-Step "Triggering updater check"
    $null = Invoke-BridgePost -Path "/bridge/updater/check"
    Start-Sleep -Seconds 2

    Write-Step "Triggering updater download"
    $null = Invoke-BridgePost -Path "/bridge/updater/download"

    $downloaded = Wait-ForLogPattern -LogPath $MainLogPath -Pattern "Update downloaded, ready to install" -TimeoutSec 420
    if (-not $downloaded) {
      throw "Did not observe 'Update downloaded, ready to install' in logs."
    }

    $versionAfter = Wait-ForVersion -ExePath $AppExePath -ExpectedVersion $ExpectedVersion -TimeoutSec 420
    if (-not $versionAfter) {
      throw "App version did not update to $ExpectedVersion within timeout."
    }

    $logText = Read-TextSafe -Path $MainLogPath
    $fallbackSeen = $logText -match "Cannot download differentially, fallback to full download"
    $uninstallErrorSeen = $logText -match "Failed to uninstall old application files|Aglit AI cannot be closed"

    return [PSCustomObject]@{
      Scenario = $Name
      Success = $true
      UpdatedVersion = $versionAfter
      DifferentialFallbackSeen = [bool]$fallbackSeen
      UninstallErrorSeen = [bool]$uninstallErrorSeen
    }
  } finally {
    if ($null -eq $prevFeed) { Remove-Item Env:AGLIT_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_UPDATE_FEED_URL = $prevFeed }
    if ($null -eq $prevDebug) { Remove-Item Env:AGLIT_AUTOUPDATE_DEBUG -ErrorAction SilentlyContinue } else { $env:AGLIT_AUTOUPDATE_DEBUG = $prevDebug }
    if ($null -eq $prevAuto) { Remove-Item Env:AGLIT_AUTO_INSTALL_UPDATES -ErrorAction SilentlyContinue } else { $env:AGLIT_AUTO_INSTALL_UPDATES = $prevAuto }
    if ($null -eq $prevBridgePort) { Remove-Item Env:ELECTRON_BRIDGE_PORT -ErrorAction SilentlyContinue } else { $env:ELECTRON_BRIDGE_PORT = $prevBridgePort }
    if ($null -eq $prevRemoteEnabled) { Remove-Item Env:AGLIT_REMOTE_ACCESS_ENABLED -ErrorAction SilentlyContinue } else { $env:AGLIT_REMOTE_ACCESS_ENABLED = $prevRemoteEnabled }
    if ($null -eq $prevWebhookPort) { Remove-Item Env:REMOTE_WEBHOOK_PORT -ErrorAction SilentlyContinue } else { $env:REMOTE_WEBHOOK_PORT = $prevWebhookPort }
    if ($null -eq $prevDisablePending) { Remove-Item Env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL -ErrorAction SilentlyContinue } else { $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = $prevDisablePending }
    Stop-AglitProcesses
  }
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..\..")).Path
$baselineInstallerPath = Resolve-RequiredPath -InputPath $BaselineInstaller -Label "BaselineInstaller"
$targetReleasePath = Resolve-RequiredPath -InputPath $TargetReleaseDir -Label "TargetReleaseDir"

if ($BridgePort -le 0) {
  $BridgePort = Get-FreeTcpPort
}
Write-Step "Using bridge port $BridgePort"

$targetLatest = Join-Path $targetReleasePath "latest.yml"
if (-not (Test-Path -LiteralPath $targetLatest)) {
  throw "Target release directory is missing latest.yml: $targetLatest"
}

if ([string]::IsNullOrWhiteSpace($TargetVersion)) {
  $yaml = Get-Content -LiteralPath $targetLatest -Raw
  $m = [regex]::Match($yaml, "(?m)^version:\s*(.+)$")
  if (-not $m.Success) {
    throw "Could not infer TargetVersion from $targetLatest"
  }
  $TargetVersion = $m.Groups[1].Value.Trim()
}

$feedDir = Join-Path $repoRoot "release\local\win-feed"
Remove-Item -LiteralPath $feedDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $feedDir -Force | Out-Null

Get-ChildItem -LiteralPath $targetReleasePath -File | ForEach-Object {
  if ($_.Name -match "\.exe$|\.exe\.blockmap$|^latest\.yml$") {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $feedDir $_.Name) -Force
  }
}

$appInstallDir = Join-Path $env:LOCALAPPDATA "Programs\Aglit AI"
$appExe = Join-Path $appInstallDir "Aglit AI.exe"
$mainLog = Join-Path $env:APPDATA "Aglit AI\logs\main.log"

if (-not (Test-Path -LiteralPath (Join-Path $feedDir "latest.yml"))) {
  throw "Feed setup failed: latest.yml missing in $feedDir"
}

Write-Step "Starting local feed server from $feedDir on port $FeedPort"
$prevFeedDir = $env:AGLIT_LOCAL_FEED_DIR
$prevFeedPort = $env:AGLIT_LOCAL_FEED_PORT
$prevFeedHost = $env:AGLIT_LOCAL_FEED_HOST
$prevDevFeedUrl = $env:AGLIT_DEV_UPDATE_FEED_URL
$env:AGLIT_LOCAL_FEED_DIR = $feedDir
$env:AGLIT_LOCAL_FEED_PORT = "$FeedPort"
$env:AGLIT_LOCAL_FEED_HOST = "127.0.0.1"
$env:AGLIT_DEV_UPDATE_FEED_URL = "http://127.0.0.1:$FeedPort"

$serverProcess = $null
try {
  $serverScript = Join-Path $repoRoot "packages\desktop-app\scripts\start-local-update-server.js"
  $serverProcess = Start-Process -FilePath "node" -ArgumentList "`"$serverScript`"" -PassThru
  $healthOk = Wait-HttpOk -Url "http://127.0.0.1:$FeedPort/health" -TimeoutSec 60
  if (-not $healthOk) {
    throw "Local feed server health check failed."
  }

  $results = @()
  $results += Run-UpdateScenario -Name "differential-candidate" -BaselineInstallerPath $baselineInstallerPath -AppExePath $appExe -MainLogPath $mainLog -ExpectedVersion $TargetVersion -ForceFullDownload:$false
  $results += Run-UpdateScenario -Name "forced-full-download" -BaselineInstallerPath $baselineInstallerPath -AppExePath $appExe -MainLogPath $mainLog -ExpectedVersion $TargetVersion -ForceFullDownload:$true

  Write-Step "=== E2E Results ==="
  $results | Format-Table -AutoSize

  $resultsJsonPath = Join-Path $repoRoot "release\local\win-updater-e2e-results.json"
  $results | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $resultsJsonPath -Encoding UTF8
  Write-Step "Wrote results to $resultsJsonPath"
} finally {
  if ($serverProcess -and -not $serverProcess.HasExited) {
    Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue
  }

  if ($null -eq $prevFeedDir) { Remove-Item Env:AGLIT_LOCAL_FEED_DIR -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_DIR = $prevFeedDir }
  if ($null -eq $prevFeedPort) { Remove-Item Env:AGLIT_LOCAL_FEED_PORT -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_PORT = $prevFeedPort }
  if ($null -eq $prevFeedHost) { Remove-Item Env:AGLIT_LOCAL_FEED_HOST -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_HOST = $prevFeedHost }
  if ($null -eq $prevDevFeedUrl) { Remove-Item Env:AGLIT_DEV_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_DEV_UPDATE_FEED_URL = $prevDevFeedUrl }
}
