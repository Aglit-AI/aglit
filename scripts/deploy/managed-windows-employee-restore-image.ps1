# Fixed retained-image adapter. Dot sourcing defines functions; it never attaches an image.
# The only attachment is read-only, without a drive letter, owned by a nonpersistent native handle.
function Initialize-ManagedEmployeeReadonlyImage {
 if('AglitEmployeeReadonlyImage' -as [type]){return}
 Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Collections.Generic;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public sealed class AglitEmployeeReadonlyImage:IDisposable {
 [StructLayout(LayoutKind.Sequential)] struct StorageType {public uint Device;public Guid Vendor;}
 [StructLayout(LayoutKind.Sequential)] struct OpenParameters {public uint Version,ReadWriteDepth;}
 [StructLayout(LayoutKind.Sequential)] struct AttachParameters {public uint Version,Reserved;}
 [StructLayout(LayoutKind.Sequential)] struct Luid {public uint Low;public int High;}
 [StructLayout(LayoutKind.Sequential)] struct TokenPrivileges {public uint Count;public Luid Id;public uint Attributes;}
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct FindData {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint HighSize,LowSize,Reserved0,Reserved1;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string Name;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)] public string AlternateName;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out SafeFileHandle token);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool LookupPrivilegeValue(string system,string name,out Luid id);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern bool AdjustTokenPrivileges(SafeFileHandle token,bool disable,ref TokenPrivileges state,uint length,out TokenPrivileges previous,out uint returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("virtdisk.dll",CharSet=CharSet.Unicode)] static extern uint OpenVirtualDisk(ref StorageType storage,string path,uint access,uint flags,ref OpenParameters parameters,out SafeFileHandle handle);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("virtdisk.dll")] static extern uint AttachVirtualDisk(SafeFileHandle handle,IntPtr security,uint flags,uint provider,ref AttachParameters parameters,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("virtdisk.dll",CharSet=CharSet.Unicode)] static extern uint GetVirtualDiskPhysicalPath(SafeFileHandle handle,ref uint bytes,StringBuilder path);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("virtdisk.dll")] static extern uint DetachVirtualDisk(SafeFileHandle handle,uint flags,uint provider);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle handle,uint control,IntPtr input,uint inputBytes,byte[] output,uint outputBytes,out uint returned,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr FindFirstFile(string pattern,out FindData data);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool FindNextFile(IntPtr find,out FindData data);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr find);
 sealed class Privilege:IDisposable {
  SafeFileHandle token;TokenPrivileges previous;bool changed;
  public Privilege(string name){try{Need(name=="SeBackupPrivilege"||name=="SeManageVolumePrivilege");Need(OpenProcessToken(GetCurrentProcess(),0x28,out token));Luid id;Need(LookupPrivilegeValue(null,name,out id));var desired=new TokenPrivileges{Count=1,Id=id,Attributes=2};uint returned;Need(AdjustTokenPrivileges(token,false,ref desired,(uint)Marshal.SizeOf(typeof(TokenPrivileges)),out previous,out returned)&&Marshal.GetLastWin32Error()==0);changed=true;}catch{Dispose();throw;}}
  public void Dispose(){if(token==null)return;try{if(changed){TokenPrivileges ignored;uint returned;Need(AdjustTokenPrivileges(token,false,ref previous,(uint)Marshal.SizeOf(typeof(TokenPrivileges)),out ignored,out returned)&&Marshal.GetLastWin32Error()==0);changed=false;}}finally{token.Dispose();token=null;}}
 }
 public sealed class Entry {public string relativePath;public long bytes;public uint attributes,reparseTag;public string reparseDataBase64;}
 readonly List<Privilege> privileges=new List<Privilege>();SafeFileHandle disk,physical,volume;bool attached;string root,volumeName;uint serial;
 public readonly string PhysicalPath;
 static void Need(bool value){if(!value)throw new InvalidOperationException("Native retained read-only image custody required");}
 static string Native(SafeFileHandle handle){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,b,32768,1);Need(n>0&&n<32768);return b.ToString();}
 static Info Meta(SafeFileHandle handle){Info info=default(Info);Need(!handle.IsInvalid&&GetFileInformationByHandle(handle,out info));return info;}
 static void Relative(string value){Need(!String.IsNullOrEmpty(value)&&value.Length<=2048&&value.IndexOfAny(new char[]{'\\',':','\0','<','>','"','|','?','*'})<0);foreach(char c in value)Need(c>=32&&c!=127);foreach(string part in value.Split('/'))Need(part.Length>0&&part!="."&&part!=".."&&!part.EndsWith(".")&&!part.EndsWith(" "));}
 public AglitEmployeeReadonlyImage(string path){try{
  privileges.Add(new Privilege("SeBackupPrivilege"));privileges.Add(new Privilege("SeManageVolumePrivilege"));
  var storage=new StorageType{Device=3,Vendor=new Guid("ec984aec-a0f9-47e9-901f-71415a66345b")};var open=new OpenParameters{Version=1,ReadWriteDepth=0};
  // VIRTUAL_DISK_ACCESS_READ; no parent chain, no read/write handle, no persistent lifetime.
  Need(OpenVirtualDisk(ref storage,path,0x000d0000,1,ref open,out disk)==0);var parameters=new AttachParameters{Version=1};Need(AttachVirtualDisk(disk,IntPtr.Zero,3,0,ref parameters,IntPtr.Zero)==0);attached=true;
  var name=new StringBuilder(256);uint bytes=512;Need(GetVirtualDiskPhysicalPath(disk,ref bytes,name)==0);PhysicalPath=name.ToString();Need(System.Text.RegularExpressions.Regex.IsMatch(PhysicalPath,@"^\\\\[.]\\PhysicalDrive[0-9]+$",System.Text.RegularExpressions.RegexOptions.CultureInvariant));
  physical=CreateFile(PhysicalPath,0,3,IntPtr.Zero,3,0,IntPtr.Zero);Need(!physical.IsInvalid);Current();
 }catch{Dispose();throw;}}
 public void Current(){Need(attached&&disk!=null&&!disk.IsInvalid&&physical!=null&&!physical.IsInvalid);uint returned;bool writable=DeviceIoControl(physical,0x00070024,IntPtr.Zero,0,null,0,out returned,IntPtr.Zero);Need(!writable&&Marshal.GetLastWin32Error()==19);}
 public void BindVolume(string name,int diskNumber,string userLeaf){
  Need(root==null&&System.Text.RegularExpressions.Regex.IsMatch(name,@"^\\\\[?]\\Volume\{[a-fA-F0-9-]{36}\}\\$"));Relative(userLeaf);Need(userLeaf.IndexOf('/')<0);Current();volumeName=name;
  volume=CreateFile(name.TrimEnd('\\'),0,3,IntPtr.Zero,3,0,IntPtr.Zero);Need(!volume.IsInvalid);var extents=new byte[64];uint returned;Need(DeviceIoControl(volume,0x00560000,IntPtr.Zero,0,extents,(uint)extents.Length,out returned,IntPtr.Zero)&&returned>=32&&BitConverter.ToUInt32(extents,0)==1&&BitConverter.ToUInt32(extents,8)==diskNumber);
  root=name+"Users\\"+userLeaf;using(var h=OpenPath("",true,false)){serial=Meta(h).Volume;}
 }
 SafeFileHandle OpenPath(string relative,bool directory,bool reparse){
  Need(root!=null);if(relative.Length>0)Relative(relative);string expected=root+(relative.Length>0?"\\"+relative.Replace('/','\\'):"");var handle=CreateFile(expected,0x80000000,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
  try{var info=Meta(handle);Need(((info.Attributes&0x10)!=0)==directory&&(reparse||(info.Attributes&0x400)==0)&&String.Equals(Native(handle),expected,StringComparison.OrdinalIgnoreCase)&&(serial==0||info.Volume==serial));return handle;}catch{handle.Dispose();throw;}
 }
 public List<Entry> Inventory(){
  Need(root!=null);Current();var result=new List<Entry>();var todo=new Stack<string>();todo.Push("");long total=0;
  while(todo.Count>0){string relative=todo.Pop();Need(relative.Split('/').Length<=256);using(var parent=OpenPath(relative,true,false)){
   FindData row;IntPtr find=FindFirstFile(root+(relative.Length>0?"\\"+relative.Replace('/','\\'):"")+"\\*",out row);if(find==new IntPtr(-1)){Need(Marshal.GetLastWin32Error()==2);continue;}
   try{do{if(row.Name=="."||row.Name=="..")continue;string name=(relative.Length>0?relative+"/":"")+row.Name;Relative(name);Need(result.Count<1000000);bool directory=(row.Attributes&0x10)!=0,reparse=(row.Attributes&0x400)!=0;long length=((long)row.HighSize<<32)|row.LowSize;Need(length>=0&&length<=1099511627776);
    var entry=new Entry{relativePath=name,bytes=directory||reparse?0:length,attributes=row.Attributes,reparseTag=reparse?row.Reserved0:0};
    if(reparse){using(var link=OpenPath(name,directory,true)){var buffer=new byte[16384];uint returned;Need(DeviceIoControl(link,0x000900a8,IntPtr.Zero,0,buffer,(uint)buffer.Length,out returned,IntPtr.Zero)&&returned>=8&&returned<=16384);entry.reparseDataBase64=Convert.ToBase64String(buffer,0,(int)returned);}}
    else if(directory)todo.Push(name);else{total+=length;Need(total<=1099511627776);}
    result.Add(entry);
   }while(FindNextFile(find,out row));Need(Marshal.GetLastWin32Error()==18);}finally{FindClose(find);}
  }}Current();return result;
 }
 public FileStream OpenFile(string relative){Current();return new FileStream(OpenPath(relative,false,false),FileAccess.Read);}
 public void Dispose(){
  try{if(volume!=null){volume.Dispose();volume=null;}if(physical!=null){physical.Dispose();physical=null;}if(disk!=null){try{if(attached)Need(DetachVirtualDisk(disk,0,0)==0);}finally{disk.Dispose();disk=null;attached=false;}}}
  finally{for(int i=privileges.Count-1;i>=0;i--)privileges[i].Dispose();privileges.Clear();}
 }
}
'@
}
function Open-ManagedEmployeeReadonlyImageProjection($source,$native,$custody,$retirement,[string]$backup,[string]$sid){
 Initialize-ManagedEmployeeReadonlyImage
 $copy=Read-ManagedEmployeeJson (Join-Path $backup 'whole-image-copy-complete.json') $sid 0 $source.imageCopyProofSha256 -RetainedRecoveryMetadata
 $critical=Read-ManagedEmployeeJson (Join-Path $backup 'critical-state-proof.json') $sid 0 $source.criticalProofSha256 -RetainedRecoveryMetadata
 Assert-ManagedEmployeeNeed ($custody.kind -ceq 'aglit-standard-offline-custody-plan-v1' -and $custody.sourceReadOnly -eq $true)
 Assert-ManagedEmployeeNeed ($retirement.kind -ceq 'aglit-iris-verified-private-image-normal-retirement-complete-v1' -and $copy.kind -ceq 'aglit-iris-private-standard-whole-image-custody-complete-v1' -and $critical.kind -ceq 'aglit-iris-offline-critical-state-custody-v1')
 foreach($proof in @($copy,$retirement)){Assert-ManagedEmployeeNeed ($proof.runtimeSid -ceq $sid -and $proof.physicalUuid -ieq $custody.physicalUuid -and $proof.deviceId -ceq $native.deviceId -and $proof.vmId -ceq $native.originalVmId)}
 foreach($field in @('twoIndependentFullSHA256PassesMatched','privateImageRemainsUnregistered','sourceDismounted','originalVmRemoved','originalSoleSourceDiskRemoved','continuousHeldSourceNativeIdentityProofVerified','registeredIdentityPreserved','allOriginalProfilesWorkAuthBytesPreserved','privateBackupAclProtected')){Assert-ManagedEmployeeNeed ($retirement.$field -eq $true)}
 foreach($field in @('standaloneNoParent','privateSameOriginalHostOnly','allOriginalProfilesWorkAndAuthBytesPreserved','registeredKeyAndCriticalStateVerified','sourceAndDestinationVhdMetadataMatched','sourceImmutabilityVerifiedByContinuousHeldHandleAndNativeFileIdentity','nativeSourceIdentityUnchanged','sourceLengthAndWriteTimeUnchanged','sourceAndBackupSHA256Match','sourceWriteAndDeleteSharingDeniedContinuouslyDuringHashCopyAndVerification')){Assert-ManagedEmployeeNeed ($copy.$field -eq $true)}
 Assert-ManagedEmployeeNeed ($retirement.shutdownForced -eq $false -and $copy.adoptedOrConverted -eq $false -and $retirement.verifiedImageSha256 -ceq $source.imageSha256 -and $copy.imageSha256 -ceq $source.imageSha256 -and $retirement.verifiedImageBytes -eq $source.imageBytes -and $copy.imageFileBytes -eq $source.imageBytes -and $copy.diskIdentifier -ieq $custody.sourceDiskIdentifier)
 Assert-ManagedEmployeeNeed ($critical.deviceId -ceq $native.deviceId -and $critical.vmId -ceq $native.originalVmId -and $critical.originalGuestNormallyStopped -eq $true -and $critical.sourceReadOnly -eq $true -and $critical.registeredIdentityProof.privateRsaParsesAndSigns -eq $true -and $critical.registeredIdentityProof.registeredIdentityMatched -eq $true -and $critical.registeredIdentityProof.registeredPublicKeyFingerprint -ceq $native.publicKeyFingerprint)
 $leaf=Split-Path -Leaf $retirement.privateCompleteImagePath;Assert-ManagedEmployeeNeed ($leaf -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,123}[.]vhdx$');$image=Join-Path (Join-Path $backup 'whole-image') $leaf
 Assert-ManagedEmployeeNeed ($image -ieq $retirement.privateCompleteImagePath -and $image -ieq $copy.imageBackupPath -and $retirement.backupPath -ieq $backup -and $copy.backupPath -ieq $backup)
 Assert-ManagedEmployeeNeed ($custody.sourceAccessPath -ieq (Join-Path $backup 'source-readonly') -and $custody.sourceUserRoot -ieq (Join-Path (Join-Path $backup 'source-readonly\Users') $source.originalUserHomeLeaf) -and $custody.sourcePartitionNumber -is [int] -and $custody.sourcePartitionNumber -ge 1 -and $custody.sourcePartitionNumber -le 128 -and $custody.sourceVolume -cmatch '^\\\\[?]\\Volume\{[a-fA-F0-9-]{36}\}\\$')
 Assert-ManagedEmployeeNeed ((Get-Command Get-VHD -ErrorAction Stop).ModuleName -ceq 'Hyper-V' -and (Get-Command Get-Disk -ErrorAction Stop).ModuleName -ceq 'Storage')
 $backing=$null;$projection=$null
 try{
  $backing=[AglitEmployeeRestoreCustody+SourceFile]::new($image,$sid,1099511627776);Assert-ManagedEmployeeNeed ($backing.proof.sha256 -ceq $source.imageSha256 -and $backing.proof.bytes -eq $source.imageBytes)
  $vhd=Get-VHD -Path $image;Assert-ManagedEmployeeNeed (!$vhd.Attached -and !$vhd.ParentPath -and $vhd.VhdFormat -ceq 'VHDX' -and $vhd.DiskIdentifier.ToString() -ieq $custody.sourceDiskIdentifier -and $vhd.FileSize -eq $source.imageBytes -and $vhd.Size -eq $copy.virtualBytes)
  $machines=@(Get-VM);Assert-ManagedEmployeeNeed ($machines.Count -le 128 -and @($machines|Where-Object {$_.Id.ToString() -ieq $native.originalVmId}).Count -eq 0)
  foreach($machine in $machines){$drives=@(Get-VMHardDiskDrive -VM $machine);Assert-ManagedEmployeeNeed ($drives.Count -le 128);foreach($drive in $drives){Assert-ManagedEmployeeNeed ($drive.Path -ine $image)}}
  $backing.Current();$projection=[AglitEmployeeReadonlyImage]::new($image);$backing.Current()
  $diskNumber=[int]($projection.PhysicalPath.Substring('\\.\PhysicalDrive'.Length));$disk=Get-Disk -Number $diskNumber;Assert-ManagedEmployeeNeed ($disk.IsReadOnly -eq $true -and !$disk.IsBoot -and !$disk.IsSystem -and $disk.PartitionStyle -ceq 'GPT')
  $partition=Get-Partition -DiskNumber $diskNumber -PartitionNumber $custody.sourcePartitionNumber
  $volumes=@($partition.AccessPaths|Where-Object {$_ -cmatch '^\\\\[?]\\Volume\{[a-fA-F0-9-]{36}\}\\$'});Assert-ManagedEmployeeNeed ($volumes.Count -eq 1 -and $volumes[0] -ieq $custody.sourceVolume -and !$partition.DriveLetter)
  $projection.BindVolume($volumes[0],$diskNumber,$source.originalUserHomeLeaf);$rows=$projection.Inventory();$backing.Current()
  return [pscustomobject]@{native=$projection;backing=$backing;rows=$rows;criticalProof=$critical}
 }catch{try{if($projection){$projection.Dispose()}}finally{if($backing){$backing.Dispose()}};throw}
}
