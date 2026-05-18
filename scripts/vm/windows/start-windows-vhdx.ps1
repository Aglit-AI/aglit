param(
  [switch]$Foreground = $false
)

$ErrorActionPreference = 'Stop'

$qemuExe = "C:\Program Files\qemu\qemu-system-x86_64.exe"
$ovmfCode = "C:\Program Files\qemu\share\edk2-x86_64-code.fd"
$ovmfVars = "C:\Users\allen\Projects\aglit-ai\scripts\vm\windows\artifacts\OVMF_VARS.fd"
$windowsDisk = "C:\Users\allen\Projects\aglit-ai\scripts\vm\windows\artifacts\windev\WinDev2407Eval.vhdx"

Get-CimInstance Win32_Process -Filter "name='qemu-system-x86_64.exe'" |
  Where-Object { $_.CommandLine -like '*Aglit Windows VM*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Sleep -Seconds 2

$windowsArgs = @(
  "-name","""Aglit Windows VM VHDX""",
  "-machine","q35",
  "-accel","tcg,thread=multi",
  "-m","12288",
  "-smp","4",
  "-cpu","qemu64",
  "-rtc","base=localtime",
  "-drive","if=pflash,format=raw,readonly=on,file=""$ovmfCode""",
  "-drive","if=pflash,format=raw,file=""$ovmfVars""",
  "-drive","file=""$windowsDisk"",if=ide,format=vhdx,media=disk",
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

if ($Foreground) {
  & $qemuExe @windowsArgs
  exit $LASTEXITCODE
}

$logOutPath = "C:\Users\allen\qemu-winvm-vhdx.out.log"
$logErrPath = "C:\Users\allen\qemu-winvm-vhdx.err.log"
Remove-Item $logOutPath -ErrorAction SilentlyContinue
Remove-Item $logErrPath -ErrorAction SilentlyContinue
Start-Process -WindowStyle Hidden -FilePath $qemuExe -ArgumentList $windowsArgs -RedirectStandardOutput $logOutPath -RedirectStandardError $logErrPath | Out-Null
Start-Sleep -Seconds 6

Get-Process qemu-system-x86_64 -ErrorAction SilentlyContinue |
  Select-Object Id, ProcessName, StartTime |
  Format-Table -AutoSize

netstat -ano | Select-String "LISTENING|3390|55985|58080|5906"

if (Test-Path $logOutPath) {
  Write-Host "=== QEMU Stdout ==="
  Get-Content $logOutPath -Tail 120
}
if (Test-Path $logErrPath) {
  Write-Host "=== QEMU Stderr ==="
  Get-Content $logErrPath -Tail 120
}
