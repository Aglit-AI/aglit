param(
  [Parameter(Mandatory = $true)]
  [string]$SnapshotDir
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$msg) {
  Write-Host "[vm-restore] $msg"
}

$qemuImg = "C:\Program Files\qemu\qemu-img.exe"
if (-not (Test-Path $qemuImg)) {
  throw "qemu-img not found at '$qemuImg'"
}

$snapshotDir = (Resolve-Path $SnapshotDir).Path
$linuxIn = Join-Path $snapshotDir "aglit-linux.qcow2"
$windowsIn = Join-Path $snapshotDir "aglit-windows.qcow2"
$seedIn = Join-Path $snapshotDir "seed.iso"
$ovmfIn = Join-Path $snapshotDir "OVMF_VARS.fd"

foreach ($path in @($linuxIn, $windowsIn, $seedIn, $ovmfIn)) {
  if (-not (Test-Path $path)) {
    throw "Missing required snapshot file: $path"
  }
}

Write-Step "Stopping running QEMU processes..."
Get-CimInstance Win32_Process -Filter "name='qemu-system-x86_64.exe'" |
  ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {}
  }
Start-Sleep -Seconds 2

$repoRoot = "C:\Users\allen\Projects\aglit-ai"
$linuxDisk = Join-Path $repoRoot "scripts\vm\linux\artifacts\aglit-linux.qcow2"
$linuxSeed = Join-Path $repoRoot "scripts\vm\linux\artifacts\seed.iso"
$windowsDisk = Join-Path $repoRoot "scripts\vm\windows\artifacts\aglit-windows.qcow2"
$windowsOvmf = Join-Path $repoRoot "scripts\vm\windows\artifacts\OVMF_VARS.fd"

Write-Step "Restoring Linux disk..."
& $qemuImg convert -p -O qcow2 $linuxIn $linuxDisk

Write-Step "Restoring Windows disk..."
& $qemuImg convert -p -O qcow2 $windowsIn $windowsDisk

Write-Step "Restoring seed/firmware state..."
Copy-Item -Force $seedIn $linuxSeed
Copy-Item -Force $ovmfIn $windowsOvmf

Write-Step "Restore complete."
