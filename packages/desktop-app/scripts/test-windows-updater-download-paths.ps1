param(
  [string]$BaselineExe = "release/win-unpacked/Aglit AI.exe",
  [string]$BaselineInstaller = "release/Aglit.AI-2.0.40-win-x64.exe",
  [string]$TargetReleaseDir = "release/e2e-2.0.41",
  [int]$FeedPort = 5500,
  [int]$BridgePort = 0
)

$ErrorActionPreference = "Stop"

function Log([string]$Message) { Write-Host "[UpdaterE2E] $Message" }

function Wait-Http([string]$Url, [int]$TimeoutSec = 60) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 5
      if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 300) { return $true }
    } catch {}
    Start-Sleep -Milliseconds 400
  }
  return $false
}

function Stop-AppProcs() {
  Get-Process -Name "Aglit AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "Aglit.AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "electron" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ($_.Path -like "*\Aglit AI\*" -or $_.Path -like "*\Aglit.AI\*") } |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "chrome-native-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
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

function Invoke-Bridge([string]$Path) {
  return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$BridgePort$Path" -ContentType "application/json" -Body "{}" -TimeoutSec 30
}

function Read-Log([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return "" }
  try { return Get-Content -LiteralPath $Path -Raw } catch { return "" }
}

function Wait-ForLog([string]$Path, [string]$Regex, [int]$TimeoutSec = 420) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $raw = Read-Log -Path $Path
    if ($raw -match $Regex) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Seed-Cache([string]$InstallerPath, [string]$Version) {
  $cacheRoots = @(
    (Join-Path $env:LOCALAPPDATA "@aglit-aidesktop-app-updater"),
    (Join-Path $env:LOCALAPPDATA "@aglit-ai-updater")
  )
  foreach ($root in $cacheRoots) {
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    Copy-Item -LiteralPath $InstallerPath -Destination (Join-Path $root "installer.exe") -Force
    $json = "{`"version`":`"$Version`"}"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $root "installer-version.json"), $json, $utf8NoBom)
  }
}

function Clear-Cache() {
  Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA "@aglit-aidesktop-app-updater") -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA "@aglit-ai-updater") -Recurse -Force -ErrorAction SilentlyContinue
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

function Run-Scenario([string]$Name, [bool]$SeedDifferentialCache, [string]$AppExePath, [string]$MainLogPath, [string]$BaselineInstallerPath) {
  Log "Scenario: $Name"
  Stop-AppProcs
  Stop-ProcessOnPort -Port $BridgePort
  Clear-PendingUpdateState

  if (Test-Path -LiteralPath $MainLogPath) {
    Remove-Item -LiteralPath $MainLogPath -Force -ErrorAction SilentlyContinue
  }

  if ($SeedDifferentialCache) {
    Seed-Cache -InstallerPath $BaselineInstallerPath -Version "2.0.40"
    Log "Seeded updater cache with baseline installer."
  } else {
    Clear-Cache
    Log "Removed updater cache to force non-differential path."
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
  $env:AGLIT_AUTO_INSTALL_UPDATES = "0"
  $env:ELECTRON_BRIDGE_PORT = "$BridgePort"
  $env:AGLIT_REMOTE_ACCESS_ENABLED = "0"
  $env:REMOTE_WEBHOOK_PORT = (Get-FreeTcpPort).ToString()
  $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = "1"

  try {
    $p = Start-Process -FilePath $AppExePath -PassThru
    Log "Started app PID $($p.Id)"

    if (-not (Wait-Http -Url "http://127.0.0.1:$BridgePort/bridge/health" -TimeoutSec 90)) {
      throw "Bridge server did not become healthy."
    }

    $null = Invoke-Bridge -Path "/bridge/updater/check"
    Start-Sleep -Seconds 2
    $null = Invoke-Bridge -Path "/bridge/updater/download"

    if (-not (Wait-ForLog -Path $MainLogPath -Regex "Update downloaded, ready to install: 2\.0\.41" -TimeoutSec 600)) {
      throw "Update download did not complete."
    }

    $logRaw = Read-Log -Path $MainLogPath
    $scenarioLogPath = Join-Path $script:ArtifactsDir ("win-updater-download-e2e-{0}.log" -f $Name)
    Set-Content -LiteralPath $scenarioLogPath -Value $logRaw -Encoding UTF8
    $fallback = $logRaw -match "Cannot download differentially, fallback to full download"
    $fallbackReason = $null
    if ($fallback) {
      $m = [regex]::Match($logRaw, "Cannot download differentially, fallback to full download:\s*(.+)")
      if ($m.Success) {
        $fallbackReason = $m.Groups[1].Value.Trim()
      }
    }
    $missingCache = $logRaw -match "Missing cached installer"
    $mismatchCache = $logRaw -match "Cached installer version mismatch"
    $diffDisabled = $logRaw -match "disabling differential download|Missing cached installer|Cached installer version mismatch"

    return [PSCustomObject]@{
      Scenario = $Name
      DownloadCompleted = $true
      DifferentialFallbackSeen = [bool]$fallback
      DifferentialFallbackReason = $fallbackReason
      DifferentialDisabledSeen = [bool]$diffDisabled
      MissingCacheSeen = [bool]$missingCache
      CacheVersionMismatchSeen = [bool]$mismatchCache
      ScenarioLog = $scenarioLogPath
    }
  } finally {
    if ($null -eq $prevFeed) { Remove-Item Env:AGLIT_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_UPDATE_FEED_URL = $prevFeed }
    if ($null -eq $prevDebug) { Remove-Item Env:AGLIT_AUTOUPDATE_DEBUG -ErrorAction SilentlyContinue } else { $env:AGLIT_AUTOUPDATE_DEBUG = $prevDebug }
    if ($null -eq $prevAuto) { Remove-Item Env:AGLIT_AUTO_INSTALL_UPDATES -ErrorAction SilentlyContinue } else { $env:AGLIT_AUTO_INSTALL_UPDATES = $prevAuto }
    if ($null -eq $prevBridgePort) { Remove-Item Env:ELECTRON_BRIDGE_PORT -ErrorAction SilentlyContinue } else { $env:ELECTRON_BRIDGE_PORT = $prevBridgePort }
    if ($null -eq $prevRemoteEnabled) { Remove-Item Env:AGLIT_REMOTE_ACCESS_ENABLED -ErrorAction SilentlyContinue } else { $env:AGLIT_REMOTE_ACCESS_ENABLED = $prevRemoteEnabled }
    if ($null -eq $prevWebhookPort) { Remove-Item Env:REMOTE_WEBHOOK_PORT -ErrorAction SilentlyContinue } else { $env:REMOTE_WEBHOOK_PORT = $prevWebhookPort }
    if ($null -eq $prevDisablePending) { Remove-Item Env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL -ErrorAction SilentlyContinue } else { $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = $prevDisablePending }
    Stop-AppProcs
  }
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..\..")).Path
$baselineExePath = (Resolve-Path -LiteralPath $BaselineExe).Path
$baselineInstallerPath = (Resolve-Path -LiteralPath $BaselineInstaller).Path
$targetDirPath = (Resolve-Path -LiteralPath $TargetReleaseDir).Path
$script:ArtifactsDir = Join-Path $repoRoot "release\local"
New-Item -ItemType Directory -Path $script:ArtifactsDir -Force | Out-Null

if ($BridgePort -le 0) {
  $BridgePort = Get-FreeTcpPort
}
Log "Using bridge port $BridgePort"

$feedDir = Join-Path $repoRoot "release\local\win-feed"
Remove-Item -LiteralPath $feedDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $feedDir -Force | Out-Null
Get-ChildItem -LiteralPath $targetDirPath -File | ForEach-Object {
  if ($_.Name -match "^latest\.yml$|\.exe$|\.exe\.blockmap$") {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $feedDir $_.Name) -Force
  }
}

$baselineBlockmap = "$baselineInstallerPath.blockmap"
if (Test-Path -LiteralPath $baselineBlockmap) {
  Copy-Item -LiteralPath $baselineBlockmap -Destination (Join-Path $feedDir ([System.IO.Path]::GetFileName($baselineBlockmap))) -Force
  Log "Included baseline blockmap: $baselineBlockmap"
} else {
  Log "Baseline blockmap not found at $baselineBlockmap (differential path may fallback)."
}

$mainLog = Join-Path $env:APPDATA "Aglit AI\logs\main.log"

$prevFeedDir = $env:AGLIT_LOCAL_FEED_DIR
$prevFeedPort = $env:AGLIT_LOCAL_FEED_PORT
$prevFeedHost = $env:AGLIT_LOCAL_FEED_HOST
$prevDevFeedUrl = $env:AGLIT_DEV_UPDATE_FEED_URL
$env:AGLIT_LOCAL_FEED_DIR = $feedDir
$env:AGLIT_LOCAL_FEED_PORT = "$FeedPort"
$env:AGLIT_LOCAL_FEED_HOST = "127.0.0.1"
$env:AGLIT_DEV_UPDATE_FEED_URL = "http://127.0.0.1:$FeedPort"

$server = $null
try {
  $serverScript = Join-Path $repoRoot "packages\desktop-app\scripts\start-local-update-server.js"
  $server = Start-Process -FilePath "node" -ArgumentList "`"$serverScript`"" -PassThru
  if (-not (Wait-Http -Url "http://127.0.0.1:$FeedPort/health" -TimeoutSec 60)) {
    throw "Local feed server did not start."
  }

  $results = @()
  $results += Run-Scenario -Name "differential-candidate" -SeedDifferentialCache:$true -AppExePath $baselineExePath -MainLogPath $mainLog -BaselineInstallerPath $baselineInstallerPath
  $results += Run-Scenario -Name "forced-full" -SeedDifferentialCache:$false -AppExePath $baselineExePath -MainLogPath $mainLog -BaselineInstallerPath $baselineInstallerPath

  Log "Results:"
  $results | Format-Table -AutoSize
  $resultsPath = Join-Path $repoRoot "release\local\win-updater-download-e2e-results.json"
  $results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultsPath -Encoding UTF8
  Log "Wrote results to $resultsPath"
} finally {
  if ($server -and -not $server.HasExited) {
    Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  }
  if ($null -eq $prevFeedDir) { Remove-Item Env:AGLIT_LOCAL_FEED_DIR -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_DIR = $prevFeedDir }
  if ($null -eq $prevFeedPort) { Remove-Item Env:AGLIT_LOCAL_FEED_PORT -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_PORT = $prevFeedPort }
  if ($null -eq $prevFeedHost) { Remove-Item Env:AGLIT_LOCAL_FEED_HOST -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_HOST = $prevFeedHost }
  if ($null -eq $prevDevFeedUrl) { Remove-Item Env:AGLIT_DEV_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_DEV_UPDATE_FEED_URL = $prevDevFeedUrl }
}
