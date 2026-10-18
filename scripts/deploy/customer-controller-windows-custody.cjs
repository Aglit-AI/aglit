'use strict';
// Build-only native custody. This module is never a controller/guest resource.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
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
if(($r.PSObject.Properties.Name|Sort-Object)-join ',' -cne 'file,maximum,operation,pid,private'){throw 'Closed native request required'}
if($r.pid -isnot [int] -or $r.pid -lt 2 -or $r.operation -cnotin @('file','private-child-file','private-child-files','create-directory','queues') -or $r.private -isnot [bool] -or $r.maximum -isnot [int] -or $r.maximum -lt 1 -or $r.maximum -gt 134217728){throw 'Typed native request required'}
if($r.operation -ceq 'private-child-files'){
 if($r.file -isnot [array] -or $r.file.Count -lt 1 -or $r.file.Count -gt 256 -or $r.private -cne $true -or $r.maximum -gt 65536){throw 'Bounded private files required'}
 $seen=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
 foreach($file in $r.file){if($file -isnot [string] -or $file.Length -gt 4096 -or $file -notmatch '^[A-Za-z]:\\' -or $file -match '[\x00-\x1f\x7f]' -or [IO.Path]::GetFullPath($file) -ine $file -or !$seen.Add($file)){throw 'Distinct canonical private files required'}}
}elseif($r.operation -ceq 'queues'){if($r.file -isnot [string] -or $r.private -cne $false -or $r.maximum -ne 134217728 -or $r.file -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($r.file) -ine $r.file){throw 'Closed queue request required'}}else{
 if($r.file -isnot [string] -or $r.file.Length -gt 4096 -or $r.file -notmatch '^[A-Za-z]:\\' -or $r.file -match '[\x00-\x1f\x7f]' -or [IO.Path]::GetFullPath($r.file) -ine $r.file){throw 'Canonical native file required'}
 if($r.operation -ceq 'create-directory' -and ($r.private -cne $true -or $r.maximum -ne 1)){throw 'New private directory required'}
 if($r.operation -ceq 'private-child-file' -and $r.private -cne $true){throw 'Private child file required'}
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
 [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes {public uint Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string file,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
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
 static bool Same(Info a,Info b){return a.Volume==b.Volume&&a.HighIndex==b.HighIndex&&a.LowIndex==b.LowIndex&&a.HighSize==b.HighSize&&a.LowSize==b.LowSize&&a.Attributes==b.Attributes&&a.Links==b.Links&&a.Written.dwHighDateTime==b.Written.dwHighDateTime&&a.Written.dwLowDateTime==b.Written.dwLowDateTime;}
 // Atomic queue heartbeat replacement must remain possible while reading.
 // The caller still checks the held file and current path identity after inspection.
 const uint ReadAndDeleteShare=0x00000001|0x00000004;
 public static Proof Read(string file,string sid,bool privacy,long maximum,bool allowInherited=false){using(SafeFileHandle handle=CreateFile(file,0x20081,ReadAndDeleteShare,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info before=Metadata(handle);bool directory=(before.Attributes&0x10)!=0;if(!String.Equals(NativePath(handle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,privacy,false,allowInherited);long length=((long)before.HighSize<<32)|before.LowSize;if(!directory&&(length<1||length>maximum))throw new InvalidOperationException();string digest=null;if(!directory){using(SHA256 sha=SHA256.Create()){using(FileStream stream=new FileStream(handle,FileAccess.Read,65536,false)){digest=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();Info after=Metadata(handle);if(!Same(before,after))throw new InvalidOperationException();Access(handle,sid,privacy,false,allowInherited);if(!String.Equals(NativePath(handle),file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();}}}return new Proof{sid=sid,identity=before.Volume.ToString("x8")+":"+before.HighIndex.ToString("x8")+before.LowIndex.ToString("x8"),bytes=directory?0:length,sha256=digest,@private=privacy};}}
 // Inherited child ACLs are accepted only under this held, protected original parent.
 // Every effective and inherit-only ACE must still be full-control owner or SYSTEM.
 public static Proof ReadPrivateChild(string file,string sid,long maximum){string parent=Path.GetDirectoryName(file);using(SafeFileHandle handle=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero)){Info before=Metadata(handle);if((before.Attributes&0x10)==0||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,true);Proof result=Read(file,sid,true,maximum,true);Info after=Metadata(handle);if(before.Volume!=after.Volume||before.HighIndex!=after.HighIndex||before.LowIndex!=after.LowIndex||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,true);return result;}}
 public static Proof NewDirectory(string file,string sid){var held=new System.Collections.Generic.List<SafeFileHandle>();try{string parent=Path.GetDirectoryName(file);while(!String.IsNullOrEmpty(parent)){SafeFileHandle handle=CreateFile(parent,0x20080,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);held.Add(handle);Info info=Metadata(handle);if((info.Attributes&0x10)==0||!String.Equals(NativePath(handle),parent,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();Access(handle,sid,false,String.Equals(parent,@"C:\",StringComparison.OrdinalIgnoreCase));string next=Path.GetDirectoryName(parent);if(next==parent)break;parent=next;}IntPtr descriptor;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out size))throw new InvalidOperationException();try{SecurityAttributes attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=descriptor,Inherit=false};if(!CreateDirectory(file,ref attributes))throw new InvalidOperationException();}finally{LocalFree(descriptor);}Proof result=Read(file,sid,true,1);foreach(SafeFileHandle handle in held){Metadata(handle);Access(handle,sid,false,String.Equals(NativePath(handle),@"C:\",StringComparison.OrdinalIgnoreCase));}return result;}finally{foreach(SafeFileHandle handle in held)handle.Dispose();}}
 public static string[] Arguments(string command){int count;IntPtr pointer=CommandLineToArgvW(command,out count);if(pointer==IntPtr.Zero||count<1||count>512)throw new InvalidOperationException();try{string[] result=new string[count];for(int i=0;i<count;i++)result[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer,i*IntPtr.Size));return result;}finally{LocalFree(pointer);}}
}
'@
$stage='native-'+$r.operation
if($r.operation -ceq 'file'){
 if($r.file -isnot [string] -or $r.private -isnot [bool] -or $r.maximum -lt 1 -or $r.maximum -gt 134217728){throw 'Bounded native file required'}
 [AglitControllerBuildCustody]::Read($r.file,$sid,$r.private,[long]$r.maximum)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'private-child-file'){
 if($r.private -cne $true){throw 'Private child file required'}
 [AglitControllerBuildCustody]::ReadPrivateChild($r.file,$sid,[long]$r.maximum)|ConvertTo-Json -Compress
}elseif($r.operation -ceq 'private-child-files'){
 $proofs=@(foreach($file in $r.file){[AglitControllerBuildCustody]::ReadPrivateChild($file,$sid,[long]$r.maximum)})
 [pscustomobject]@{kind='aglit-windows-build-private-files-proof-v1';files=$proofs}|ConvertTo-Json -Depth 4 -Compress
}elseif($r.operation -ceq 'create-directory'){
 if($r.file -isnot [string] -or $r.private -cne $true -or $r.maximum -ne 1){throw 'New private directory required'}
 [AglitControllerBuildCustody]::NewDirectory($r.file,$sid)|ConvertTo-Json -Compress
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
}catch{[Console]::Error.Write(('Windows build custody denied: '+$stage));exit 1}
`;
function native(operation,file,maximum,privacy){need(process.platform==='win32');const system='C:\\Windows';need(process.arch==='x64'&&(process.env.SystemRoot===undefined||process.env.SystemRoot.toLowerCase()===system.toLowerCase()));const program=path.win32.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const env={SystemRoot:system,WINDIR:system,PATH:path.win32.join(system,'System32'),PSModulePath:path.win32.join(system,'System32/WindowsPowerShell/v1.0/Modules')};
 for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=absolute(process.env[name]);
 let raw;try{raw=execFileSync(program,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({operation,file,maximum,private:privacy,pid:process.pid}),env,encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:['queues','private-child-files'].includes(operation)?120000:30000,maxBuffer:operation==='private-child-files'?262144:65536});}catch(error){
  const code=['ETIMEDOUT','ENOENT','EACCES','EPERM','ENOBUFS'].includes(error.code)?error.code:'native-exit';
  const diagnostic=Buffer.isBuffer(error.stderr)?error.stderr.toString('utf8'):String(error.stderr||'');
  const stage=/^Windows build custody denied: (request|parent-identity|native-compiler|native-file|native-private-child-file|native-private-child-files|native-create-directory|native-queues|queue-interpreter|queue-ancestor|queue-wrapper|queue-completeness)$/.exec(diagnostic)?.[1];
  throw Error(`Native Windows build custody unavailable (${code}${stage?': '+stage:''})`);
 }
 let result;try{result=JSON.parse(raw);}catch{throw Error('Closed native Windows custody proof required');}return result;
}
function fileProof(result,privacy){closed(result,schema.$defs.fileProof.required);need(result.kind===schema.$defs.fileProof.properties.kind.const&&typeof result.sid==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(result.sid)&&typeof result.identity==='string'&&/^[a-f0-9]{8}:[a-f0-9]{16}$/.test(result.identity)&&Number.isSafeInteger(result.bytes)&&result.bytes>=0&&result.bytes<=134217728&&result.private===privacy&&(result.sha256===null||typeof result.sha256==='string'&&/^[a-f0-9]{64}$/.test(result.sha256)));return result;}
function admitWindowsCompilerSnapshot(file,bytes){need(arguments.length===2&&Buffer.isBuffer(bytes)&&bytes.length>=1&&bytes.length<=33554432);absolute(file);const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative));const proof=fileProof(native('file',file,33554432,false),false);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes));return Object.freeze(proof);}
function admitWindowsDirectory(file,privacy){need(arguments.length===2&&typeof privacy==='boolean');absolute(file);const proof=fileProof(native('file',file,1,privacy),privacy);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);}
function createPrivateWindowsDirectory(file){need(arguments.length===1);absolute(file);need(!fs.existsSync(file));const relative=path.win32.relative(repo,file);need(relative&&!relative.startsWith('..')&&!path.win32.isAbsolute(relative));const proof=fileProof(native('create-directory',file,1,true),true);need(proof.bytes===0&&proof.sha256===null);return Object.freeze(proof);}
function createPrivateWindowsChild(parent,file){need(arguments.length===2);absolute(parent);absolute(file);need(path.win32.dirname(file).toLowerCase()===parent.toLowerCase()&&!fs.existsSync(file));const before=admitWindowsDirectory(parent,false);const proof=fileProof(native('create-directory',file,1,true),true),after=admitWindowsDirectory(parent,false);need(proof.bytes===0&&proof.sha256===null&&proof.sid===before.sid&&after.sid===before.sid&&after.identity===before.identity);return Object.freeze(proof);}
function readHeldBytes(file,maximum,privacy){absolute(file);need(Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=134217728);const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');try{need(stamp(fs.fstatSync(fd))===stamp(before));const bounded=Buffer.alloc(before.size+1);let size=0;while(size<bounded.length){const count=fs.readSync(fd,bounded,size,bounded.length-size,size);if(!count)break;size+=count;}need(size===before.size&&size<=maximum);const bytes=bounded.subarray(0,size),proof=fileProof(native(privacy?'private-child-file':'file',file,maximum,privacy),privacy);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));return bytes;}finally{fs.closeSync(fd);}}
function heldBytes(file,maximum=65536){absolute(file);const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>=1&&before.size<=maximum&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stamp=st=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,st.mode,st.nlink].join(':');try{need(stamp(fs.fstatSync(fd))===stamp(before));const bytes=fs.readFileSync(fd);const proof=fileProof(native('file',file,maximum,false),false);need(proof.bytes===bytes.length&&proof.sha256===hash(bytes)&&stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));return bytes;}finally{fs.closeSync(fd);}}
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
  const result=native('private-child-files',files,maximum,true),shape=schema.$defs.privateFilesProof;closed(result,shape.required);
  need(result.kind===shape.properties.kind.const&&Array.isArray(result.files)&&result.files.length===held.length);
  for(const [index,row]of held.entries()){const proof=fileProof(result.files[index],true);need(proof.sid===result.files[0].sid&&proof.bytes===row.bytes.length&&proof.sha256===hash(row.bytes)&&stamp(fs.fstatSync(row.fd))===stamp(row.before)&&stamp(fs.lstatSync(row.file))===stamp(row.before));}
  return held.map(row=>row.bytes);
 }finally{for(const row of held)fs.closeSync(row.fd);}
}

function admitCanonicalWindowsQueues(root){need(arguments.length===1&&process.platform==='win32'&&root===repo&&fs.realpathSync(root).toLowerCase()===root.toLowerCase()&&os.getPriority()===19&&process.env.AGLIT_LOW_RESOURCE_ACTIVE==='1'&&process.env.AGLIT_LOW_RESOURCE_LEASE_HELD==='1'&&process.env.AGLIT_LOW_RESOURCE_SERIALIZE==='1');
 const before=native('queues',absolute(process.execPath),134217728,false);closed(before,['kind','sid','processes','finiteRoot','interpreter']);need(before.kind==='aglit-windows-build-queue-proof-v1'&&typeof before.sid==='string'&&/^S-1-5-21-(\d+-){3}\d+$/.test(before.sid)&&Array.isArray(before.processes)&&before.processes.length===2);
 const interpreter=fileProof(before.interpreter,false);need(interpreter.sid===before.sid&&interpreter.bytes>0&&interpreter.sha256!==null);
 const rows=new Map();for(const row of before.processes){closed(row,schema.$defs.processProof.required);need(['heavy','finite'].includes(row.kind)&&!rows.has(row.kind)&&Number.isSafeInteger(row.pid)&&row.pid>1&&Number.isSafeInteger(row.parent)&&row.parent>0&&Number.isSafeInteger(row.birth)&&row.birth>0);absolute(row.script);rows.set(row.kind,row);}
 const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const source=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',env:gitEnv,stdio:['ignore','pipe','ignore']}).trim();need(/^[a-f0-9]{40}$/.test(source));
 const checkWrapper=(kind,relative)=>{const row=rows.get(kind);need(row&&row.script.toLowerCase()===path.join(root,relative).toLowerCase());for(const name of [relative,'scripts/dev/cpu-work-capacity.js',...(kind==='finite'?['scripts/dev/process-owner-watchdog.js']:[])]){const expected=execFileSync('git',['-C',root,'show',source+':'+name],{env:gitEnv,stdio:['ignore','pipe','ignore'],maxBuffer:1048576});need(hash(heldBytes(path.join(root,name),1048576))===hash(expected));}return row;};
 const heavy=checkWrapper('heavy','scripts/deploy/with-heavy-deploy-lease.js'),finite=checkWrapper('finite','scripts/dev/low-resource-run.js');
 const deployment=path.join(os.userInfo().homedir,'.aglit-ai/deploy/aglit-ai'),heavyRoot=path.join(deployment,'.deploy-locks');need(process.env.AGLIT_DEPLOY_WORK_DIR===undefined||process.env.AGLIT_DEPLOY_WORK_DIR===deployment);need(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT===undefined||process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT===heavyRoot);need(Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)===heavy.pid);
 const heavyLease=JSON.parse(heldBytes(path.join(heavyRoot,'build.lease/owner.json')));need(heavyLease.pid===heavy.pid&&heavyLease.family==='build');
 const finiteRoot=absolute(before.finiteRoot);need(process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT===undefined||process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT.toLowerCase()===finiteRoot.toLowerCase());let found=false;
 for(const slot of [0,1]){const file=path.join(finiteRoot,`aglit-low-resource-${os.userInfo().uid}-${slot}.lock/owner.json`);if(!fs.existsSync(file))continue;const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let candidate;try{const bytes=Buffer.alloc(64);const count=fs.readSync(fd,bytes,0,64,0);candidate=Number(/^\{\s*"pid"\s*:\s*([1-9]\d*)\s*,/.exec(bytes.subarray(0,count).toString())?.[1]);}finally{fs.closeSync(fd);}if(candidate!==finite.pid)continue;const own=JSON.parse(heldBytes(file));need(own.pid===finite.pid);found=true;break;}need(found);
 const after=native('queues',absolute(process.execPath),134217728,false);need(JSON.stringify(after)===JSON.stringify(before));return Object.freeze({heavyPid:heavy.pid,finitePid:finite.pid});
}
module.exports={admitWindowsCompilerSnapshot,admitWindowsDirectory,createPrivateWindowsDirectory,admitCanonicalWindowsQueues,heldBytes,createPrivateWindowsChild,heldPrivateWindowsBytes,heldPrivateWindowsBatch};
