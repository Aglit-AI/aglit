param(
  [string]$OutputDir = "C:\Users\allen\vm-snapshots",
  [switch]$StopRunningVms = $true
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$msg) {
  Write-Host "[vm-snapshot] $msg"
}

$qemuImg = "C:\Program Files\qemu\qemu-img.exe"
if (-not (Test-Path $qemuImg)) {
  throw "qemu-img not found at '$qemuImg'"
}

$repoRoot = "C:\Users\allen\Projects\aglit-ai"
$linuxDisk = Join-Path $repoRoot "scripts\vm\linux\artifacts\aglit-linux.qcow2"
$linuxSeed = Join-Path $repoRoot "scripts\vm\linux\artifacts\seed.iso"
$windowsDisk = Join-Path $repoRoot "scripts\vm\windows\artifacts\aglit-windows.qcow2"
$windowsOvmf = Join-Path $repoRoot "scripts\vm\windows\artifacts\OVMF_VARS.fd"

foreach ($path in @($linuxDisk, $linuxSeed, $windowsDisk, $windowsOvmf)) {
  if (-not (Test-Path $path)) {
    throw "Missing required VM artifact: $path"
  }
}

if ($StopRunningVms) {
  Write-Step "Stopping running QEMU processes..."
  Get-CimInstance Win32_Process -Filter "name='qemu-system-x86_64.exe'" |
    ForEach-Object {
      try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {}
    }
  Start-Sleep -Seconds 2
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$snapshotDir = Join-Path $OutputDir "vm-snapshot-$timestamp"
New-Item -ItemType Directory -Force -Path $snapshotDir | Out-Null

$linuxOut = Join-Path $snapshotDir "aglit-linux.qcow2"
$windowsOut = Join-Path $snapshotDir "aglit-windows.qcow2"
$seedOut = Join-Path $snapshotDir "seed.iso"
$ovmfOut = Join-Path $snapshotDir "OVMF_VARS.fd"

Write-Step "Exporting Linux QCOW2..."
& $qemuImg convert -p -O qcow2 $linuxDisk $linuxOut

Write-Step "Exporting Windows QCOW2..."
& $qemuImg convert -p -O qcow2 $windowsDisk $windowsOut

Write-Step "Copying seed/firmware state..."
Copy-Item -Force $linuxSeed $seedOut
Copy-Item -Force $windowsOvmf $ovmfOut

$manifest = [ordered]@{
  createdAt = (Get-Date).ToString("o")
  host = $env:COMPUTERNAME
  snapshotDir = $snapshotDir
  files = @(
    @{ name = "aglit-linux.qcow2"; path = $linuxOut },
    @{ name = "aglit-windows.qcow2"; path = $windowsOut },
    @{ name = "seed.iso"; path = $seedOut },
    @{ name = "OVMF_VARS.fd"; path = $ovmfOut }
  )
}

$manifestPath = Join-Path $snapshotDir "manifest.json"
$manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $manifestPath

Write-Step "Snapshot complete: $snapshotDir"
Write-Host $snapshotDir
