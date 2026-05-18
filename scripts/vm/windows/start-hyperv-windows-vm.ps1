param(
  [string]$VmName = "Aglit-Windows-VM",
  [string]$VhdxPath = "C:\Users\allen\Projects\aglit-ai\scripts\vm\windows\artifacts\windev\WinDev2407Eval.vhdx",
  [string]$SwitchName = "Default Switch",
  [int64]$MemoryStartupBytes = 12GB,
  [int]$ProcessorCount = 4,
  [int64]$DiskSizeBytes = 200GB
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command New-VM -ErrorAction SilentlyContinue)) {
  throw "Hyper-V cmdlets not available. Ensure Hyper-V is enabled and host rebooted."
}

if (-not (Test-Path $VhdxPath)) {
  throw "VHDX not found at $VhdxPath"
}

$vhd = Get-VHD -Path $VhdxPath -ErrorAction Stop
if ($vhd.Size -lt $DiskSizeBytes) {
  Resize-VHD -Path $VhdxPath -SizeBytes $DiskSizeBytes | Out-Null
}

$vm = Get-VM -Name $VmName -ErrorAction SilentlyContinue
if (-not $vm) {
  New-VM -Name $VmName -Generation 2 -MemoryStartupBytes $MemoryStartupBytes -VHDPath $VhdxPath -SwitchName $SwitchName | Out-Null
} else {
  if ($vm.State -eq "Running") {
    Stop-VM -Name $VmName -Force -TurnOff
  }
}

Set-VM -Name $VmName -AutomaticCheckpointsEnabled $false | Out-Null
Set-VMMemory -VMName $VmName -DynamicMemoryEnabled $false -StartupBytes $MemoryStartupBytes | Out-Null
Set-VMProcessor -VMName $VmName -Count $ProcessorCount | Out-Null

if ((Get-VMFirmware -VMName $VmName).SecureBoot -ne "On") {
  Set-VMFirmware -VMName $VmName -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows | Out-Null
}

Start-VM -Name $VmName | Out-Null
Get-VM -Name $VmName | Select-Object Name, State, Uptime, CPUUsage, MemoryAssigned | Format-List
