param(
  [switch]$OpenViewers = $true
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "[vm-launch] $msg"
}

function Wait-Port([int]$Port, [int]$TimeoutSec = 45) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $ok = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq $Port }
    if ($ok) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$linuxDir = Join-Path $repoRoot "scripts\vm\linux"
$windowsArtifacts = Join-Path $repoRoot "scripts\vm\windows\artifacts"
$qemuExe = "C:\Program Files\qemu\qemu-system-x86_64.exe"

if (-not (Test-Path $qemuExe)) {
  throw "QEMU not found at '$qemuExe'. Install QEMU first (winget install SoftwareFreedomConservancy.QEMU)."
}

$linuxDisk = Join-Path $linuxDir "artifacts\aglit-linux.qcow2"
$linuxSeed = Join-Path $linuxDir "artifacts\seed.iso"
$windowsDisk = Join-Path $windowsArtifacts "aglit-windows.qcow2"
$ovmfVars = Join-Path $windowsArtifacts "OVMF_VARS.fd"
$ovmfCode = "C:\Program Files\qemu\share\edk2-x86_64-code.fd"

if (-not (Test-Path $linuxDisk)) { throw "Missing Linux disk: $linuxDisk" }
if (-not (Test-Path $linuxSeed)) { throw "Missing Linux seed ISO: $linuxSeed" }
if (-not (Test-Path $windowsDisk)) { throw "Missing Windows disk: $windowsDisk" }
if (-not (Test-Path $ovmfVars)) { throw "Missing OVMF vars file: $ovmfVars" }
if (-not (Test-Path $ovmfCode)) { throw "Missing OVMF code file: $ovmfCode" }

# Start Linux VM if not already running on SSH forward port 2222.
$linuxUp = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 2222 }
if (-not $linuxUp) {
  Write-Step "Starting Linux VM (SSH 2222, VNC 5905)..."
  $linuxArgs = @(
    "-machine","q35",
    "-accel","whpx",
    "-m","12288",
    "-smp","4",
    "-drive","if=virtio,file=$linuxDisk,format=qcow2",
    "-drive","if=virtio,file=$linuxSeed,format=raw",
    "-nic","user,hostfwd=tcp:127.0.0.1:2222-:22",
    "-device","virtio-gpu",
    "-vnc",":5",
    "-monitor","none"
  )
  Start-Process -WindowStyle Hidden -FilePath $qemuExe -ArgumentList $linuxArgs | Out-Null
} else {
  Write-Step "Linux VM already listening on port 2222."
}

# Start Windows VM if not already running on RDP forward port 3390.
$windowsUp = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 3390 }
if (-not $windowsUp) {
  Write-Step "Starting Windows VM (RDP 3390, WinRM 55985, HTTP 58080)..."
  $windowsArgs = @(
    "-name","""Aglit Windows VM""",
    "-machine","q35",
    "-accel","tcg,thread=multi",
    "-m","12288",
    "-smp","4",
    "-cpu","qemu64",
    "-rtc","base=localtime",
    "-drive","if=pflash,format=raw,readonly=on,file=""$ovmfCode""",
    "-drive","if=pflash,format=raw,file=""$ovmfVars""",
    "-drive","file=""$windowsDisk"",if=ide,format=qcow2,media=disk",
    "-device","ich9-intel-hda",
    "-device","hda-duplex",
    "-usb",
    "-device","usb-tablet",
    "-vga","std",
    "-netdev","user,id=net0,hostfwd=tcp::3390-:3389,hostfwd=tcp::55985-:5985,hostfwd=tcp::58080-:8080",
    "-device","e1000-82545em,netdev=net0",
    "-object","secret,id=vnc_secret,data=Passw0rd!",
    "-vnc",":6,password-secret=vnc_secret",
    "-monitor","none"
  )
  Start-Process -WindowStyle Hidden -FilePath $qemuExe -ArgumentList $windowsArgs | Out-Null
} else {
  Write-Step "Windows VM already listening on port 3390."
}

Write-Step "Waiting for VM ports..."
$linuxOk = Wait-Port -Port 2222 -TimeoutSec 60
$winRdpOk = Wait-Port -Port 3390 -TimeoutSec 120

if (-not $linuxOk) {
  Write-Warning "Linux SSH forward (2222) did not become ready in time."
}
if (-not $winRdpOk) {
  Write-Warning "Windows RDP forward (3390) did not become ready in time."
}

Write-Host ""
Write-Host "=== VM Access ==="
Write-Host "Windows VM RDP: 127.0.0.1:3390"
Write-Host "  Username: Aglit VM"
Write-Host "  Password: the Aglit VM guest password (AGLIT_WINDOWS_GUEST_PASSWORD; Apple Passwords / Keychain on Agle)"
Write-Host "Linux VM SSH: 127.0.0.1:2222 (user: aglit)"
Write-Host "Linux VM VNC: 127.0.0.1:5905"
Write-Host ""

if ($OpenViewers) {
  Write-Step "Opening Windows RDP client..."
  Start-Process "mstsc.exe" -ArgumentList "/v:127.0.0.1:3390" | Out-Null
  Write-Step "Open your preferred VNC viewer and connect to 127.0.0.1:5905 for Linux display."
}
