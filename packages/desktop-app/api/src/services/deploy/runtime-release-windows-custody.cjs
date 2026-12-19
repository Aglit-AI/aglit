'use strict';
// Windows ACLs and native handles, rather than POSIX uid/mode emulation.
const fs=require('node:fs'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const proof=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadLine()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;
using Microsoft.Win32.SafeHandles;
public sealed class RuntimePathFacts { public byte[] Security; }
public sealed class RuntimePathEntry { public string FullName; public bool Directory; }
public static class RuntimeHandles {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint n,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("advapi32.dll",SetLastError=true)] static extern uint GetSecurityInfo(SafeFileHandle h,uint type,uint flags,out IntPtr o,out IntPtr g,out IntPtr d,out IntPtr s,out IntPtr descriptor);
 [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr p);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr FindFirstFile(string p,out FindData d);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool FindNextFile(IntPtr h,out FindData d);
 [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string p,ref SecurityAttributes a);
 [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public uint Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit; }
 [StructLayout(LayoutKind.Sequential)] struct Info {
  public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;
  public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
 }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct FindData {
  public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;
  public uint SizeHigh,SizeLow,Reserved0,Reserved1;
  [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string Name;
  [MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)]public string Alternate;
 }
 static string LongPath(string p) {
  if(p==null||p.Length<3||p.Length>=32760||p[1]!=':'||p[2]!='\\')throw new InvalidOperationException("Canonical runtime drive path required");
  return @"\\?\"+p;
 }
 static SafeFileHandle OpenCore(string p,bool directory,bool unlinked,uint access,uint sharing) {
  var h=CreateFile(LongPath(p),access,sharing,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
  Info i;
  if(h.IsInvalid||!GetFileInformationByHandle(h,out i)||(i.Attributes&0x400)!=0||((i.Attributes&0x10)!=0)!=directory||unlinked&&i.Links!=1){h.Dispose();throw new InvalidOperationException("Runtime handle custody denied");}
  var actual=new StringBuilder(32768);uint length=GetFinalPathNameByHandle(h,actual,32768,0);
  if(length<5||length>=32768||!String.Equals(actual.ToString(),@"\\?\"+p,StringComparison.OrdinalIgnoreCase)){h.Dispose();throw new InvalidOperationException("Canonical runtime handle required");}
  return h;
 }
 public static SafeFileHandle Open(string p,bool directory) { return OpenCore(p,directory,!directory,directory?0u:0x80000000u,directory?3u:1u); }
 public static RuntimePathFacts Inspect(string p,bool directory) {
  using(var h=OpenCore(p,directory,false,0x20000,3)) {
   IntPtr owner,group,dacl,sacl,descriptor;
   uint status=GetSecurityInfo(h,1,5,out owner,out group,out dacl,out sacl,out descriptor);
   if(status!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException("Native runtime ACL unavailable");
   try {
    uint length=GetSecurityDescriptorLength(descriptor);if(length<20||length>65536)throw new InvalidOperationException("Bounded runtime ACL required");
    var bytes=new byte[length];Marshal.Copy(descriptor,bytes,0,(int)length);var acl=new RawSecurityDescriptor(bytes,0);
    if(acl.Owner==null||acl.DiscretionaryAcl==null||(acl.ControlFlags&ControlFlags.DiscretionaryAclPresent)==0)throw new InvalidOperationException("Explicit runtime owner and DACL required");
    return new RuntimePathFacts{Security=bytes};
   } finally {LocalFree(descriptor);}
  }
 }
 public static RuntimePathEntry[] Children(string p) {
  FindData d;var h=FindFirstFile(LongPath(p).TrimEnd('\\')+@"\*",out d);
  if(h==new IntPtr(-1)){int code=Marshal.GetLastWin32Error();if(code==2)return new RuntimePathEntry[0];throw new Win32Exception(code,"Native runtime enumeration unavailable");}
  var rows=new List<RuntimePathEntry>();try {
   for(;;) {
    if(d.Name!="."&&d.Name!="..") {
     if(rows.Count>=24000)throw new InvalidOperationException("Runtime tree exceeds bounds");
     rows.Add(new RuntimePathEntry{FullName=p.TrimEnd('\\')+@"\"+d.Name,Directory=(d.Attributes&0x10)!=0});
    }
    if(!FindNextFile(h,out d)){if(Marshal.GetLastWin32Error()!=18)throw new InvalidOperationException("Native runtime enumeration incomplete");break;}
   }
   return rows.ToArray();
  }finally{FindClose(h);}
 }
 public static void CreatePrivate(string p,byte[] descriptor) {
  if(descriptor==null||descriptor.Length<20||descriptor.Length>65536)throw new InvalidOperationException("Bounded runtime directory ACL required");
  var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try {
   var attributes=new SecurityAttributes{Length=(uint)Marshal.SizeOf(typeof(SecurityAttributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};
   if(!CreateDirectory(LongPath(p),ref attributes))throw new Win32Exception(Marshal.GetLastWin32Error(),"New private runtime directory required");
  }finally{pin.Free();}
 }
}

'@

if($r.privateFiles){$allowed=@($sid.Value,'S-1-5-18')}
function Prove([string]$p,[bool]$directory) {
 $native=[RuntimeHandles]::Inspect($p,$directory)
 $a=if($directory){New-Object Security.AccessControl.DirectorySecurity}else{New-Object Security.AccessControl.FileSecurity}
 $a.SetSecurityDescriptorBinaryForm([byte[]]$native.Security)
 if($r.publicFiles){
  $owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value
  $nativeOwners=@($sid.Value,'S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
  if($p -match '^[A-Za-z]:\\$'){$nativeOwners+= 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'}
  if($owner -notin $nativeOwners){throw 'Protected installed code owner required'}
  $writes=[int64]([Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor 0x50000000)
  foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
   if(($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0){continue}
   if($rule.AccessControlType -eq 'Allow' -and ([int64]$rule.FileSystemRights -band $writes) -ne 0 -and $rule.IdentityReference.Value -notin $nativeOwners){
    if(!($p -match '^[A-Za-z]:\\$' -and $rule.IdentityReference.Value -eq 'S-1-5-11' -and [int64]$rule.FileSystemRights -eq 4)){throw 'Writable installed code refused'}
   }
  }
  return
 }
 if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'Original runtime user required'}
 foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed){throw 'Private runtime ACL required'}
 }
}
if($r.create){
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
 }
 [RuntimeHandles]::CreatePrivate($r.root,$acl.GetSecurityDescriptorBinaryForm())
}
Prove $r.profile $true
Prove $r.root $true
if($r.file){Prove $r.file $false}
if($r.tree){
 $skip=@((Join-Path $r.root 'node_modules'),(Join-Path $r.root 'dist-electron\runtime'),(Join-Path $r.root 'dist-electron\desktop-app\scripts'))
 $queue=New-Object 'Collections.Generic.Queue[string]';$queue.Enqueue($r.root)
 $count=0
 while($queue.Count){
  $dir=$queue.Dequeue()
  foreach($item in [RuntimeHandles]::Children($dir)){
   if(++$count -gt 24000){throw 'Runtime tree exceeds bounds'}
   if($skip -icontains $item.FullName){continue}
   Prove $item.FullName $item.Directory
   if($item.Directory){$queue.Enqueue($item.FullName)}
  }
 }
}
if($r.hold){
 $held=New-Object 'Collections.Generic.List[Microsoft.Win32.SafeHandles.SafeFileHandle]'
 try{
  foreach($item in $r.held){if($r.publicFiles -or ($r.privateFiles -and ($item.path -eq $r.root -or $item.path.StartsWith($r.root+'\',[StringComparison]::OrdinalIgnoreCase)))){Prove $item.path ([bool]$item.directory)};$held.Add([RuntimeHandles]::Open($item.path,[bool]$item.directory))}
  [Console]::WriteLine('held');[Console]::Out.Flush()
  $null=[Console]::In.ReadLine()
 }finally{foreach($h in $held){$h.Dispose()}}
}else{[Console]::Write('private')}
`;
function executable(){
 if(process.platform!=='win32'||!process.env.SystemRoot||!path.win32.isAbsolute(process.env.SystemRoot))throw Error('Native Windows runtime custody required');
 return path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
}
function environment(){
 const env={...process.env};
 // A PowerShell 7 launcher can export incompatible modules to native Windows
 // PowerShell. Load its own system security module for the SID/DACL checks.
 for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
 env.PSModulePath=path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/Modules');
 return env;
}
function input(root,profile,extra={}){
 if(!path.isAbsolute(root)||!path.isAbsolute(profile)||/[\r\n]/.test(root+profile))throw Error('Canonical Windows runtime paths required');
 const relative=path.relative(profile,root);
 if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('Runtime path escaped original profile');
 for(const file of [root,profile])if(fs.existsSync(file)&&(fs.lstatSync(file).isSymbolicLink()||fs.realpathSync(file).toLowerCase()!==path.resolve(file).toLowerCase()))throw Error('Canonical runtime profile required');
 return {root,profile,...extra};
}
// This process may hold the controller files for the life of the worker.
// Ask PowerShell itself to stay hidden even when Windows Terminal hosts it.
const args=()=>['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden',
  '-EncodedCommand',Buffer.from(proof,'utf16le').toString('base64')];
function verify(root,profile,extra){
 try{if(execFileSync(executable(),args(),{input:JSON.stringify(input(root,profile,extra))+'\n',encoding:'utf8',timeout:20000,maxBuffer:4096,windowsHide:true,env:environment(),stdio:['pipe','pipe','ignore']})!=='private')throw Error();}
 catch{throw Error('Native Windows runtime ACL verification failed');}
}
async function hold(root,profile,onLost){
 const held=[];
 // No rename/delete sharing on the original profile's full ancestor chain.
 for(let current=root;;current=path.dirname(current)){held.push({path:current,directory:true});if(path.dirname(current)===current)break;}
 for(const name of ['runtime-release.json','package.json','dist-electron/desktop-app/electron/main.js'])held.push({path:path.join(root,name),directory:false});
 const child=spawn(executable(),args(),{windowsHide:true,env:environment(),stdio:['pipe','pipe','ignore']});
 child.stdin.on('error',()=>{});
 let closed=false;
 const close=()=>{if(!closed){closed=true;child.stdin.end();child.kill();}};
 child.once('exit',()=>{if(!closed)onLost?.();});
 try{
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{close();reject(Error('Native Windows runtime custody timed out'));},20000);
   let output='';
   child.once('error',()=>{clearTimeout(timer);reject(Error('Native Windows runtime custody unavailable'));});
   child.once('exit',()=>{clearTimeout(timer);reject(Error('Native Windows runtime custody ended'));});
   child.stdout.on('data',chunk=>{output+=chunk.toString();if(output==='held\r\n'||output==='held\n'){clearTimeout(timer);resolve();}else if(output.length>1024){clearTimeout(timer);close();reject(Error('Invalid runtime custody response'));}});
   child.stdin.write(JSON.stringify(input(root,profile,{tree:true,hold:true,held}))+'\n');
  });
  return {assertCurrent(){if(closed||child.exitCode!==null||child.signalCode!==null)throw Error('Native Windows runtime custody changed');process.kill(child.pid,0);},close};
 }catch(error){close();throw error;}
}
async function holdCodeFiles(root,files,profile,privateFiles=false){
 if(process.platform!=='win32'||!path.isAbsolute(root)||!Array.isArray(files)||files.length<1||files.length>(privateFiles?4096:64)||new Set(files.map(file=>file.toLowerCase())).size!==files.length)throw Error('Bounded installed Windows code required');
 const held=[],directories=new Set();
 for(const file of files){
  if(typeof file!=='string'||!path.isAbsolute(file)||/[\r\n]/.test(file)||path.relative(root,file).startsWith('..')||path.isAbsolute(path.relative(root,file)))throw Error('Installed code escaped native root');
  for(let current=path.dirname(file);;current=path.dirname(current)){directories.add(current);if(path.dirname(current)===current)break;}
 }
 for(const directory of directories)held.push({path:directory,directory:true});
 for(const file of files)held.push({path:file,directory:false});
 const child=spawn(executable(),args(),{windowsHide:true,env:environment(),stdio:['pipe','pipe','ignore']});let closing=false,exited;
 const exit=new Promise(resolve=>child.once('close',(code,signal)=>{exited={code,signal};resolve(exited);}));
 const exitCleanup=()=>child.kill();process.once('exit',exitCleanup);
 const closeOwned=async()=>{child.stdin.end('\n');const timer=setTimeout(()=>child.kill(),5000);try{return await exit;}finally{clearTimeout(timer);process.removeListener('exit',exitCleanup);}};
 child.stdin.on('error',()=>{});
 try{
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('Installed Windows code custody timed out')),20000);let output='';
   child.once('error',()=>{clearTimeout(timer);reject(Error('Installed Windows code custody unavailable'));});
   child.once('exit',()=>{clearTimeout(timer);reject(Error('Installed Windows code custody ended'));});
   child.stdout.on('data',chunk=>{output+=chunk.toString();if(output==='held\n'||output==='held\r\n'){clearTimeout(timer);resolve();}else if(output.length>1024){clearTimeout(timer);reject(Error('Invalid native code custody response'));}});
   child.stdin.write(JSON.stringify(input(root,profile,{hold:true,publicFiles:!privateFiles,privateFiles,held}))+'\n');
  });
  return {assertCurrent(){if(closing||exited||child.exitCode!==null||child.signalCode!==null)throw Error('Installed Windows code custody changed');process.kill(child.pid,0);},
   async close(){if(closing){await exit;return;}closing=true;const result=await closeOwned();if(result.code!==0||result.signal)throw Error('Installed Windows code custody closure unconfirmed');}};
 }catch(error){await closeOwned();throw error;}
}
const holdPublicFiles=(root,files)=>holdCodeFiles(root,files,root);
const holdPrivateFiles=(root,files,profile)=>holdCodeFiles(root,files,profile,true);
module.exports={verify,hold,holdPublicFiles,holdPrivateFiles};
