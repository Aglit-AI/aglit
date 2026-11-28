import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
/** Original guest OS volume only. Expanding never formats or removes partitions. */
export const customerWindowsDiskHeadroom=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$keys=@($r.PSObject.Properties.Name|Sort-Object)-join ','
if($keys -cnotin @('expand,owner','expand,expected,owner') -or $r.expand -isnot [bool]){throw 'Closed native disk operation required'}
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
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
$expandable=$disk.IsBoot -and $disk.PartitionStyle -eq 'GPT' -and $parts[-1].PartitionNumber -eq $partition.PartitionNumber -and $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and (Get-Volume -DriveLetter C).FileSystemType -eq 'NTFS'
if($r.expand){
 if(!$expandable){throw 'Original final Windows partition required'}
 if($r.expected){
  $expected=$r.expected
  if((@($expected.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'diskBytes,diskId,expandable,offset,partitionBytes,partitionId' -or [long]$disk.Size -ne $expected.diskBytes -or [string]$disk.UniqueId -cne $expected.diskId -or [string]$partition.Guid -cne $expected.partitionId -or [long]$partition.Offset -ne $expected.offset -or [long]$partition.Size -ne $expected.partitionBytes){throw 'Original disk geometry changed before extension'}
 }
 $size=Get-PartitionSupportedSize -DriveLetter C
 if($size.SizeMax -gt $partition.Size+1MB){Resize-Partition -DriveLetter C -Size $size.SizeMax|Out-Null}
}
$volume=[IO.DriveInfo]::new('C:\')
$archives=@(Get-ChildItem -LiteralPath (Split-Path -Parent $profile) -Filter 'native-baseline-*.zip' -File|Where-Object{$_.Name -cmatch '^native-baseline-[a-f0-9]{64}\.zip$' -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}|Select-Object -First 8|ForEach-Object{@{bytes=$_.Length;written=$_.LastWriteTimeUtc.ToString('o')}})
$partition=Get-Partition -DriveLetter C
@{geometry=@{diskBytes=[long]$disk.Size;diskId=[string]$disk.UniqueId;partitionId=[string]$partition.Guid;partitionBytes=[long]$partition.Size;offset=[long]$partition.Offset;expandable=[bool]$expandable};freeBytes=$volume.AvailableFreeSpace;totalBytes=$volume.TotalSize;expandable=[bool]$expandable;layout=@{boot=[bool]$disk.IsBoot;bus=$disk.BusType.ToString();style=$disk.PartitionStyle.ToString();windowsLast=($parts[-1].PartitionNumber -eq $partition.PartitionNumber);archives=$archives}}|ConvertTo-Json -Compress -Depth 4
`;
