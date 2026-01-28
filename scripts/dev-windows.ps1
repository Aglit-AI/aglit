# Windows Development Startup Script
# Run this from PowerShell on the Windows machine:
#   powershell -ExecutionPolicy Bypass -File scripts/dev-windows.ps1

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $Root

Write-Host "Starting Aglit AI Development on Windows..." -ForegroundColor Cyan

# Kill stale processes
Write-Host "Cleaning up stale processes..." -ForegroundColor Yellow
Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object {
    try { $_.MainModule.FileName -like "*aglit*" } catch { $false }
} | Stop-Process -Force -ErrorAction SilentlyContinue

Start-Sleep -Seconds 1

# Run dev-watch.js
Write-Host "Starting dev-watch..." -ForegroundColor Green
node scripts/dev-watch.js
