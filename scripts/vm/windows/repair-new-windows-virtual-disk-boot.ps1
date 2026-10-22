[CmdletBinding()]
param([ValidateRange(64000000000,70368744177664)][int64]$ExpectedDiskBytes=137438953472,[Parameter(Mandatory=$true)][string]$ExpectedHostName,[Parameter(Mandatory=$true)][string]$ExpectedHostModel,[Parameter(Mandatory=$true)][string]$VhdPath,[switch]$InspectOnly)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$hostComputer=Get-CimInstance Win32_ComputerSystem
if($hostComputer.Name -ine $ExpectedHostName -or $hostComputer.Model -cne $ExpectedHostModel -or @($args).Count){throw 'Original physical host required'}
$vhd=Get-VHD -Path $VhdPath
if($vhd.Attached -or $vhd.VhdType -ne 'Dynamic' -or $vhd.ParentPath -or $vhd.Size -ne $ExpectedDiskBytes){throw 'Original detached customer virtual disk required'}
foreach($letter in @('S','W')){if(Get-Volume -DriveLetter $letter -ErrorAction SilentlyContinue){throw 'Reserved temporary volume is already in use'}}
$mounted=$false
try{
 $disk=Mount-VHD -Path $VhdPath -ReadOnly:$InspectOnly -NoDriveLetter:$InspectOnly -Passthru|Get-Disk;$mounted=$true
 if($disk.IsBoot -or $disk.IsSystem -or $disk.PartitionStyle -ne 'GPT' -or $disk.Size -ne $vhd.Size){throw 'Original virtual GPT disk required'}
 $partitions=@(Get-Partition -DiskNumber $disk.Number)
 $efi=@($partitions|Where-Object {$_.GptType -ieq '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'})
 $msr=@($partitions|Where-Object {$_.GptType -ieq '{e3c9e316-0b5c-4db8-817d-f92df00215ae}'})
 $windows=@($partitions|Where-Object {$_.GptType -ieq '{ebd0a0a2-b9e5-4433-87c0-68b6b72699c7}'})
 $msr=@($msr|Sort-Object Offset)
 $standardReserved=$msr.Count -eq 1 -and ($msr[0].Size -eq 16MB -or ($msr[0].Offset -eq 17408 -and $msr[0].Size -eq (16MB-17408)))
 # Compatibility only for this previous bootstrap's exact duplicate-MSR layout.
 $legacyReserved=$msr.Count -eq 2 -and $msr[0].Offset -eq 17408 -and $msr[0].Size -eq (16MB-17408) -and $msr[1].Offset -eq 276MB -and $msr[1].Size -eq 16MB -and $windows.Count -eq 1 -and $windows[0].Offset -eq 292MB
 if($partitions.Count -ne ($msr.Count+2) -or $efi.Count -ne 1 -or $efi[0].Size -ne 260MB -or (!$standardReserved -and !$legacyReserved) -or $windows.Count -ne 1){throw 'Original new customer partition layout required'}
 if($InspectOnly){
  $volume=$windows[0]|Get-Volume;$base=$volume.Path
  if(!$base -or ![IO.File]::Exists((Join-Path $base 'Windows\System32\config\BCD-Template')) -or ![IO.File]::Exists((Join-Path $base 'Windows\Panther\unattend.xml')) -or [IO.File]::Exists((Join-Path $base 'Windows\Panther\setupact.log'))){throw 'Applied never-started Windows installation required'}
  [pscustomobject]@{efiPartition=[int]$efi[0].PartitionNumber;windowsPartition=[int]$windows[0].PartitionNumber};return
 }
 if($efi[0].DriveLetter -cne 'S'){$efi[0]|Set-Partition -NewDriveLetter S}
 if($windows[0].DriveLetter -cne 'W'){$windows[0]|Set-Partition -NewDriveLetter W}
 if((Get-Volume -DriveLetter S).FileSystem -cne 'FAT32' -or (Get-Volume -DriveLetter W).FileSystem -cne 'NTFS' -or !(Test-Path -LiteralPath 'W:\Windows\System32\Config\BCD-Template') -or !(Test-Path -LiteralPath 'W:\Windows\System32\ntoskrnl.exe') -or !(Test-Path -LiteralPath 'W:\Windows\Panther\unattend.xml') -or (Test-Path -LiteralPath 'W:\Windows\Panther\setupact.log')){throw 'Applied, never-started Windows installation required'}
 # /s limits writes to this VM's admitted EFI partition; no host firmware entry.
 $previous=$ErrorActionPreference;$ErrorActionPreference='Continue'
 try{
  $bootTool=Join-Path $env:SystemRoot 'System32\bcdboot.exe'
  $bootArguments=@('W:\Windows','/s','S:','/f','UEFI','/c','/v','/vbcd')
  if((& $bootTool /? | Out-String).Contains('/offline')){$bootArguments+='/offline'}
  $output=& $bootTool @bootArguments 2>&1;$bootCode=$LASTEXITCODE
 }finally{$ErrorActionPreference=$previous}
 $report=Join-Path (Split-Path -Parent $VhdPath) ('boot-files-'+[guid]::NewGuid().ToString()+'.log')
 [IO.File]::WriteAllLines($report,[string[]]@($output|ForEach-Object {$_.ToString()}),[Text.UTF8Encoding]::new($false))
 if($bootCode -ne 0){throw 'Guest-only UEFI boot configuration failed'}
 & (Join-Path $env:SystemRoot 'System32\bcdedit.exe') /store 'S:\EFI\Microsoft\Boot\BCD' /enum '{bootmgr}'
 if($LASTEXITCODE -ne 0){throw 'Guest boot store readback failed'}
}finally{if($mounted){Dismount-VHD -Path $VhdPath}}
