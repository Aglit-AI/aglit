import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
/** Original guest OS volume only. Expanding never formats or removes partitions. */
export const customerWindowsDiskHeadroom=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'expand,owner' -or $r.expand -isnot [bool]){throw 'Closed native disk operation required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original disk guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$file=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($file,$sid,$false)
$owner=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$key -cne $r.owner.$key){throw 'Original disk enrollment changed'}}
if([IO.Path]::GetPathRoot($profile) -cne 'C:\' -or [IO.Path]::GetPathRoot($env:SystemRoot) -cne 'C:\'){throw 'Original Windows OS volume required'}
Update-HostStorageCache
$partition=Get-Partition -DriveLetter C;$disk=Get-Disk -Number $partition.DiskNumber
$parts=@(Get-Partition -DiskNumber $disk.Number|Sort-Object Offset)
$expandable=$disk.IsBoot -and $disk.PartitionStyle -eq 'GPT' -and $parts[-1].PartitionNumber -eq $partition.PartitionNumber
if($r.expand){
 if(!$expandable){throw 'Original final Windows partition required'}
 $size=Get-PartitionSupportedSize -DriveLetter C
 if($size.SizeMax -gt $partition.Size+1MB){Resize-Partition -DriveLetter C -Size $size.SizeMax|Out-Null}
}
$volume=[IO.DriveInfo]::new('C:\')
$archives=@(Get-ChildItem -LiteralPath (Split-Path -Parent $profile) -Filter 'native-baseline-*.zip' -File|Where-Object{$_.Name -cmatch '^native-baseline-[a-f0-9]{64}\.zip$' -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}|Select-Object -First 8|ForEach-Object{@{bytes=$_.Length;written=$_.LastWriteTimeUtc.ToString('o')}})
@{freeBytes=$volume.AvailableFreeSpace;totalBytes=$volume.TotalSize;expandable=[bool]$expandable;layout=@{boot=[bool]$disk.IsBoot;bus=$disk.BusType.ToString();style=$disk.PartitionStyle.ToString();windowsLast=($parts[-1].PartitionNumber -eq $partition.PartitionNumber);archives=$archives}}|ConvertTo-Json -Compress -Depth 4
`;
