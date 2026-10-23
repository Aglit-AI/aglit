import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

/** Development archives are reproducible inputs, never guest data or runtime roots. */
export const customerWindowsDevelopmentArchiveRetirement=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'candidates,nextSource,owner' -or $r.nextSource -cnotmatch '^[a-f0-9]{40}$' -or @($r.candidates).Count -gt 32){throw 'Closed archive retirement required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$computer=Get-CimInstance Win32_ComputerSystem
if($computer.Model -cne 'Virtual Machine' -or $computer.Manufacturer -cne 'Microsoft Corporation' -or $sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original archive guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $parent 'profile'
foreach($directory in @($parent,$profile)){$item=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original archive directory required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private archive directory required'}}}
$ownerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($ownerFile,$sid,$false)
$owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($owner.$key -cne $r.owner.$key){throw 'Original archive enrollment changed'}}
$copyFile=Join-Path $profile 'application-copy.json'
if(!(Test-Path -LiteralPath $copyFile)){@{kind='aglit-development-guest-archive-retirement-v1';removed=@();freeBefore=0;freeAfter=0}|ConvertTo-Json -Compress;exit}
[AglitPrivateGuestFile]::Verify($copyFile,$sid,$false)
# Hold the current-copy receipt against replacement throughout retirement.
$copyStream=[IO.File]::Open($copyFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $copy=[IO.StreamReader]::new($copyStream).ReadToEnd()|ConvertFrom-Json
 if($copy.kind -cne 'customer-windows-application-copy-v1' -or $copy.installationId -cne $owner.installationId -or $copy.vmId -cne $owner.vmId -or $copy.guestSid -cne $sid -or $copy.sourceCommit -cnotmatch '^[a-f0-9]{40}$'){throw 'Original installed archive receipt required'}
 Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class AglitGuestArchiveRetirement {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref int data,uint size);
 public static void Run(string path,long bytes,string sha){
  using(var handle=CreateFile(path,0x80010000,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
   Info before;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out before)||before.Links!=1||(before.Attributes&0x410)!=0||(((long)before.SizeHigh<<32)|before.SizeLow)!=bytes)throw new IOException("Original exclusive guest archive required");
   using(var stream=new FileStream(handle,FileAccess.Read)){
    using(var hash=SHA256.Create()){if(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=sha)throw new IOException("Original guest archive digest required");}
    Info after;if(!GetFileInformationByHandle(handle,out after)||after.IndexHigh!=before.IndexHigh||after.IndexLow!=before.IndexLow||after.SizeHigh!=before.SizeHigh||after.SizeLow!=before.SizeLow||after.Links!=1)throw new IOException("Guest archive changed");
    int remove=1;if(!SetFileInformationByHandle(handle,4,ref remove,4))throw new IOException("Guest archive retirement unavailable");
   }
  }
 }
}
'@
 $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($parent));$before=$drive.AvailableFreeSpace;$removed=@();$seen=@{}
 foreach($candidate in @($r.candidates)){
  if((@($candidate.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,sha256,sourceCommit' -or $candidate.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $candidate.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $candidate.bytes -lt 65536 -or $candidate.bytes -gt 8GB){throw 'Pinned guest archive required'}
  if($candidate.sourceCommit -ceq $r.nextSource -or $candidate.sourceCommit -ceq $copy.sourceCommit -or $seen.ContainsKey($candidate.sha256)){continue};$seen[$candidate.sha256]=$true
  $file=Join-Path $parent ('native-baseline-'+$candidate.sha256+'.zip')
  if(!(Test-Path -LiteralPath $file)){continue}
  [AglitPrivateGuestFile]::Verify($file,$sid,$true)
  $ledger=Join-Path $profile ('development-archive-retirement-'+[guid]::NewGuid().ToString()+'.json')
  $record=@{kind='aglit-development-guest-archive-retirement-entry-v1';sourceCommit=$candidate.sourceCommit;sha256=$candidate.sha256;bytes=$candidate.bytes;state='intent'}
  [IO.File]::WriteAllText($ledger,($record|ConvertTo-Json -Compress))
  [AglitGuestArchiveRetirement]::Run($file,[long]$candidate.bytes,[string]$candidate.sha256)
  if(Test-Path -LiteralPath $file){throw 'Guest archive retirement remains unconfirmed'}
  $record.state='removed';[IO.File]::WriteAllText($ledger,($record|ConvertTo-Json -Compress));$removed+=@{sourceCommit=$candidate.sourceCommit;bytes=$candidate.bytes}
 }
 @{kind='aglit-development-guest-archive-retirement-v1';removed=$removed;freeBefore=$before;freeAfter=$drive.AvailableFreeSpace}|ConvertTo-Json -Compress -Depth 4
}finally{$copyStream.Dispose()}
`;
