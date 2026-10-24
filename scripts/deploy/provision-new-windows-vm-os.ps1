param(
  [Parameter(Mandatory = $true)][string]$VmName,
  [Parameter(Mandatory = $true)][string]$ExpectedHostName,
  [Parameter(Mandatory = $true)][string]$ExpectedHostModel,
  [Parameter(Mandatory = $true)][string]$VhdPath,
  [Parameter(Mandatory = $true)][string]$IsoPath,
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$IsoSha256,
  [Parameter(Mandatory = $true)][ValidateRange(1, 20)][int]$ImageIndex,
  [Parameter(Mandatory = $true)][ValidatePattern('^[A-Za-z][A-Za-z0-9-]{0,14}$')][string]$GuestComputerName,
  [Parameter(Mandatory = $true)][pscredential]$GuestCredential
)

# Apply a verified OS image only to an existing, empty, dedicated VM disk.
# Never repartition the physical installation or overwrite a populated VM disk.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (@($args).Count) { throw 'Unknown Windows VM provisioning arguments' }
$computer = Get-CimInstance Win32_ComputerSystem
if ($env:COMPUTERNAME -ine $ExpectedHostName -or $computer.Model -ne $ExpectedHostModel -or !$computer.HypervisorPresent) {
  throw 'Physical host or hypervisor does not match the authorized VM target'
}
$vm = Get-VM -Name $VmName
if ($vm.State -ne 'Off' -or $vm.Generation -ne 2) { throw 'Expected a stopped generation 2 VM' }
$attached = @(Get-VMHardDiskDrive -VMName $VmName)
if ($attached.Count -ne 1 -or [IO.Path]::GetFullPath($attached[0].Path) -ine [IO.Path]::GetFullPath($VhdPath)) {
  throw 'VM disk does not match the explicitly selected disk'
}
# Share the same verified image/blank-disk implementation with Host development.
$diskInstaller = Join-Path $PSScriptRoot '..\vm\windows\provision-windows-virtual-disk.ps1'
& $diskInstaller -ExpectedHostName $ExpectedHostName -ExpectedHostModel $ExpectedHostModel `
  -VhdPath $VhdPath -IsoPath $IsoPath -IsoSha256 $IsoSha256 -ImageIndex $ImageIndex `
  -GuestComputerName $GuestComputerName -GuestCredential $GuestCredential
