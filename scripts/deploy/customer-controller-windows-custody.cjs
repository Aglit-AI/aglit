'use strict';
// Build-only native custody. This module is never a controller/guest resource.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFile,execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'../..');
const schema=require('./customer-controller-windows-custody.schema.json');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function need(value){if(!value)throw Error('Native Windows build custody required');}
function closed(value,keys){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(','));}
function absolute(file){need(typeof file==='string'&&file.length<=4096&&/^[A-Za-z]:\\/.test(file)&&!/[\x00-\x1f\x7f]/.test(file)&&path.win32.resolve(file).toLowerCase()===file.toLowerCase());
 need(file.slice(3).split('\\').every(part=>part&&!/[<>:"|?*]/.test(part)&&!/[. ]$/.test(part)));return file;}
const script=String.raw`
$ProgressPreference='SilentlyContinue'
$ErrorActionPreference='Stop'
$stage='request'
try {
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$keys=if($r.operation -ceq 'replace-private-receipt'){'bytes,file,maximum,operation,pid,previousSha256,private'}elseif($r.operation -ceq 'write-private-file'){'bytes,file,maximum,operation,pid,private'}else{'file,maximum,operation,pid,private'}
if(($r.PSObject.Properties.Name|Sort-Object)-join ',' -cne $keys){throw 'Closed native request required'}
if($r.pid -isnot [int] -or $r.pid -lt 2 -or $r.operation -cnotin @('file','scheduler-installation','protect-private-directory','private-child-file','private-child-files','files','artifact-files','empty-files','create-directory','create-directories','write-private-file','replace-private-receipt','detach-source','source-lease-file','queues','public-git-directories') -or $r.private -isnot [bool] -or $r.maximum -isnot [int] -or $r.maximum -lt 1 -or ($r.operation -ceq 'artifact-files' -and $r.maximum -ne 2147483647) -or ($r.operation -cne 'artifact-files' -and $r.maximum -gt 134217728)){throw 'Typed native request required'}
if($r.operation -cin @('private-child-files','files','artifact-files','empty-files','public-git-directories','detach-source','create-directories')){
 if($r.operation -ceq 'create-directories' -and ($r.private -cne $true -or $r.maximum -ne 1 -or $r.file.Count -gt 66)){throw 'Bounded private directories required'}
 if($r.operation -ceq 'empty-files' -and ($r.private -cne $false -or $r.maximum -ne 1)){throw 'Closed empty public files required'}
 if($r.file -isnot [array] -or $r.file.Count -lt 1 -or $r.file.Count -gt 256 -or ($r.operation -ceq 'private-child-files' -and ($r.private -cne $true -or $r.maximum -gt 65536)) -or ($r.operation -ceq 'files' -and $r.maximum -gt 33554432)){throw 'Bounded private files required'}
 if($r.operation -ceq 'public-git-directories' -and ($r.private -cne $false -or $r.maximum -ne 1 -or $r.file.Count -ne 2 -or [IO.Path]::Combine($r.file[0],'.git') -ine $r.file[1])){throw 'Exact public Git directory pair required'}
 $seen=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
 foreach($file in $r.file){if($file -isnot [string] -or $file.Length -gt 4096 -or $file -notmatch '^[A-Za-z]:\\' -or $file -match '[\x00-\x1f\x7f]' -or [IO.Path]::GetFullPath($file) -ine $file -or !$seen.Add($file)){throw 'Distinct canonical private files required'}}
}elseif($r.operation -ceq 'queues'){if($r.file -isnot [string] -or $r.private -cne $false -or $r.maximum -ne 134217728 -or $r.file -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($r.file) -ine $r.file){throw 'Closed queue request required'}}else{
 if($r.file -isnot [string] -or $r.file.Length -gt 4096 -or $r.file -notmatch '^[A-Za-z]:\\' -or $r.file -match '[\x00-\x1f\x7f]' -or [IO.Path]::GetFullPath($r.file) -ine $r.file){throw 'Canonical native file required'}
 if($r.operation -ceq 'create-directory' -and ($r.private -cne $true -or $r.maximum -ne 1)){throw 'New private directory required'}
 if($r.operation -ceq 'protect-private-directory' -and ($r.private -cne $true -or $r.maximum -ne 1)){throw 'Exact private directory hardening required'}
 if($r.operation -ceq 'private-child-file' -and $r.private -cne $true){throw 'Private child file required'}
 if($r.operation -ceq 'write-private-file' -and ($r.private -cne $true -or $r.maximum -gt 4194304 -or $r.bytes -isnot [string] -or $r.bytes.Length -gt 5592408)){throw 'Bounded private write required'}
 if($r.operation -ceq 'replace-private-receipt' -and ($r.private -cne $true -or $r.maximum -gt 65536 -or $r.bytes -isnot [string] -or $r.bytes.Length -gt 87384 -or $r.previousSha256 -isnot [string] -or $r.previousSha256 -cnotmatch '^[a-f0-9]{64}$')){throw 'Exact previous private receipt required'}
}
$stage='parent-identity'
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
if($self.ParentProcessId -ne $r.pid){throw 'Original compiler parent required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -notmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Native current user required'}
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid)
if((Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid -cne $sid){throw 'Same native compiler user required'}
$stage='native-compiler'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitControllerBuildCustody {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [StructLayout(LayoutKind.Sequential)] struct AttributeTag {public uint Attributes,Tag;}
 [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes {public uint Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileNative(string file,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 // PowerShell's process is not long-path aware. The request still carries its
 // validated canonical DOS path; compare the opened handle against that path.
 static SafeFileHandle CreateFile(string file,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template){if(file==null||file.Length<3||file[1]!=':'||file[2]!='\\')throw new InvalidOperationException();return CreateFileNative(@"\\?\"+file,access,share,security,create,flags,template);}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreatePrivateFile(string file,uint access,uint share,ref SecurityAttributes security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,int kind,out AttributeTag info,uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint size,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle handle,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint version,out IntPtr descriptor,out uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string file,ref SecurityAttributes attributes);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string command,out int count);
 public sealed class Proof {public string kind="aglit-windows-build-file-proof-v1",sid,identity,sha256;public long bytes;public bool @private;}
 static string NativePath(SafeFileHandle handle){StringBuilder value=new StringBuilder(32768);uint length=GetFinalPathNameByHandle(handle,value,32768,0);if(length==0||length>=32768)throw new InvalidOperationException();string result=value.ToString();if(!result.StartsWith(@"\\?\",StringComparison.Ordinal))throw new InvalidOperationException();return result.Substring(4);}
 // Standard C:\ volume-root custody: TrustedInstaller ownership and the exact
 // Authenticated Users create-folder ACE cannot replace the held protected chain.
 // Every non-root ancestor and every output retains the existing strict ACL policy.
 static void Access(SafeFileHandle handle,string sid,bool privacy,bool volumeRoot=false,bool allowInherited=false){IntPtr owner,group,dacl,sacl,descriptor;uint status=GetSecurityInfo(handle,1,5,out owner,out group,out dacl,out sacl,out descriptor);if(status!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException();try{uint size=GetSecurityDescriptorLength(descriptor);if(size<20||size>65536)throw new InvalidOperationException();byte[] data=new byte[size];Marshal.Copy(descriptor,data,0,(int)size);RawSecurityDescriptor acl=new RawSecurityDescriptor(data,0);if(acl.Owner==null||acl.DiscretionaryAcl==null||(acl.ControlFlags&ControlFlags.DiscretionaryAclPresent)==0||(acl.Owner.Value!=sid&&(!(!privacy&&(acl.Owner.Value=="S-1-5-32-544"||acl.Owner.Value=="S-1-5-18"||(volumeRoot&&acl.Owner.Value=="S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"))))))throw new InvalidOperationException();if(privacy&&!allowInherited&&(acl.ControlFlags&ControlFlags.DiscretionaryAclProtected)==0)throw new InvalidOperationException();bool user=false,system=false;uint writes=(uint)(FileSystemRights.Write|FileSystemRights.Delete|FileSystemRights.DeleteSubdirectoriesAndFiles|FileSystemRights.ChangePermissions|FileSystemRights.TakeOwnership)|0x50000000;foreach(GenericAce raw in acl.DiscretionaryAcl){CommonAce ace=raw as CommonAce;if(ace==null||(ace.AceQualifier!=AceQualifier.AccessAllowed&&ace.AceQualifier!=AceQualifier.AccessDenied))throw new InvalidOperationException();string who=ace.SecurityIdentifier.Value;if((ace.AceFlags&AceFlags.InheritOnly)!=0){if(privacy&&(ace.AceQualifier!=AceQualifier.AccessAllowed||(who!=sid&&who!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl))throw new InvalidOperationException();continue;}if(privacy){if(ace.AceQualifier!=AceQualifier.AccessAllowed||(who!=sid&&who!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl)throw new InvalidOperationException();if(who==sid)user=true;else system=true;}else if(ace.AceQualifier==AceQualifier.AccessAllowed&&((uint)ace.AccessMask&writes)!=0&&who!=sid&&who!="S-1-5-18"&&who!="S-1-5-32-544"){if(!(volumeRoot&&who=="S-1-5-11"&&ace.AccessMask==(int)FileSystemRights.AppendData))throw new InvalidOperationException();}}if(privacy&&(!user||!system))throw new InvalidOperationException();}finally{LocalFree(descriptor);}}
 static Info Metadata(SafeFileHandle handle){Info value;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out value)||value.Links!=1||(value.Attributes&0x400)!=0)throw new InvalidOperationException();return value;}
 // Only public repository/.git directories admit Microsoft's CLOUD/CLOUD_n tags.
 // Private files, artifacts and all other reparse tags retain Metadata's denial.
 static Info PublicGitMetadata(SafeFileHandle handle){Info value;AttributeTag tag;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out value)||value.Links!=1||(value.Attributes&0x10)==0||!GetFileInformationByHandleEx(handle,9,out tag,8)||tag.Attributes!=value.Attributes||((value.Attributes&0x400)!=0?(tag.Tag&0xffff0fffu)!=0x9000001au:tag.Tag!=0))throw new InvalidOperationException();return value;}
 public static Proof[] ReadPublicGitDirectories(string[] files,string sid){if(files==null||files.Length!=2||!String.Equals(Path.Combine(files[0],".git"),files[1],StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();var held=new System.Collections.Generic.List<SafeFileHandle>();try{var before=new Info[2];var proofs=new Proof[2];for(int i=0;i<2;i++){var handle=CreateFile(files[i],0x20081,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero);held.Add(handle);before[i]=PublicGitMetadata(handle);if(!String.Equals(NativePath(handle),files[i],StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,false);proofs[i]=new Proof{sid=sid,identity=before[i].Volume.ToString("x8")+":"+before[i].HighIndex.ToString("x8")+before[i].LowIndex.ToString("x8"),bytes=0,sha256=null,@private=false};}for(int i=0;i<2;i++){if(!Same(before[i],PublicGitMetadata(held[i]))||!String.Equals(NativePath(held[i]),files[i],StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(held[i],sid,false);}return proofs;}finally{foreach(var handle in held)handle.Dispose();}}
 static bool Same(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.HighSize==b.HighSize&&a.LowSize==b.LowSize&&a.Attributes==b.Attributes&&a.Links==b.Links&&a.Written.dwHighDateTime==b.Written.dwHighDateTime&&a.Written.dwLowDateTime==b.Written.dwLowDateTime;}
 // Atomic queue heartbeat replacement must remain possible while reading.
 // The caller still checks the held file and current path identity after inspection.
 const uint ReadAndDeleteShare=0x00000001|0x00000004;
 public static Proof Read(string file,string sid,bool privacy,long maximum,bool allowInherited=false,bool allowEmpty=false){using(SafeFileHandle handle=CreateFile(file,0x20081,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info before=Metadata(handle);bool directory=(before.Attributes&0x10)!=0;if(!String.Equals(NativePath(handle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,privacy,false,allowInherited);long length=((long)before.HighSize<<32)|before.LowSize;if(!directory&&(length<(allowEmpty?0:1)||length>maximum))throw new InvalidOperationException();string digest=null;if(!directory){using(SHA256 sha=SHA256.Create()){using(FileStream stream=new FileStream(handle,FileAccess.Read,65536,false)){digest=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();Info after=Metadata(handle);if(!Same(before,after))throw new InvalidOperationException();Access(handle,sid,privacy,false,allowInherited);if(!String.Equals(NativePath(handle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();}}}return new Proof{sid=sid,identity=before.Volume.ToString("x8")+":"+before.HighIndex.ToString("x8")+before.LowIndex.ToString("x8"),bytes=directory?0:length,sha256=digest,@private=privacy};}}
 // Inherited child ACLs are accepted only under this held, protected original parent.
 // Every effective and inherit-only ACE must still be full-control owner or SYSTEM.
 public static Proof ReadPrivateChild(string file,string sid,long maximum){string parent=Path.GetDirectoryName(file);using(SafeFileHandle handle=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info before=Metadata(handle);if((before.Attributes&0x10)==0||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,true);Proof result=Read(file,sid,true,maximum,true);Info after=Metadata(handle);if(before.Volume!=after.Volume||before.HighIndex!=after.HighIndex||before.LowIndex!=after.LowIndex||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,true);return result;}}
 public static Proof NewDirectory(string file,string sid){var held=new System.Collections.Generic.List<SafeFileHandle>();try{string parent=Path.GetDirectoryName(file);while(!String.IsNullOrEmpty(parent)){SafeFileHandle handle=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);held.Add(handle);Info info=Metadata(handle);if((info.Attributes&0x10)==0||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,false,String.Equals(parent,@"C:\",StringComparison.OrdinalIgnoreCase));string next=Path.GetDirectoryName(parent);if(next==parent)break;parent=next;}IntPtr descriptor;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out size))throw new InvalidOperationException();try{SecurityAttributes attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor,Inherit=false};if(!CreateDirectory(file,ref attributes))throw new InvalidOperationException();}finally{LocalFree(descriptor);}Proof result=Read(file,sid,true,1);foreach(SafeFileHandle handle in held){Metadata(handle);Access(handle,sid,false,String.Equals(NativePath(handle),@"C:\",StringComparison.OrdinalIgnoreCase));}return result;}finally{foreach(SafeFileHandle handle in held)handle.Dispose();}}
 // Explicit owner and protected DACL are installed atomically with CREATE_NEW.
 // Hold the entire original parent chain without delete sharing until flush/close.
 public sealed class PrivateOutput : IDisposable {
  public readonly FileStream Stream;
  readonly string file,sid;readonly Info identity;
  readonly System.Collections.Generic.List<SafeFileHandle> parents;
  readonly System.Collections.Generic.List<string> names;
  bool disposed;
  internal PrivateOutput(string file,string sid,SafeFileHandle handle,System.Collections.Generic.List<SafeFileHandle> parents,System.Collections.Generic.List<string> names){this.file=file;this.sid=sid;this.parents=parents;this.names=names;identity=Metadata(handle);if((identity.Attributes&0x10)!=0||identity.HighSize!=0||identity.LowSize!=0||!String.Equals(NativePath(handle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,true);Stream=new FileStream(handle,FileAccess.ReadWrite,65536,false);}
  public void Dispose(){if(disposed)return;disposed=true;try{Stream.Flush(true);Info value=Metadata(Stream.SafeFileHandle);if(value.Volume!=identity.Volume||value.HighIndex!=identity.HighIndex||value.LowIndex!=identity.LowIndex||!String.Equals(NativePath(Stream.SafeFileHandle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(Stream.SafeFileHandle,sid,true);for(int i=0;i<parents.Count;i++){Info parent=Metadata(parents[i]);if((parent.Attributes&0x10)==0||!String.Equals(NativePath(parents[i]),names[i],StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(parents[i],sid,i==0,String.Equals(names[i],@"C:\",StringComparison.OrdinalIgnoreCase));}}finally{try{Stream.Dispose();}finally{foreach(SafeFileHandle parent in parents)parent.Dispose();}}}
 }
 public static PrivateOutput OpenPrivateOutput(string file,string sid){var held=new System.Collections.Generic.List<SafeFileHandle>();var names=new System.Collections.Generic.List<string>();SafeFileHandle output=null;bool transferred=false;try{string parent=Path.GetDirectoryName(file);while(!String.IsNullOrEmpty(parent)){SafeFileHandle handle=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);held.Add(handle);names.Add(parent);Info info=Metadata(handle);if((info.Attributes&0x10)==0||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,held.Count==1,String.Equals(parent,@"C:\",StringComparison.OrdinalIgnoreCase));string next=Path.GetDirectoryName(parent);if(next==parent)break;parent=next;}if(held.Count==0)throw new InvalidOperationException();IntPtr descriptor;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out size))throw new InvalidOperationException();try{SecurityAttributes attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor,Inherit=false};output=CreatePrivateFile(file,0xc0020000,0,ref attributes,1,0x2200000,IntPtr.Zero);Metadata(output);}finally{LocalFree(descriptor);}PrivateOutput result=new PrivateOutput(file,sid,output,held,names);transferred=true;return result;}finally{if(!transferred){if(output!=null)output.Dispose();foreach(SafeFileHandle handle in held)handle.Dispose();}}}
 public static Proof WritePrivateFile(string file,string sid,byte[] bytes){if(bytes==null||bytes.Length<1||bytes.Length>4194304)throw new InvalidOperationException();using(PrivateOutput output=OpenPrivateOutput(file,sid)){output.Stream.Write(bytes,0,bytes.Length);output.Stream.Flush(true);if(output.Stream.Length!=bytes.Length)throw new InvalidOperationException();output.Stream.Position=0;using(SHA256 sha=SHA256.Create()){if(BitConverter.ToString(sha.ComputeHash(output.Stream))!=BitConverter.ToString(sha.ComputeHash(bytes)))throw new InvalidOperationException();}}return ReadPrivateChild(file,sid,bytes.Length);}
 public static Proof ReplacePrivateReceipt(string file,string sid,string previousSha256,byte[] bytes){
  if(bytes==null||bytes.Length<1||bytes.Length>65536)throw new InvalidOperationException();
  string parent=Path.GetDirectoryName(file);
  using(SafeFileHandle directory=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){
   if((Metadata(directory).Attributes&0x10)==0||!String.Equals(NativePath(directory),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();
   Access(directory,sid,true);
   Proof original=ReadPrivateChild(file,sid,65536);
   if(original.sha256!=previousSha256)throw new InvalidOperationException();
   string temporary=file+"."+Guid.NewGuid().ToString("N")+".tmp";
   Proof staged=WritePrivateFile(temporary,sid,bytes);
   try{
    Proof before=ReadPrivateChild(file,sid,65536);
    if(before.identity!=original.identity||before.sha256!=previousSha256)throw new InvalidOperationException();
    Access(directory,sid,true);
    File.Replace(temporary,file,null);
    Proof after=ReadPrivateChild(file,sid,bytes.Length);
    if(after.identity!=staged.identity||after.bytes!=staged.bytes||after.sha256!=staged.sha256)throw new InvalidOperationException();
    return after;
   }finally{
    if(File.Exists(temporary)){
     Proof remaining=ReadPrivateChild(temporary,sid,bytes.Length);
     if(remaining.identity!=staged.identity||remaining.sha256!=staged.sha256)throw new InvalidOperationException();
     File.Delete(temporary);
    }
   }
  }
 }
 public static string[] Arguments(string command){int count;IntPtr pointer=CommandLineToArgvW(command,out count);if(pointer==IntPtr.Zero||count<1||count>512)throw new InvalidOperationException();try{string[] result=new string[count];for(int i=0;i<count;i++)result[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer,i*IntPtr.Size));return result;}finally{LocalFree(pointer);}}
}
'@
$stage='native-'+$r.operation
if($r.operation -ceq 'file'){
 if($r.file -isnot [string] -or $r.private -isnot [bool] -or $r.maximum -lt 1 -or $r.maximum -gt 134217728){throw 'Bounded native file required'}
 [AglitControllerBuildCustody]::Read($r.file,$sid,$r.private,[long]$r.maximum)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'protect-private-directory'){
 [AglitControllerBuildCustody]::ProtectEmptyPrivateDirectory($r.file,$sid)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'public-git-directories'){
 [pscustomobject]@{kind='aglit-windows-public-git-directories-proof-v1';files=[AglitControllerBuildCustody]::ReadPublicGitDirectories([string[]]$r.file,$sid)}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'scheduler-installation'){
 if(!$r.private -or $r.maximum -ne 65536){throw 'Private scheduler installation required'}
 $root=[IO.Path]::GetDirectoryName($r.file)
 foreach($dir in @($root,$r.file)){
  $proof=[AglitControllerBuildCustody]::Read($dir,$sid,$true,1)
  if($proof.bytes -ne 0 -or $null -ne $proof.sha256){throw 'Private scheduler directory required'}
 }
 [AglitControllerBuildCustody]::ReadPrivateChild([IO.Path]::Combine($root,'installation.json'),$sid,65536)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'private-child-file'){
 if($r.private -cne $true){throw 'Private child file required'}
 [AglitControllerBuildCustody]::ReadPrivateChild($r.file,$sid,[long]$r.maximum)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'private-child-files'){
 $proofs=@(foreach($file in $r.file){[AglitControllerBuildCustody]::ReadPrivateChild($file,$sid,[long]$r.maximum)})
 [pscustomobject]@{kind='aglit-windows-build-private-files-proof-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'files'){
 $proofs=@(foreach($file in $r.file){[AglitControllerBuildCustody]::Read($file,$sid,$r.private,[long]$r.maximum)})
 [pscustomobject]@{kind='aglit-windows-build-files-proof-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'empty-files'){
 $proofs=@(foreach($file in $r.file){$proof=[AglitControllerBuildCustody]::Read($file,$sid,$false,1,$false,$true);if($proof.bytes -ne 0 -or $proof.sha256 -cne 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'){throw 'Actual empty public file required'};$proof})
 [pscustomobject]@{kind='aglit-windows-build-files-proof-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
} elseif($r.operation -ceq 'artifact-files'){
 $proofs=@(foreach($file in $r.file){
  if($r.private){$proof=[AglitControllerBuildCustody]::ReadPrivateChild($file,$sid,[long]$r.maximum)}else{$proof=[AglitControllerBuildCustody]::Read($file,$sid,$false,[long]$r.maximum)}
  if($proof.bytes -lt 1 -or $null -eq $proof.sha256){throw 'Actual artifact file required'}
  $proof.kind='aglit-windows-build-artifact-file-proof-v1';$proof
 })
 [pscustomobject]@{kind='aglit-windows-build-artifact-files-proof-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'write-private-file'){
 $bytes=[Convert]::FromBase64String($r.bytes)
 if($bytes.Length -ne $r.maximum -or [Convert]::ToBase64String($bytes) -cne $r.bytes){throw 'Exact canonical private bytes required'}
 [AglitControllerBuildCustody]::WritePrivateFile($r.file,$sid,$bytes)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'replace-private-receipt'){
 $bytes=[Convert]::FromBase64String($r.bytes)
 if($bytes.Length -ne $r.maximum -or [Convert]::ToBase64String($bytes) -cne $r.bytes){throw 'Exact canonical private bytes required'}
 [AglitControllerBuildCustody]::ReplacePrivateReceipt($r.file,$sid,$r.previousSha256,$bytes)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'create-directories'){
 $proofs=@(foreach($file in $r.file){[AglitControllerBuildCustody]::NewDirectory($file,$sid)})
 [pscustomobject]@{kind='aglit-windows-private-directories-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'create-directory'){
 if($r.file -isnot [string] -or $r.private -cne $true -or $r.maximum -ne 1){throw 'New private directory required'}
 [AglitControllerBuildCustody]::NewDirectory($r.file,$sid)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'detach-source'){
 if($r.private -cne $false){throw 'Public source replacement required'}
 $proofs=@();foreach($file in $r.file){$proofs+=@([AglitControllerBuildCustody]::DetachSource($file,$sid,[long]$r.maximum))};ConvertTo-Json -InputObject $proofs -Depth 3 -Compress
}elseif($r.operation -ceq 'source-lease-file'){
 if($r.private -cne $true -or $r.maximum -ne 65536){throw 'Private source lease required'}
 [AglitControllerBuildCustody]::SourceLeaseFile($r.file,$sid)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'queues'){
 if($parent.ExecutablePath -ine $r.file -or $r.private -cne $false -or $r.maximum -ne 134217728){throw 'Original native interpreter required'}
 $stage='queue-interpreter'
 $interpreter=[AglitControllerBuildCustody]::Read($r.file,$sid,$false,134217728)
 $rows=@();$current=[int]$r.pid;$seen=@{}
 for($i=0;$i -lt 32 -and $current -gt 1;$i++){
  if($seen.ContainsKey($current)){throw 'Native parent cycle'};$seen[$current]=$true
  $stage='queue-ancestor'
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+$current)
  if(!$process){throw 'Native parent unavailable'}
  if((Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -cne $sid){break}
  if($process.ExecutablePath -and [IO.Path]::GetFileName($process.ExecutablePath) -ieq 'node.exe'){
   $parts=[AglitControllerBuildCustody]::Arguments($process.CommandLine)
   if($parts.Length -ge 2 -and [IO.Path]::IsPathRooted($parts[1])){
    $leaf=[IO.Path]::GetFileName($parts[1]);$kind=if($leaf -ceq 'with-heavy-deploy-lease.js'){'heavy'}elseif($leaf -ceq 'low-resource-run.js'){'finite'}else{$null}
    if($kind -and !@($rows|Where-Object {$_.kind -ceq $kind}).Count){if($process.ExecutablePath -ine $r.file){throw 'Original wrapper interpreter required'};$stage='queue-wrapper';$proof=[AglitControllerBuildCustody]::Read($process.ExecutablePath,$sid,$false,134217728);if($proof.identity -cne $interpreter.identity -or $proof.sha256 -cne $interpreter.sha256 -or $proof.bytes -ne $interpreter.bytes){throw 'Wrapper interpreter changed'};$rows+=@([pscustomobject]@{kind=$kind;pid=[int]$process.ProcessId;parent=[int]$process.ParentProcessId;birth=[long]([DateTimeOffset]$process.CreationDate).ToUnixTimeMilliseconds();script=[string]$parts[1]})}
   }
  }
  if($rows.Count -eq 2){break}
  $current=[int]$process.ParentProcessId
 }
 $stage='queue-completeness'
 if($rows.Count -ne 2){throw 'Actual queue ancestors required'}
 [pscustomobject]@{kind='aglit-windows-build-queue-proof-v1';sid=$sid;processes=$rows;finiteRoot=(Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Temp');interpreter=$interpreter}|ConvertTo-Json -Depth 4 -Compress
}else{throw 'Unknown native operation'}
}catch{
 $category=''
 if($stage -cin @('native-detach-source','native-source-lease-file')){
  $cause=$_.Exception;for($depth=0;$depth -lt 4 -and $cause.InnerException;$depth++){$cause=$cause.InnerException}
  $code=if($cause -is [ComponentModel.Win32Exception]){$cause.NativeErrorCode}else{$cause.HResult -band 0xffff}
  $category=if($code -eq 32){'sharing-violation'}elseif($code -eq 5){'access-denied'}elseif($code -in @(2,3)){'not-found'}else{'source-validation'}
 }
 [Console]::Error.Write(('Windows build custody denied: '+$stage+$(if($category){': '+$category}else{''})));exit 1
}
`;
const privateDirectoryProtectionMethods=String.raw`
 public static Proof ProtectEmptyPrivateDirectory(string file,string sid){
  using(var held=CreateFile(file,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){
   Info before=Metadata(held);
   if((before.Attributes&0x10)==0||!String.Equals(NativePath(held),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();
   Access(held,sid,true,false,true);
   var directory=new DirectoryInfo(file);
   var sections=AccessControlSections.Access|AccessControlSections.Owner|AccessControlSections.Group;
   var security=directory.GetAccessControl(sections);
   byte[] original=security.GetSecurityDescriptorBinaryForm();
   var prior=new RawSecurityDescriptor(original,0);
   if((prior.ControlFlags&ControlFlags.DiscretionaryAclProtected)==0){
    // A known empty legacy directory may be hardened without changing any
    // existing child record or permissions. Nonempty legacy state fails closed.
    if(prior.Owner==null||prior.Owner.Value!=sid||prior.Group==null||prior.DiscretionaryAcl==null||prior.DiscretionaryAcl.Count!=2)throw new InvalidOperationException();
    foreach(GenericAce raw in prior.DiscretionaryAcl){
     var ace=raw as CommonAce;
     if(ace==null||ace.IsCallback||ace.OpaqueLength!=0||ace.AceQualifier!=AceQualifier.AccessAllowed||
        (ace.SecurityIdentifier.Value!=sid&&ace.SecurityIdentifier.Value!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl)throw new InvalidOperationException();
    }
    using(var children=Directory.EnumerateFileSystemEntries(file).GetEnumerator()){if(children.MoveNext())throw new InvalidOperationException();}
    if(!Same(before,Metadata(held))||!String.Equals(NativePath(held),file,StringComparison.OrdinalIgnoreCase)||
       !SameDirectorySecurity(original,directory.GetAccessControl(sections).GetSecurityDescriptorBinaryForm(),false))throw new InvalidOperationException();
    security.SetAccessRuleProtection(true,true);
    // Only the DACL was modified on this object. Owner/group are retained.
    directory.SetAccessControl(security);
    if(!SameDirectorySecurity(original,directory.GetAccessControl(sections).GetSecurityDescriptorBinaryForm(),true))throw new InvalidOperationException();
   }
   Access(held,sid,true);
   if(!Same(before,Metadata(held))||!String.Equals(NativePath(held),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();
   return new Proof{sid=sid,identity=before.Volume.ToString("x8")+":"+before.HighIndex.ToString("x8")+before.LowIndex.ToString("x8"),bytes=0,sha256=null,@private=true};
  }
 }
 static bool SameDirectorySecurity(byte[] original,byte[] current,bool protectedNow){
  var a=new RawSecurityDescriptor(original,0);var b=new RawSecurityDescriptor(current,0);
  if(a.Owner==null||b.Owner==null||a.Group==null||b.Group==null||a.Owner.Value!=b.Owner.Value||a.Group.Value!=b.Group.Value||
     a.DiscretionaryAcl==null||b.DiscretionaryAcl==null||a.DiscretionaryAcl.Count!=b.DiscretionaryAcl.Count||
     ((b.ControlFlags&ControlFlags.DiscretionaryAclProtected)!=0)!=protectedNow)return false;
  if(!protectedNow){if(original.Length!=current.Length)return false;for(int i=0;i<original.Length;i++)if(original[i]!=current[i])return false;}
  for(int i=0;i<a.DiscretionaryAcl.Count;i++){
   var x=a.DiscretionaryAcl[i] as CommonAce;var y=b.DiscretionaryAcl[i] as CommonAce;
   if(x==null||y==null||x.IsCallback||y.IsCallback||x.OpaqueLength!=0||y.OpaqueLength!=0||x.AceQualifier!=y.AceQualifier||
      x.SecurityIdentifier.Value!=y.SecurityIdentifier.Value||x.AccessMask!=y.AccessMask||
      (x.AceFlags&~AceFlags.Inherited)!=(y.AceFlags&~AceFlags.Inherited))return false;
  }
  return true;
 }
`;
const sourcePreparationMethods=String.raw`
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)] static extern bool SetKernelObjectSecurity(SafeFileHandle handle,uint information,byte[] descriptor);
 // Only cold source preparation can read a multi-link inode. Ordinary
 // Metadata/Read admission remains single-link and is mandatory after replace.
 static Info LinkedSourceMetadata(SafeFileHandle handle){Info value;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out value)||value.Links<2||(value.Attributes&0x410)!=0)throw new InvalidOperationException();return value;}
 // Access already admits these same trusted source owners. Preserve the exact
 // original descriptor; administrator-owned sources also need owner restoration.
 static byte[] OwnerDacl(SafeFileHandle handle,string sid){IntPtr owner,group,dacl,sacl,descriptor;if(GetSecurityInfo(handle,1,7,out owner,out group,out dacl,out sacl,out descriptor)!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException();try{uint length=GetSecurityDescriptorLength(descriptor);if(length<20||length>65536)throw new InvalidOperationException();byte[] bytes=new byte[length];Marshal.Copy(descriptor,bytes,0,(int)length);var acl=new RawSecurityDescriptor(bytes,0);if(acl.Owner==null||(acl.Owner.Value!=sid&&acl.Owner.Value!="S-1-5-32-544"&&acl.Owner.Value!="S-1-5-18"))throw new InvalidOperationException();return bytes;}finally{LocalFree(descriptor);}}
 static bool EqualBytes(byte[] a,byte[] b){if(a.Length!=b.Length)return false;for(int i=0;i<a.Length;i++)if(a[i]!=b[i])return false;return true;}
 // ReplaceFile can mark the preserved DACL auto-inherited without changing
 // its owner, protection or any ACE. Compare every substantive field exactly.
 static bool EqualReplacedOwnerDacl(byte[] before,byte[] after){
  var a=new RawSecurityDescriptor(before,0);var b=new RawSecurityDescriptor(after,0);
  if(a.Owner==null||b.Owner==null||!a.Owner.Equals(b.Owner)||!Object.Equals(a.Group,b.Group)||a.ResourceManagerControl!=b.ResourceManagerControl||
   (a.ControlFlags&~ControlFlags.DiscretionaryAclAutoInherited)!=(b.ControlFlags&~ControlFlags.DiscretionaryAclAutoInherited)||a.DiscretionaryAcl==null||b.DiscretionaryAcl==null)return false;
  var first=new byte[a.DiscretionaryAcl.BinaryLength];var second=new byte[b.DiscretionaryAcl.BinaryLength];a.DiscretionaryAcl.GetBinaryForm(first,0);b.DiscretionaryAcl.GetBinaryForm(second,0);return EqualBytes(first,second);
 }
 public static Proof SourceLeaseFile(string file,string sid){string parent=Path.GetDirectoryName(file);using(SafeFileHandle held=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info before=Metadata(held);if((before.Attributes&0x10)==0||!String.Equals(NativePath(held),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(held,sid,true);using(var database=CreateFile(file,0x20080,7,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info info=Metadata(database);long length=((long)info.HighSize<<32)|info.LowSize;if((info.Attributes&0x10)!=0||length<0||length>65536||!String.Equals(NativePath(database),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(database,sid,true,false,true);if(!Same(before,Metadata(held)))throw new InvalidOperationException();Access(held,sid,true);return new Proof{sid=sid,identity=info.Volume.ToString("x8")+":"+info.HighIndex.ToString("x8")+info.LowIndex.ToString("x8"),bytes=length,sha256=null,@private=true};}}}
 public static Proof DetachSource(string file,string sid,long maximum){
  var parents=new System.Collections.Generic.List<SafeFileHandle>();var names=new System.Collections.Generic.List<string>();
  string temporary=Path.Combine(Path.GetDirectoryName(file),".aglit-source-"+Guid.NewGuid().ToString("N")+".tmp");
  SafeFileHandle output=null;FileStream target=null;Info outputIdentity=new Info();bool created=false;
  try{
   string parent=Path.GetDirectoryName(file);while(!String.IsNullOrEmpty(parent)){
    var held=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);parents.Add(held);names.Add(parent);Info info=Metadata(held);
    if((info.Attributes&0x10)==0||!String.Equals(NativePath(held),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(held,sid,false,String.Equals(parent,@"C:\",StringComparison.OrdinalIgnoreCase));
    string next=Path.GetDirectoryName(parent);if(next==parent)break;parent=next;
   }
   using(SafeFileHandle original=CreateFile(file,0x20081,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){
    Info before=LinkedSourceMetadata(original);long size=((long)before.HighSize<<32)|before.LowSize;
    if(size<0||size>maximum||!String.Equals(NativePath(original),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();
    Access(original,sid,false);byte[] security=OwnerDacl(original,sid),digest;
    // ReplaceFile preserves owner/DACL, but retains the replacement's group.
    var sourceGroup=new RawSecurityDescriptor(security,0).Group;if(sourceGroup==null)throw new InvalidOperationException();
    IntPtr descriptor;uint length;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"G:"+sourceGroup.Value+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out length))throw new InvalidOperationException();
    try{SecurityAttributes attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor,Inherit=false};output=CreatePrivateFile(temporary,0xc0020000,ReadAndDeleteShare,ref attributes,1,0x2200000,IntPtr.Zero);outputIdentity=Metadata(output);created=true;}finally{LocalFree(descriptor);}
    target=new FileStream(output,FileAccess.ReadWrite,65536,false);output=null;
    using(var source=new FileStream(original,FileAccess.Read,65536,false)){
     byte[] buffer=new byte[65536];long copied=0;int count;using(var sha=SHA256.Create()){
      while((count=source.Read(buffer,0,buffer.Length))>0){copied+=count;if(copied>size)throw new InvalidOperationException();target.Write(buffer,0,count);sha.TransformBlock(buffer,0,count,null,0);}
      sha.TransformFinalBlock(new byte[0],0,0);digest=sha.Hash;
     }
     target.Flush(true);target.Position=0;using(var sha=SHA256.Create()){if(copied!=size||!EqualBytes(digest,sha.ComputeHash(target)))throw new InvalidOperationException();}
     if(!Same(before,LinkedSourceMetadata(original))||!EqualBytes(security,OwnerDacl(original,sid)))throw new InvalidOperationException();Access(original,sid,false);
     using(var named=CreateFile(file,0x20081,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){if(!Same(before,LinkedSourceMetadata(named))||!String.Equals(NativePath(named),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();}
     // ReplaceFile preserves the original file owner/DACL. Close the staged
     // stream before replacement; its private canonical sibling is re-admitted.
     target.Dispose();target=null;
     // Metadata-only custody avoids conflicting with ReplaceFile's exclusive
     // replacement open; retain the handle and deny data writes throughout.
     using(var staged=CreateFile(temporary,0xa0080,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){
      Info value=Metadata(staged);if(value.Volume!=outputIdentity.Volume||value.HighIndex!=outputIdentity.HighIndex||value.LowIndex!=outputIdentity.LowIndex||!String.Equals(NativePath(staged),temporary,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(staged,sid,true);
      if(!Same(before,LinkedSourceMetadata(original)))throw new InvalidOperationException();
      File.Replace(temporary,file,null);
      // ReplaceFile retains the replacement's owner. Restore only the held
      // original owner, using existing native authority, before exact readback.
      if(!SetKernelObjectSecurity(staged,1,security))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      Info installed=Metadata(staged);if(!String.Equals(NativePath(staged),file,StringComparison.OrdinalIgnoreCase)||!EqualReplacedOwnerDacl(security,OwnerDacl(staged,sid)))throw new InvalidOperationException();Access(staged,sid,false);
     }
    }
    Proof proof=Read(file,sid,false,maximum,false,true);if(proof.bytes!=size||proof.sha256!=BitConverter.ToString(digest).Replace("-","").ToLowerInvariant())throw new InvalidOperationException();return proof;
   }
  }finally{
   if(target!=null)target.Dispose();if(output!=null)output.Dispose();
   if(created&&File.Exists(temporary)){using(var staged=CreateFile(temporary,0x20080,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info value=Metadata(staged);if(value.Volume!=outputIdentity.Volume||value.HighIndex!=outputIdentity.HighIndex||value.LowIndex!=outputIdentity.LowIndex)throw new InvalidOperationException();Access(staged,sid,true);File.Delete(temporary);}}
   foreach(var held in parents)held.Dispose();
  }
 }
`;
function nativeEnvironment(){const system='C:\\Windows';const env={SystemRoot:system,WINDIR:system,PATH:path.win32.join(system,'System32'),PSModulePath:path.win32.join(system,'System32/WindowsPowerShell/v1.0/Modules')};for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=absolute(process.env[name]);return env;}
function nativeInvocation(operation,file,maximum,privacy,bytes,previousSha256){need(process.platform==='win32');const system='C:\\Windows';need(process.arch==='x64'&&(process.env.SystemRoot===undefined||process.env.SystemRoot.toLowerCase()===system.toLowerCase()));const program=path.win32.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const env=nativeEnvironment(),sourceOperation=['detach-source','source-lease-file'].includes(operation),protectionOperation=operation==='protect-private-directory',stdinProgram=sourceOperation||protectionOperation;
 const programScript=sourceOperation?script.replace(' public static string[] Arguments',sourcePreparationMethods+' public static string[] Arguments'):protectionOperation?script.replace(' public static string[] Arguments',privateDirectoryProtectionMethods+' public static string[] Arguments'):script;
 const command=stdinProgram?"$code=[Console]::In.ReadLine();&([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($code))))":programScript;
 const request={operation,file,maximum,private:privacy,pid:process.pid};if(['write-private-file','replace-private-receipt'].includes(operation)){need(privacy&&Buffer.isBuffer(bytes)&&bytes.length===maximum&&maximum<=4194304);request.bytes=bytes.toString('base64');}else need(bytes===undefined);
 if(operation==='replace-private-receipt'){need(typeof previousSha256==='string'&&/^[a-f0-9]{64}$/.test(previousSha256)&&maximum<=65536);request.previousSha256=previousSha256;}else need(previousSha256===undefined);
 const input=(stdinProgram?Buffer.from(programScript,'utf8').toString('base64')+'\n':'')+JSON.stringify(request);
 const args=['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',command];
 const options={env,encoding:'utf8',windowsHide:true,timeout:operation==='artifact-files'?900000:['queues','private-child-files','files','empty-files','detach-source','create-directories'].includes(operation)?120000:30000,maxBuffer:['private-child-files','files','artifact-files','empty-files','detach-source'].includes(operation)?262144:65536};
 return {program,args,options,input};
}
function nativeResult(error,raw){
 if(error){
  const code=['ETIMEDOUT','ENOENT','EACCES','EPERM','ENOBUFS'].includes(error.code)?error.code:'native-exit';
  const diagnostic=Buffer.isBuffer(error.stderr)?error.stderr.toString('utf8'):String(error.stderr||'');
  const stage=/^Windows build custody denied: (request|parent-identity|native-compiler|native-file|native-protect-private-directory|native-public-git-directories|native-scheduler-installation|native-private-child-file|native-private-child-files|native-files|native-artifact-files|native-empty-files|native-create-directory|native-create-directories|native-write-private-file|native-detach-source|native-source-lease-file|native-queues|queue-interpreter|queue-ancestor|queue-wrapper|queue-completeness)$/.exec(diagnostic)?.[1];
  const sourceFailure=/^Windows build custody denied: (native-detach-source|native-source-lease-file): (sharing-violation|access-denied|not-found|source-validation)$/.exec(diagnostic);
  throw Error(`Native Windows build custody unavailable (${code}${sourceFailure?': '+sourceFailure[1]+': '+sourceFailure[2]:stage?': '+stage:''})`);
 }
 let result;try{result=JSON.parse(raw);}catch{throw Error('Closed native Windows custody proof required');}return result;
}
function native(...request){
 const {program,args,options,input}=nativeInvocation(...request);
 const run=()=>execFileSync(program,args,{...options,input,stdio:['pipe','pipe','pipe']});
 let raw;
 try{raw=run();}
 catch(error){
  // A loaded Windows publisher can time out starting PowerShell. Retry only
  // a silent read with the original handles held. Never replay a mutation,
  // a partial proof or a denial. The caller still checks every byte and ACL.
  const [operation,,maximum,privacy]=request;
  if(!privacy || maximum<=1 || !['file','private-child-file','private-child-files'].includes(operation) ||
     error.code!=='ETIMEDOUT' || error.stdout?.length || error.stderr?.length)return nativeResult(error);
  console.warn('Windows private file verification timed out without output. Retrying once:',operation);
  try{raw=run();}catch(retryError){return nativeResult(retryError);}
 }
 return nativeResult(null,raw);
}
function nativeAsync(...request){
 const {program,args,options,input}=nativeInvocation(...request);
 return new Promise((resolve,reject)=>{
  const child=execFile(program,args,options,(error,raw,stderr)=>{
   // Only execFile owns this child. Its timeout kills a silent helper.
   // Preserve explicit denials, partial results, buffer errors and normal exits.
   if(error?.killed && !raw && !stderr && (error.code===null || Number.isInteger(error.code))){
    reject(Object.assign(Error('Native Windows build custody unavailable (ETIMEDOUT)'),{code:'AGLIT_WINDOWS_CUSTODY_TIMEOUT'}));
    return;
   }
   try{if(error)error.stderr=stderr;resolve(nativeResult(error,raw));}
   catch(failure){reject(failure);}
  });
  child.stdin.on('error',()=>{}); // The child exit provides the native diagnostic.
  child.stdin.end(input);
 });
}
function fileProof(result,privacy){closed(result,schema.$defs.fileProof.required);need(result.kind===schema.$defs.fileProof.properties.kind.const&&typeof result.sid==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(result.sid)&&typeof result.identity==='string'&&/^[a-f0-9]{8}:[a-f0-9]{16}$/.test(result.identity)&&Number.isSafeInteger(result.bytes)&&result.bytes>=0&&result.bytes<=134217728&&result.private===privacy&&(result.sha256===null||typeof result.sha256==='string'&&/^[a-f0-9]{64}$/.test(result.sha256)));return result;}
function admitWindowsCompilerSnapshot(file,bytes){need(arguments.length===2&&Buffer.isBuffer(bytes)&&bytes.length>=1&&bytes.length<=33554432);absolute(file);const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative));const proof=fileProof(native('file',file,33554432,false),false);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes));return Object.freeze(proof);}
// One owned compiler child reuses only the C# implementation, never file proofs.
// Every request repeats the native parent/SID, open-handle ACL/path/hash checks.
function createWindowsCompilerSnapshotSession(options){
 const allowEmpty=options?.allowEmpty===true,maxFileBytes=options?.maxFileBytes??33554432;
 need((arguments.length===0||arguments.length===1&&options&&Object.keys(options).every(key=>['allowEmpty','maxFileBytes'].includes(key))&&(options.allowEmpty===undefined||typeof options.allowEmpty==='boolean'))&&[33554432,134217728].includes(maxFileBytes)&&process.platform==='win32'&&process.arch==='x64');
 const replaceOnce=(value,from,to)=>{need(value.split(from).length===2);return value.replace(from,()=>to);};
 let worker=replaceOnce(script,"$r=[Console]::In.ReadToEnd()|ConvertFrom-Json",`$r=$line|ConvertFrom-Json
if($r.id -isnot [int] -or $r.id -ne $sequence -or $sequence -gt 8192 -or $r.operation -cne 'file' -or $r.private -cne $false -or $r.maximum -gt ${maxFileBytes}){throw 'Closed compiler request required'}
$sequence++`);
 worker=replaceOnce(worker,"'file,maximum,operation,pid,private'","'file,id,maximum,operation,pid,private'");
 const parentStart=script.indexOf('$self=Get-CimInstance Win32_Process'),parentEnd=script.indexOf("$stage='native-compiler'");need(parentStart>0&&parentEnd>parentStart);
 const originalParent=script.slice(parentStart,parentEnd);
 worker=replaceOnce(worker,originalParent,`$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(-not ('AglitControllerBuildCustody' -as [type])){\n`+originalParent+"}\n");
 worker=replaceOnce(worker,'public static class AglitControllerBuildCustody {',String.raw`public static class AglitControllerBuildCustody {
 [StructLayout(LayoutKind.Sequential)] struct ProcessBasicInfo {public IntPtr Reserved1,PebBaseAddress,Reserved2a,Reserved2b,ProcessId,ParentProcessId;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process,int kind,out ProcessBasicInfo info,int length,out int returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern SafeFileHandle OpenProcess(uint access,bool inherit,int pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(SafeFileHandle process,out System.Runtime.InteropServices.ComTypes.FILETIME created,out System.Runtime.InteropServices.ComTypes.FILETIME exited,out System.Runtime.InteropServices.ComTypes.FILETIME kernel,out System.Runtime.InteropServices.ComTypes.FILETIME user);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(SafeFileHandle process,out uint code);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(SafeFileHandle process,uint access,out IntPtr token);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 static int compilerParentId;static long compilerParentBirth;
 public static void CompilerParent(int expected,string sid){ProcessBasicInfo info;int returned;if(expected<2||NtQueryInformationProcess(new IntPtr(-1),0,out info,Marshal.SizeOf(typeof(ProcessBasicInfo)),out returned)!=0||returned!=Marshal.SizeOf(typeof(ProcessBasicInfo))||info.ParentProcessId.ToInt64()!=expected)throw new InvalidOperationException();using(SafeFileHandle process=OpenProcess(0x1000,false,expected)){uint exit;System.Runtime.InteropServices.ComTypes.FILETIME created,exited,kernel,user;if(process.IsInvalid||!GetExitCodeProcess(process,out exit)||exit!=259||!GetProcessTimes(process,out created,out exited,out kernel,out user))throw new InvalidOperationException();long birth=(long)(((ulong)(uint)created.dwHighDateTime<<32)|(uint)created.dwLowDateTime);if(compilerParentId==0){compilerParentId=expected;compilerParentBirth=birth;}if(compilerParentId!=expected||compilerParentBirth!=birth)throw new InvalidOperationException();IntPtr token;if(!OpenProcessToken(process,8,out token))throw new InvalidOperationException();try{using(var identity=new System.Security.Principal.WindowsIdentity(token)){if(identity.User==null||identity.User.Value!=sid)throw new InvalidOperationException();}}finally{CloseHandle(token);}if(!GetExitCodeProcess(process,out exit)||exit!=259)throw new InvalidOperationException();}}
`);
 worker=replaceOnce(worker,"Add-Type -TypeDefinition @'","if(-not ('AglitControllerBuildCustody' -as [type])){\nAdd-Type -TypeDefinition @'");
 worker=replaceOnce(worker,"'@\n$stage='native-'+$r.operation","'@\n}\n[AglitControllerBuildCustody]::CompilerParent([int]$r.pid,$sid)\n$stage='native-'+$r.operation");
 worker=replaceOnce(worker,"[AglitControllerBuildCustody]::Read($r.file,$sid,$r.private,[long]$r.maximum)|ConvertTo-Json -Compress","[pscustomobject]@{id=$r.id;proof=[AglitControllerBuildCustody]::Read($r.file,$sid,$r.private,[long]$r.maximum,$false,"+(allowEmpty?"$true":"$false")+")}|ConvertTo-Json -Depth 3 -Compress");
 worker="$sequence=1\nwhile($null -ne ($line=[Console]::In.ReadLine())){\n"+worker+"\n}\n";
 const program=path.win32.join('C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 need(process.env.SystemRoot===undefined||process.env.SystemRoot.toLowerCase()==='c:\\windows');
 const child=require('node:child_process').spawn(program,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',"$code=[Console]::In.ReadLine();&([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($code))))"],{env:nativeEnvironment(),windowsHide:true,stdio:['pipe','pipe','pipe']});
 let failure=null,pending=null,buffer='',stderrBytes=0,diagnostic='',sequence=0,closing=false,exit=null,chain=Promise.resolve();
 const unavailable=()=>{
  const stage=/^Windows build custody denied: (request|parent-identity|native-compiler|native-file|native-protect-private-directory)$/.exec(diagnostic.trim())?.[1];
  return Object.assign(Error('Native Windows compiler custody session unavailable'+(stage?' ('+stage+')':'')),{code:'AGLIT_WINDOWS_COMPILER_CUSTODY_UNAVAILABLE',...(stage?{nativeStage:stage}:{})});
 };
 const fail=()=>{failure??=unavailable();if(pending){clearTimeout(pending.timer);pending.reject(failure);pending=null;}if(!child.stdin.destroyed)child.stdin.end();};
 const childClosed=new Promise(resolve=>child.once('close',(code,signal)=>{exit={code,signal};if(!closing||pending||code!==0||signal)fail();resolve();}));
 child.once('error',fail);child.stdin.on('error',fail);child.stdout.on('error',fail);child.stderr.on('error',fail);
 child.stderr.on('data',chunk=>{stderrBytes+=chunk.length;if(stderrBytes>4096)fail();else diagnostic+=chunk.toString('utf8');});
 child.stdout.on('data',chunk=>{
  buffer+=chunk.toString('utf8');if(buffer.length>65536){fail();return;}
  let newline;while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);if(!line)continue;
   try{const result=JSON.parse(line);closedResponse(result);need(pending&&result.id===pending.id);const current=pending;pending=null;clearTimeout(current.timer);current.resolve(result.proof);}catch{fail();return;}
  }
 });
 child.stdin.write(Buffer.from(worker,'utf8').toString('base64')+'\n');
 function closedResponse(value){closed(value,['id','proof']);need(Number.isSafeInteger(value.id)&&value.id>0&&value.id<=8192);}
 const admit=(file,bytes)=>{
  need(!closing&&Buffer.isBuffer(bytes)&&bytes.length>=(allowEmpty?0:1)&&bytes.length<=maxFileBytes);absolute(file);const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative));
  const expected=hash(bytes),length=bytes.length;
  const result=chain.then(async()=>{
   if(failure||exit)throw failure??unavailable();const id=++sequence;need(id<=8192);
   const request=JSON.stringify({file,maximum:maxFileBytes,operation:'file',pid:process.pid,private:false,id});need(Buffer.byteLength(request)<=8192);
   const proof=await new Promise((resolve,reject)=>{pending={id,resolve,reject,timer:setTimeout(()=>{fail();child.kill();},30000)};child.stdin.write(request+'\n');});
   fileProof(proof,false);need(proof.bytes===length&&proof.sha256===expected&&hash(bytes)===expected);return Object.freeze(proof);
  });
  chain=result.catch(()=>{fail();});return result;
 };
 let closePromise;
 const close=()=>closePromise??=(async()=>{
  closing=true;await chain;if(!child.stdin.destroyed)child.stdin.end();
  let timer;await Promise.race([childClosed,new Promise(resolve=>{timer=setTimeout(()=>{fail();child.kill();resolve();},35000);})]);clearTimeout(timer);
  if(!exit){let killTimer;await Promise.race([childClosed,new Promise(resolve=>{killTimer=setTimeout(resolve,5000);})]);clearTimeout(killTimer);}
  need(exit&&exit.code===0&&!exit.signal&&!buffer.trim()&&!failure);
 })();
 return Object.freeze({admit,close});
}
function admitWindowsDirectory(file,privacy){need(arguments.length===2&&typeof privacy==='boolean');absolute(file);const proof=fileProof(native('file',file,1,privacy),privacy);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);}
function admitPublicWindowsGitDirectories(directory,common){
 need(arguments.length===2);absolute(directory);absolute(common);need(path.win32.join(directory,'.git').toLowerCase()===common.toLowerCase());
 for(const file of [directory,common]){const stat=fs.lstatSync(file);need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(file)===path.resolve(file));}
 const result=native('public-git-directories',[directory,common],1,false),shape=schema.$defs.publicGitDirectoriesProof;closed(result,shape.required);need(result.kind===shape.properties.kind.const&&Array.isArray(result.files)&&result.files.length===2);
 const proofs=result.files.map(row=>fileProof(row,false));need(proofs[0].sid===proofs[1].sid&&proofs[0].identity!==proofs[1].identity&&proofs.every(row=>row.bytes===0&&row.sha256===null));return Object.freeze(proofs.map(row=>Object.freeze(row)));
}
function windowsPrivateOutputTypeSource(){const start=script.indexOf('using System;'),end=script.indexOf("\n'@\n$stage='native-'");need(start>=0&&end>start&&script.indexOf('using System;',start+1)<0);return script.slice(start,end);}
function validatePrivateWindowsWrite(file,bytes){need(Buffer.isBuffer(bytes)&&bytes.length>=1&&bytes.length<=4194304);absolute(file);need(!fs.existsSync(file));}
function writePrivateWindowsFile(file,bytes){need(arguments.length===2);validatePrivateWindowsWrite(file,bytes);const proof=fileProof(native('write-private-file',file,bytes.length,true,bytes),true);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&heldPrivateWindowsBytes(file,bytes.length).equals(bytes));return Object.freeze(proof);}
function replacePrivateWindowsReceipt(file,previousSha256,bytes){
 need(arguments.length===3&&Buffer.isBuffer(bytes)&&bytes.length>=1&&bytes.length<=65536);
 absolute(file);need(path.win32.basename(file)==='publication.json');
 const proof=fileProof(native('replace-private-receipt',file,bytes.length,true,bytes,previousSha256),true);
 need(proof.bytes===bytes.length&&proof.sha256===hash(bytes));return Object.freeze(proof);
}
function createPrivateWindowsDirectory(file){need(arguments.length===1);absolute(file);need(!fs.existsSync(file));const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative));const proof=fileProof(native('create-directory',file,1,true),true);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);}
function validatePrivateWindowsChild(parent,file){need(typeof parent==='string');absolute(file);if(parent.toLowerCase()!==path.win32.parse(file).root.toLowerCase())absolute(parent);need(path.win32.dirname(file).toLowerCase()===parent.toLowerCase()&&!fs.existsSync(file));}
function createPrivateWindowsChild(parent,file){need(arguments.length===2);validatePrivateWindowsChild(parent,file);// NewDirectory holds every original ancestor without delete sharing and rechecks its native metadata/ACL before returning.
 const proof=fileProof(native('create-directory',file,1,true),true);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);}
// Each directory still goes through NewDirectory's ancestor, ACL and handle checks.
function createPrivateWindowsDirectories(paths) {
 need(Array.isArray(paths)&&paths.length>=1&&paths.length<=66);
 const seen=new Set();
 for(const file of paths){
  absolute(file);
  const key=file.toLowerCase();
  need(!seen.has(key)&&!fs.existsSync(file));
  seen.add(key);
 }
 const result=native('create-directories',paths,1,true);
 closed(result,['kind','files']);
 need(result.kind==='aglit-windows-private-directories-v1'&&Array.isArray(result.files)&&result.files.length===paths.length);
 const proofs=result.files.map(value=>fileProof(value,true));
 need(proofs.every(row=>row.bytes===0&&row.sha256===null&&row.sid===proofs[0].sid)&&new Set(proofs.map(row=>row.identity)).size===paths.length);
}
function holdBytesForNativeProof(file,maximum){
 absolute(file);need(Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=134217728);
 const before=fs.lstatSync(file);
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 const stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');
 try{
  need(stamp(fs.fstatSync(fd))===stamp(before));
  const bounded=Buffer.alloc(before.size+1);let size=0;
  while(size<bounded.length){const count=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!count)break;size+=count;}
  need(size===before.size&&size<=maximum);
  const bytes=bounded.subarray(0,size);
  return {verify(result,privacy){
   const proof=fileProof(result,privacy);
   need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));
   return bytes;
  },close:()=>fs.closeSync(fd)};
 }catch(error){fs.closeSync(fd);throw error;}
}
// The step log names where a refused file lives, not its full path (which holds
// the user's name). error.message stays exact: inspectors match it to the byte.
function custodyLocation(file){
 try{
  const roots=[[repo,'the build source'],[path.win32.join(os.homedir(),'.aglit-ai','pipelines'),'the Pipeline work folder'],
   ...(process.env.APPDATA?[[path.win32.join(process.env.APPDATA,'Aglit Computer Use (Staging)'),'the Staging app profile']]:[])];
  for(const [root,label] of roots){
   const relative=path.win32.relative(root,file);
   if(!relative||relative.startsWith('..')||path.win32.isAbsolute(relative))continue;
   return relative.split('\\').map(part=>part.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{12,}/gi,'*').replace(/[^\w.*-]/g,'_').slice(0,80)).join('\\')+' under '+label;
  }
  return 'a file outside the build source and Pipeline folders';
 }catch{return 'a file whose location could not be described';}
}
function noteCustodyLocation(error,file,privacy){
 try{
  if(error&&typeof error==='object'&&error.custodyDetail===undefined&&/^Native Windows build custody (?:unavailable \(|required$)/.test(error.message))
   error.custodyDetail='Windows build custody refused '+custodyLocation(file)+(error.message==='Native Windows build custody required'?
    ': it is missing, empty, too large, linked or not a plain file.':privacy?
    ': it, or the folder that holds it, is not private. Both must be owned by this user, with a protected access list (no inherited entries) that allows only this user and SYSTEM.':
    ': it is not owned by this user or others may change it.');
 }catch{/* A diagnostic never replaces the original failure. */}
 return error;
}
function readHeldBytes(file,maximum,privacy,privateChild=true){
 let held;
 try{held=holdBytesForNativeProof(file,maximum);return held.verify(native(privacy&&privateChild?'private-child-file':'file',file,maximum,privacy),privacy);}
 catch(error){throw noteCustodyLocation(error,file,privacy);}
 finally{held?.close();}
}
// One fresh helper per check. The profile and its parent still get separate
// private ACL checks, and ReadPrivateChild rechecks the parent around the read.
async function readSchedulerInstallation(profile){
 need(process.platform==='win32'&&path.resolve(absolute(profile))===profile);
 const file=path.join(path.dirname(profile),'installation.json');
 const held=holdBytesForNativeProof(file,65536);
 try{return held.verify(await nativeAsync('scheduler-installation',profile,65536,true),true);}
 finally{held.close();}
}
async function heldPrivateWindowsBytesAsync(file,maximum){
 let held;
 try{held=holdBytesForNativeProof(file,maximum);return held.verify(await nativeAsync('private-child-file',file,maximum,true),true);}
 catch(error){throw noteCustodyLocation(error,file,true);}
 finally{held?.close();}
}
// Sync form of admitOrProtectEmptyPrivateWindowsDirectoryAsync, for writers that
// must finish a private record before they return.
function protectEmptyPrivateWindowsDirectory(file){
 need(arguments.length===1);absolute(file);
 const proof=fileProof(native('protect-private-directory',file,1,true),true);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);
}
async function admitOrProtectEmptyPrivateWindowsDirectoryAsync(file){
 need(arguments.length===1);absolute(file);
 const proof=fileProof(await nativeAsync('protect-private-directory',file,1,true),true);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);
}
async function admitPrivateWindowsDirectoryAsync(file){
 absolute(file);
 const proof=fileProof(await nativeAsync('file',file,1,true),true);
 need(proof.bytes===0&&proof.sha256===null);
 return Object.freeze(proof);
}
async function createPrivateWindowsChildAsync(parent,file){
 validatePrivateWindowsChild(parent,file);
 const proof=fileProof(await nativeAsync('create-directory',file,1,true),true);
 need(proof.bytes===0&&proof.sha256===null);
 return Object.freeze(proof);
}
async function writePrivateWindowsFileAsync(file,bytes){
 validatePrivateWindowsWrite(file,bytes);
 const proof=fileProof(await nativeAsync('write-private-file',file,bytes.length,true,bytes),true);
 need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&(await heldPrivateWindowsBytesAsync(file,bytes.length)).equals(bytes));
 return Object.freeze(proof);
}
function heldBytes(file,maximum=65536){absolute(file);const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');try{need(stamp(fs.fstatSync(fd))===stamp(before));const bytes=fs.readFileSync(fd);const proof=fileProof(native('file',file,maximum,false),false);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));return bytes;}finally{fs.closeSync(fd);}}
function heldProtectedWindowsFileBytes(file,maximum=65536){return readHeldBytes(file,maximum,true,false);}
function heldPrivateWindowsBytes(file,maximum=65536){return readHeldBytes(file,maximum,true);}
// Hold every original file open across one native compiler/ACL pass. Nothing
// is cached: every byte, current path, owner and protected ACL is re-admitted.
function heldPrivateWindowsBatch(files,maximum=65536){
 need(Array.isArray(files)&&files.length>=1&&files.length<=256&&new Set(files.map(file=>absolute(file).toLowerCase())).size===files.length&&Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=65536);
 const held=[],stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');
 try{
  for(const file of files){const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());
   const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),row={file,before,fd};held.push(row);need(stamp(fs.fstatSync(fd))===stamp(before));
   const bounded=Buffer.alloc(before.size+1);let size=0;while(size<bounded.length){const count=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!count)break;size+=count;}need(size===before.size);row.bytes=bounded.subarray(0,size);
  }
  let result;try{result=native('private-child-files',files,maximum,true);}
  catch(error){if(noteCustodyLocation(error,files[0],true).custodyDetail)error.custodyDetail=error.custodyDetail.replace('refused ','refused one of '+files.length+' files; the first is ');throw error;}
  const shape=schema.$defs.privateFilesProof;closed(result,shape.required);
  need(result.kind===shape.properties.kind.const&&Array.isArray(result.files)&&result.files.length===held.length);
  for(const [index,row]of held.entries()){const proof=fileProof(result.files[index],true);need(proof.sid===result.files[0].sid&&proof.bytes===row.bytes.length&&proof.sha256===hash(row.bytes)&&stamp(fs.fstatSync(row.fd))===stamp(row.before)&&stamp(fs.lstatSync(row.file))===stamp(row.before));}
  return held.map(row=>row.bytes);
 }finally{for(const row of held)fs.closeSync(row.fd);}
}

// A frozen manifest supplies this bounded file set. Keep every original Node
// descriptor until all fresh native batch proofs and current paths agree.
function heldPublicWindowsBatch(files,maximum=33554432){
 need(Array.isArray(files)&&files.length>=1&&files.length<=4096&&new Set(files.map(file=>absolute(file).toLowerCase())).size===files.length&&Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=33554432);
 const held=[],stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');let total=0,sid;
 try{
  for(const file of files){const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());total+=before.size;need(total<=134217728);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),row={file,before,fd};held.push(row);need(stamp(fs.fstatSync(fd))===stamp(before));const bytes=Buffer.alloc(before.size+1);let size=0;while(size<bytes.length){const count=fs.readSync(fd,bytes,size,bytes.length-size,size);if(!count)break;size+=count;}need(size===before.size);row.bytes=bytes.subarray(0,size);}
  for(let offset=0;offset<held.length;offset+=256){const rows=held.slice(offset,offset+256),result=native('files',rows.map(row=>row.file),maximum,false);closed(result,schema.$defs.filesProof.required);need(result.kind===schema.$defs.filesProof.properties.kind.const&&Array.isArray(result.files)&&result.files.length===rows.length);for(const [index,row]of rows.entries()){const proof=fileProof(result.files[index],false);sid??=proof.sid;need(proof.sid===sid&&proof.bytes===row.bytes.length&&proof.sha256===hash(row.bytes));}}
  for(const row of held)need(stamp(fs.fstatSync(row.fd))===stamp(row.before)&&stamp(fs.lstatSync(row.file))===stamp(row.before));return held.map(row=>row.bytes);
 }finally{for(const row of held)fs.closeSync(row.fd);}
}
function admitWindowsDirectoryBatch(files,privacy){
 need(Array.isArray(files)&&files.length>=1&&files.length<=256&&new Set(files.map(file=>absolute(file).toLowerCase())).size===files.length&&typeof privacy==='boolean');const result=native('files',files,1,privacy);closed(result,schema.$defs.filesProof.required);need(result.kind===schema.$defs.filesProof.properties.kind.const&&Array.isArray(result.files)&&result.files.length===files.length);let sid;for(const raw of result.files){const proof=fileProof(raw,privacy);sid??=proof.sid;need(proof.sid===sid&&proof.bytes===0&&proof.sha256===null);}return Object.freeze(result.files.map(proof=>Object.freeze(proof)));
}
// Separate zero-byte inspection only for the shared baseline's exact public
// marker allowlist inside a canonical native guest App. Ordinary byte readers,
// artifact admission and private receipts remain strictly nonempty.
function admitWindowsEmptyFiles(app,files){
 absolute(app);need(/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/win-unpacked$/.test(path.win32.relative(repo,app).split('\\').join('/')));
 const rule=require('./customer-windows-guest-baseline.schema.json').properties.files.items.allOf.find(row=>row.if?.properties?.bytes?.const===0),allowed=new Set(rule.then.properties.path.enum);
 need(Array.isArray(files)&&files.length>=1&&files.length<=256&&new Set(files.map(file=>absolute(file).toLowerCase())).size===files.length);
 const held=[],stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');
 try{for(const file of files){need(allowed.has(path.win32.relative(app,file).split('\\').join('/')));const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size===0&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);held.push({file,before,fd});need(stamp(fs.fstatSync(fd))===stamp(before));}
  const result=native('empty-files',files,1,false);closed(result,schema.$defs.filesProof.required);need(result.kind===schema.$defs.filesProof.properties.kind.const&&result.files.length===files.length);let sid;
  for(const [index,row]of held.entries()){const proof=fileProof(result.files[index],false);sid??=proof.sid;need(proof.sid===sid&&proof.bytes===0&&proof.sha256===rule.then.properties.sha256.const&&stamp(fs.fstatSync(row.fd))===stamp(row.before)&&stamp(fs.lstatSync(row.file))===stamp(row.before));}return Object.freeze(result.files.map(proof=>Object.freeze(proof)));
 }finally{for(const row of held)fs.closeSync(row.fd);}
}
// Streaming release evidence only. Byte readers and the reusable compiler
// session retain their smaller independent ceilings and never use this route.
function admitWindowsArtifactFiles(files,privacy=false){
 need(Array.isArray(files)&&files.length>=1&&files.length<=256&&typeof privacy==='boolean'&&new Set(files.map(file=>absolute(file).toLowerCase())).size===files.length);
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':'),held=[];
 try{
  for(const file of files){const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=2147483647&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);held.push({file,before,fd});need(stamp(fs.fstatSync(fd))===stamp(before));}
  const result=native('artifact-files',files,2147483647,privacy),shape=schema.$defs.artifactFilesProof;closed(result,shape.required);need(result.kind===shape.properties.kind.const&&Array.isArray(result.files)&&result.files.length===held.length);let sid;
  for(const [index,row]of held.entries()){const proof=result.files[index],rule=schema.$defs.artifactFileProof;closed(proof,rule.required);need(proof.kind===rule.properties.kind.const&&typeof proof.sid==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(proof.sid)&&typeof proof.identity==='string'&&/^[a-f0-9]{8}:[a-f0-9]{16}$/.test(proof.identity)&&proof.private===privacy&&proof.bytes===row.before.size&&typeof proof.sha256==='string'&&/^[a-f0-9]{64}$/.test(proof.sha256));sid??=proof.sid;need(proof.sid===sid&&stamp(fs.fstatSync(row.fd))===stamp(row.before)&&stamp(fs.lstatSync(row.file))===stamp(row.before));}
  return Object.freeze(result.files.map(proof=>Object.freeze(proof)));
 }finally{for(const row of held)fs.closeSync(row.fd);}
}
function admitCanonicalWindowsQueues(root){need(arguments.length===1&&process.platform==='win32'&&root===repo&&fs.realpathSync(root).toLowerCase()===root.toLowerCase()&&os.getPriority()===os.constants.priority.PRIORITY_NORMAL&&process.env.AGLIT_LOW_RESOURCE_ACTIVE==='1'&&process.env.AGLIT_LOW_RESOURCE_LEASE_HELD==='1');
 const before=native('queues',absolute(process.execPath),134217728,false);closed(before,['kind','sid','processes','finiteRoot','interpreter']);need(before.kind==='aglit-windows-build-queue-proof-v1'&&typeof before.sid==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(before.sid)&&Array.isArray(before.processes)&&before.processes.length===2);
 const interpreter=fileProof(before.interpreter,false);need(interpreter.sid===before.sid&&interpreter.bytes>0&&interpreter.sha256!==null);
 const rows=new Map();for(const row of before.processes){closed(row,schema.$defs.processProof.required);need(['heavy','finite'].includes(row.kind)&&!rows.has(row.kind)&&Number.isSafeInteger(row.pid)&&row.pid>1&&Number.isSafeInteger(row.parent)&&row.parent>0&&Number.isSafeInteger(row.birth)&&row.birth>0);absolute(row.script);rows.set(row.kind,row);}
 const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const source=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',env:gitEnv,stdio:['ignore','pipe','ignore']}).trim();need(/^[a-f0-9]{40}$/.test(source));
 const checkWrapper=(kind,relative)=>{const row=rows.get(kind);need(row&&row.script.toLowerCase()===path.join(root,relative).toLowerCase());for(const name of [relative,'scripts/dev/cpu-work-capacity.js',...(kind==='heavy'?['scripts/deploy/heavy-deploy-lease-disk-admission.cjs']:[]),...(kind==='finite'?['scripts/dev/process-owner-watchdog.js','scripts/dev/windows-work-invocation.cjs','scripts/dev/windows-work-invocation.ps1']:[])]){const expected=execFileSync('git',['-C',root,'show',source+':'+name],{env:gitEnv,stdio:['ignore','pipe','ignore'],maxBuffer:1048576});need(hash(heldBytes(path.join(root,name),1048576))===hash(expected));}return row;};
 const heavy=checkWrapper('heavy','scripts/deploy/with-heavy-deploy-lease.js'),finite=checkWrapper('finite','scripts/dev/low-resource-run.js');
 const deployment=path.join(os.userInfo().homedir,'.aglit-ai/deploy/aglit-ai'),sharedHeavyRoot=path.join(deployment,'.deploy-locks'),heavyRoot=process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT||sharedHeavyRoot;need(process.env.AGLIT_DEPLOY_WORK_DIR===undefined||process.env.AGLIT_DEPLOY_WORK_DIR===deployment);need(heavyRoot===sharedHeavyRoot||(path.dirname(path.dirname(heavyRoot))===sharedHeavyRoot&&path.basename(path.dirname(heavyRoot))==='build-invocations'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(heavyRoot))));need(Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)===heavy.pid);
 const heavyLease=JSON.parse(heldBytes(path.join(heavyRoot,'build.lease/owner.json')));need(heavyLease.pid===heavy.pid&&heavyLease.family==='build');
 const finiteBase=absolute(before.finiteRoot),finiteRoot=absolute(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT||finiteBase);need(finiteRoot.toLowerCase()===finiteBase.toLowerCase()||(path.dirname(finiteRoot).toLowerCase()===finiteBase.toLowerCase()&&/^aglit-work-invocation-[A-Za-z0-9]{6}$/.test(path.basename(finiteRoot))));let found=false;
 for(const slot of [0,1]){const file=path.join(finiteRoot,`aglit-low-resource-${os.userInfo().uid}-${slot}.lock/owner.json`);if(!fs.existsSync(file))continue;const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let candidate;try{const bytes=Buffer.alloc(64);const count=fs.readSync(fd,bytes,0,64,0);candidate=Number(/^\{\s*"pid"\s*:\s*([1-9]\d*)\s*,/.exec(bytes.subarray(0,count).toString())?.[1]);}finally{fs.closeSync(fd);}if(candidate!==finite.pid)continue;const own=JSON.parse(heldBytes(file));need(own.pid===finite.pid);found=true;break;}need(found);
 const after=native('queues',absolute(process.execPath),134217728,false);need(JSON.stringify(after)===JSON.stringify(before));return Object.freeze({heavyPid:heavy.pid,finitePid:finite.pid});
}
function privatizeWindowsSourceFiles(files){
 need(arguments.length===1&&Array.isArray(files)&&files.length>=1&&files.length<=128);const seen=new Set();
 for(const file of files){absolute(file);const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative)&&!relative.split('\\').some(p=>p==='node_modules'||p.startsWith('.env'))&&!seen.has(file.toLowerCase()));seen.add(file.toLowerCase());const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink>1&&before.size<=134217728)}
 const proofs=native('detach-source',files,134217728,false);need(Array.isArray(proofs)&&proofs.length===files.length);
 return Object.freeze(proofs.map((row,index)=>{const proof=fileProof(row,false),after=fs.lstatSync(files[index]);need(after.nlink===1&&proof.bytes===after.size);return Object.freeze(proof)}));
}
function admitWindowsSourceLeaseFile(file){need(arguments.length===1&&file.toLowerCase()===path.join(repo,'packages/desktop-app/.dev/source-preparation/owner.sqlite').toLowerCase());return fileProof(native('source-lease-file',file,65536,true),true);}
// Private initialized OS-lock page only. No application data, ACL rewrite or legacy source
// lease path is admitted by this separate receipt-selection namespace.
function admitWindowsReceiptSelectionFile(file){
 need(arguments.length===1&&file.toLowerCase()===path.join(repo,'.deploy-state/desktop-receipt-selection.sqlite').toLowerCase());
 const proof=fileProof(native('source-lease-file',file,65536,true),true);need(proof.bytes===4096);return proof;
}
module.exports={readSchedulerInstallation,protectEmptyPrivateWindowsDirectory,admitWindowsReceiptSelectionFile,admitOrProtectEmptyPrivateWindowsDirectoryAsync,admitPrivateWindowsDirectoryAsync,createPrivateWindowsChildAsync,heldPrivateWindowsBytesAsync,writePrivateWindowsFileAsync,createPrivateWindowsDirectories,privatizeWindowsSourceFiles,admitWindowsSourceLeaseFile,admitWindowsEmptyFiles,windowsPrivateOutputTypeSource,writePrivateWindowsFile,replacePrivateWindowsReceipt,admitWindowsArtifactFiles,heldPublicWindowsBatch,admitWindowsDirectoryBatch,heldProtectedWindowsFileBytes,createWindowsCompilerSnapshotSession,admitWindowsCompilerSnapshot,admitWindowsDirectory,admitPublicWindowsGitDirectories,createPrivateWindowsDirectory,admitCanonicalWindowsQueues,heldBytes,createPrivateWindowsChild,heldPrivateWindowsBytes,heldPrivateWindowsBatch};
