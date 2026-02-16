param(
  [string]$TargetReleaseDir = "release/e2e-2.0.45",
  [string]$InstalledExePath = "$env:LOCALAPPDATA\Programs\Aglit AI\Aglit AI.exe",
  [int]$FeedPort = 5500,
  [int]$BridgePort = 0
)

$ErrorActionPreference = "Stop"

function Log([string]$Message) { Write-Host "[UpdaterRestartE2E] $Message" }

function Get-FreeTcpPort() {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ($listener.LocalEndpoint).Port
  $listener.Stop()
  return $port
}

function Stop-AppProcs() {
  Get-Process -Name "Aglit AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "Aglit.AI" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Get-Process -Name "electron" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ($_.Path -like "*\Aglit AI\*" -or $_.Path -like "*\Aglit.AI\*") } |
    Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}

function Wait-Http([string]$Url, [int]$TimeoutSec = 90) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 5
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) { return $true }
    } catch {}
    Start-Sleep -Milliseconds 400
  }
  return $false
}

function Invoke-Bridge([string]$Path) {
  return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$BridgePort$Path" -ContentType "application/json" -Body "{}" -TimeoutSec 30
}

function Read-Log([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return "" }
  try { return Get-Content -LiteralPath $Path -Raw } catch { return "" }
}

function Wait-ForLog([string]$Path, [string]$Regex, [int]$TimeoutSec = 180) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $raw = Read-Log -Path $Path
    if ($raw -match $Regex) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Wait-ForUpdateDownloaded([string]$ExpectedVersion, [int]$TimeoutSec = 420) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $resp = Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:$BridgePort/bridge/updater/status" -TimeoutSec 10
      $status = $resp.status
      if ($status -and $status.updateDownloaded -eq $true) {
        if (-not $ExpectedVersion) {
          return $true
        }
        $reportedVersion = if ($status.version) { "$($status.version)" } else { "" }
        if ($reportedVersion.StartsWith($ExpectedVersion)) {
          return $true
        }
      }
    } catch {}
    Start-Sleep -Seconds 1
  }
  return $false
}

function Wait-ForRelaunch([datetime]$After, [int]$TimeoutSec = 180) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $p = Get-Process -Name "Aglit AI" -ErrorAction SilentlyContinue | Sort-Object StartTime -Descending | Select-Object -First 1
    if ($p -and $p.StartTime -gt $After) {
      return $p
    }
    Start-Sleep -Seconds 1
  }
  return $null
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..\..")).Path
$targetDirPath = (Resolve-Path -LiteralPath $TargetReleaseDir).Path
$installedExePathResolved = (Resolve-Path -LiteralPath $InstalledExePath).Path

$targetLatestPath = Join-Path $targetDirPath "latest.yml"
if (-not (Test-Path -LiteralPath $targetLatestPath)) {
  throw "Missing latest.yml in target dir: $targetDirPath"
}
$targetLatest = Get-Content -LiteralPath $targetLatestPath -Raw
$m = [regex]::Match($targetLatest, "(?m)^version:\s*(.+)$")
if (-not $m.Success) { throw "Unable to parse target version from $targetLatestPath" }
$targetVersion = $m.Groups[1].Value.Trim()

if ($BridgePort -le 0) { $BridgePort = Get-FreeTcpPort }
Log "Using bridge port $BridgePort"

$feedDir = Join-Path $repoRoot "release\local\win-feed"
Remove-Item -LiteralPath $feedDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $feedDir -Force | Out-Null

Get-ChildItem -LiteralPath $targetDirPath -File | ForEach-Object {
  if ($_.Name -match "^latest\.yml$|\.exe$|\.exe\.blockmap$") {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $feedDir $_.Name) -Force
  }
}

$installedVersion = (Get-Item -LiteralPath $installedExePathResolved).VersionInfo.ProductVersion
$installedVersionSemver = if ($installedVersion -match '^(\d+\.\d+\.\d+)') { $Matches[1] } else { $installedVersion }
$baselineBlockmap = Join-Path $repoRoot ("release\Aglit.AI-{0}-win-x64.exe.blockmap" -f $installedVersionSemver)
if (Test-Path -LiteralPath $baselineBlockmap) {
  Copy-Item -LiteralPath $baselineBlockmap -Destination (Join-Path $feedDir ([System.IO.Path]::GetFileName($baselineBlockmap))) -Force
  Log "Included baseline blockmap: $baselineBlockmap"
}

$mainLog = Join-Path $env:APPDATA "Aglit AI\logs\main.log"
if (Test-Path -LiteralPath $mainLog) { Remove-Item -LiteralPath $mainLog -Force -ErrorAction SilentlyContinue }

$prevFeedDir = $env:AGLIT_LOCAL_FEED_DIR
$prevFeedPort = $env:AGLIT_LOCAL_FEED_PORT
$prevFeedHost = $env:AGLIT_LOCAL_FEED_HOST
$prevDevFeedUrl = $env:AGLIT_DEV_UPDATE_FEED_URL
$prevUpdateFeed = $env:AGLIT_UPDATE_FEED_URL
$prevBridge = $env:ELECTRON_BRIDGE_PORT
$prevRemote = $env:AGLIT_REMOTE_ACCESS_ENABLED
$prevWebhook = $env:REMOTE_WEBHOOK_PORT
$prevAutoInstall = $env:AGLIT_AUTO_INSTALL_UPDATES
$prevPendingInstall = $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL

$server = $null
try {
  Stop-AppProcs
  Remove-Item -LiteralPath (Join-Path $env:APPDATA "Aglit AI\pending-update-install.json") -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA "@aglit-aidesktop-app-updater\pending") -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA "@aglit-ai-updater\pending") -Recurse -Force -ErrorAction SilentlyContinue

  $env:AGLIT_LOCAL_FEED_DIR = $feedDir
  $env:AGLIT_LOCAL_FEED_PORT = "$FeedPort"
  $env:AGLIT_LOCAL_FEED_HOST = "127.0.0.1"
  $env:AGLIT_DEV_UPDATE_FEED_URL = "http://127.0.0.1:$FeedPort"
  $env:AGLIT_UPDATE_FEED_URL = "http://127.0.0.1:$FeedPort"
  $env:ELECTRON_BRIDGE_PORT = "$BridgePort"
  $env:AGLIT_REMOTE_ACCESS_ENABLED = "0"
  $env:REMOTE_WEBHOOK_PORT = (Get-FreeTcpPort).ToString()
  $env:AGLIT_AUTO_INSTALL_UPDATES = "0"
  $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = "1"

  $serverScript = Join-Path $repoRoot "packages\desktop-app\scripts\start-local-update-server.js"
  $server = Start-Process -FilePath "node" -ArgumentList "`"$serverScript`"" -PassThru
  if (-not (Wait-Http -Url "http://127.0.0.1:$FeedPort/health" -TimeoutSec 60)) {
    throw "Local feed server did not start."
  }

  $appProc = Start-Process -FilePath $installedExePathResolved -PassThru
  Log "Launched installed app PID $($appProc.Id), installed version $installedVersionSemver"

  if (-not (Wait-Http -Url "http://127.0.0.1:$BridgePort/bridge/health" -TimeoutSec 90)) {
    throw "Bridge health failed."
  }

  $null = Invoke-Bridge -Path "/bridge/updater/check"
  Start-Sleep -Seconds 2
  $null = Invoke-Bridge -Path "/bridge/updater/download"

  if (-not (Wait-ForUpdateDownloaded -ExpectedVersion $targetVersion -TimeoutSec 420)) {
    throw "Update download did not complete to target version $targetVersion."
  }

  $installClickAt = Get-Date
  Log "Triggering install (simulates user pressing install)."
  $null = Invoke-Bridge -Path "/bridge/updater/install"

  $exited = $appProc.WaitForExit(120000)
  if (-not $exited) {
    throw "Original app process did not exit after install trigger."
  }

  $relaunched = Wait-ForRelaunch -After $installClickAt -TimeoutSec 240
  if (-not $relaunched) {
    throw "App did not relaunch after installer completed."
  }

  Start-Sleep -Seconds 2
  $newVersion = (Get-Item -LiteralPath $installedExePathResolved).VersionInfo.ProductVersion
  if (-not $newVersion.StartsWith($targetVersion)) {
    throw "Expected installed version $targetVersion but found $newVersion"
  }

  Log "PASS: Installed version updated to $newVersion and app relaunched (PID $($relaunched.Id))."
} finally {
  if ($server -and -not $server.HasExited) {
    Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  }
  if ($null -eq $prevFeedDir) { Remove-Item Env:AGLIT_LOCAL_FEED_DIR -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_DIR = $prevFeedDir }
  if ($null -eq $prevFeedPort) { Remove-Item Env:AGLIT_LOCAL_FEED_PORT -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_PORT = $prevFeedPort }
  if ($null -eq $prevFeedHost) { Remove-Item Env:AGLIT_LOCAL_FEED_HOST -ErrorAction SilentlyContinue } else { $env:AGLIT_LOCAL_FEED_HOST = $prevFeedHost }
  if ($null -eq $prevDevFeedUrl) { Remove-Item Env:AGLIT_DEV_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_DEV_UPDATE_FEED_URL = $prevDevFeedUrl }
  if ($null -eq $prevUpdateFeed) { Remove-Item Env:AGLIT_UPDATE_FEED_URL -ErrorAction SilentlyContinue } else { $env:AGLIT_UPDATE_FEED_URL = $prevUpdateFeed }
  if ($null -eq $prevBridge) { Remove-Item Env:ELECTRON_BRIDGE_PORT -ErrorAction SilentlyContinue } else { $env:ELECTRON_BRIDGE_PORT = $prevBridge }
  if ($null -eq $prevRemote) { Remove-Item Env:AGLIT_REMOTE_ACCESS_ENABLED -ErrorAction SilentlyContinue } else { $env:AGLIT_REMOTE_ACCESS_ENABLED = $prevRemote }
  if ($null -eq $prevWebhook) { Remove-Item Env:REMOTE_WEBHOOK_PORT -ErrorAction SilentlyContinue } else { $env:REMOTE_WEBHOOK_PORT = $prevWebhook }
  if ($null -eq $prevAutoInstall) { Remove-Item Env:AGLIT_AUTO_INSTALL_UPDATES -ErrorAction SilentlyContinue } else { $env:AGLIT_AUTO_INSTALL_UPDATES = $prevAutoInstall }
  if ($null -eq $prevPendingInstall) { Remove-Item Env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL -ErrorAction SilentlyContinue } else { $env:AGLIT_DISABLE_PENDING_UPDATE_INSTALL = $prevPendingInstall }
}
