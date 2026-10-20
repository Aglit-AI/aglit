import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {customerWindowsPowerShell} from './customer-windows-native';
import {isPrivateCustomerProfile,prepareWindowsCustomerHostProfile} from './customer-host-package';

/** Fixed small native collector; joins its own child, never the app/VM/provider. */
export function releaseNative(source:string,data:object,timeout=15000,maximum=2*1024**2):Promise<string> {
 return new Promise((resolve,reject)=>{
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const chunks:Buffer[]=[];let size=0,failed=false,closed=false;
  const stop=()=>{failed=true;if(!closed)child.kill();};
  const timer=setTimeout(stop,timeout),join=setTimeout(()=>{if(!closed){stop();reject(Error('Release native collector closure unconfirmed'));}},timeout+5000);
  child.stdout.on('data',(b:Buffer)=>{size+=b.length;if(size>maximum)stop();else chunks.push(b);});child.stderr.on('data',()=>{failed=true;});
  child.once('error',()=>{failed=true;});child.stdin.on('error',()=>{failed=true;});
  child.once('close',code=>{closed=true;clearTimeout(timer);clearTimeout(join);if(code!==0||failed)reject(Error('Native release verification unavailable'));else resolve(Buffer.concat(chunks).toString('utf8'));});
  child.stdin.end(JSON.stringify(data));
 });
}
export const releaseHeldParentsPrelude=String.raw`
Add-Type -TypeDefinition @'
using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Text;using Microsoft.Win32.SafeHandles;
public static class AglitReleaseParents {
 static readonly List<SafeFileHandle> held=new List<SafeFileHandle>();
 [StructLayout(LayoutKind.Sequential)]struct Info{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder b,uint length,uint flags);
 public static void Hold(string p){var h=CreateFile(p,0x20080,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);Info i=default(Info);var b=new StringBuilder(4096);uint n=0;if(h.IsInvalid||!GetFileInformationByHandle(h,out i)||(i.Attributes&0x410)!=0x10||(n=GetFinalPathNameByHandle(h,b,4096,0))==0||n>=4096||!String.Equals(b.ToString(),"\\\\?\\"+p,StringComparison.OrdinalIgnoreCase)){h.Dispose();throw new InvalidOperationException("Canonical held release parent required");}held.Add(h);}
}
'@
`;
const privatePrelude=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
$directory=Join-Path $root 'public-release-check-v1'
function Private($p){$i=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or !$a.AreAccessRulesProtected){throw 'Private release custody required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow'-or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private release custody required'}}}
Private $root;Private $directory
if($r.leaf -cnotmatch '^(owner-[1-9][0-9]{0,9}|intent-[a-f0-9]{64}|result-[a-f0-9]{64}|artifact-[a-f0-9]{64}|observed-[a-f0-9]{64}-[a-f0-9-]{36})\.(json|zip)$'){throw 'Fixed release record required'}
$file=Join-Path $directory $r.leaf
`+releaseHeldParentsPrelude+String.raw`
$parent=$directory;while($parent){[AglitReleaseParents]::Hold($parent);$next=[IO.Path]::GetDirectoryName($parent);if($next -eq $parent){break};$parent=$next}
Private $root;Private $directory
`;
export const releasePrivateWrite=privatePrelude+String.raw`
$acl=New-Object Security.AccessControl.FileSecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
$bytes=[Convert]::FromBase64String($r.bytes)
if($bytes.Length -lt 1-or $bytes.Length -gt 1MB){throw 'Bounded release record required'}
$stream=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
Private $root;Private $directory;Private $file
[Console]::Write('written')
`;
export const releasePrivateRead=privatePrelude+String.raw`
Private $file
$stream=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{if($stream.Length -lt 1-or $stream.Length -gt 1MB){throw 'Bounded release record required'};$reader=[IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true));$text=$reader.ReadToEnd();Private $root;Private $directory;Private $file;[Console]::Write($text)}finally{$stream.Dispose()}
`;
export async function releaseStore(profile:string) {
 if(process.platform!=='win32'||!isPrivateCustomerProfile(profile))throw Error('Original native release profile required');
 const directory=path.join(profile,'public-release-check-v1');
 // Reuse the existing native SECURITY_ATTRIBUTES directory-at-birth helper.
 // It accepts only canonical Aglit Customer Host; create the child with the
 // exact inherited protected owner DACL before any record is written.
 prepareWindowsCustomerHostProfile(profile);
 if(!fs.existsSync(directory)) {
  await releaseNative(String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host';if($r.profile -ine $root){throw 'Native profile required'};$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a=New-Object Security.AccessControl.DirectorySecurity;$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};[void]([IO.DirectoryInfo]::new((Join-Path $root 'public-release-check-v1')).Create($a))`,{profile});
 }
 if(!isPrivateCustomerProfile(directory))throw Error('Private release directory required');
 return {
  directory,
  async read(leaf:string){const file=path.join(directory,leaf),s=fs.lstatSync(file),stamp=(v:fs.Stats)=>[v.dev,v.ino,v.size,v.mtimeMs,v.ctimeMs].join(':');if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>1024**2||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Original private release record required');const raw=await releaseNative(releasePrivateRead,{leaf});if(stamp(fs.lstatSync(file))!==stamp(s))throw Error('Release record changed');return JSON.parse(raw);},
  async write(leaf:string,value:unknown){if(await releaseNative(releasePrivateWrite,{leaf,bytes:Buffer.from(JSON.stringify(value)).toString('base64')})!=='written')throw Error('Native release record unavailable');},
 };
}
export const releaseProcessSource=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($r.pid -isnot [int]-and $r.pid -isnot [long]){throw 'Native occurrence required'}
$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid)
if(!$p){[Console]::Write('null');exit}
$o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
if($o.ReturnValue -ne 0-or $o.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value-or !$p.ExecutablePath){throw 'Original native process required'}
$i=Get-Item -LiteralPath $p.ExecutablePath -Force
if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical installed process required'}
$sha=[Security.Cryptography.SHA256]::Create();try{$birth=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($p.CreationDate.ToUniversalTime().ToString('o'))))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
@{pid=[int]$p.ProcessId;birthDigest=$birth;executableSha256=if($r.hash){(Get-FileHash -LiteralPath $p.ExecutablePath -Algorithm SHA256).Hash.ToLowerInvariant()}else{$null};executable=$p.ExecutablePath}|ConvertTo-Json -Compress
`;
export async function releaseProcess(pid:number,hash=true){return JSON.parse(await releaseNative(releaseProcessSource,{pid,hash})) as null|{pid:number;birthDigest:string;executableSha256:string;executable:string};}
export const releaseHash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
