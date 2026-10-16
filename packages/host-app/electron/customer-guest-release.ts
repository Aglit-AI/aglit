import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {app} from 'electron';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {verifyCustomerGuestRelease,type CustomerGuestReleasePayload} from '../../host-setup-shared/src/contracts/customer-guest-release-contract';

const canonical=(file:string)=>process.platform==='win32'?fs.realpathSync(file).toLowerCase()===file.toLowerCase():fs.realpathSync(file)===file;
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function assertPrivate(file:string,before:fs.Stats,privateProfile:string):void {
  const parent=fs.lstatSync(privateProfile);
  if(!parent.isDirectory()||parent.isSymbolicLink()||!canonical(privateProfile)||path.dirname(file)!==privateProfile)throw Error('Native guest release selection required');
  if(process.platform==='darwin'){
   if(parent.uid!==process.getuid?.()||before.uid!==process.getuid?.()||(parent.mode&0o077)||(before.mode&0o077))throw Error('Private OS-owned guest release selection required');
  }else if(process.platform==='win32'){
   const systemRoot=process.env.SystemRoot;if(!systemRoot||!/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))throw Error('Native Windows system required');
   const source=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;foreach($p in @($r.profile,$r.file)){$item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid -or !$acl.AreAccessRulesProtected){throw 'Private release input required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private release input required'}}};[Console]::Write('private')`;
   try{if(execFileSync(path.win32.join(systemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],{input:JSON.stringify({profile:privateProfile,file}),encoding:'utf8',stdio:['pipe','pipe','ignore'],windowsHide:true,timeout:10000,maxBuffer:1024})!=='private')throw Error();}catch{throw Error('Private native Windows release input required');}
  }else throw Error('Supported native host required');
}
function read(file:string,maximum:number,privateProfile?:string):Buffer {
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||!canonical(file))throw Error('Canonical guest release input required');
 if(privateProfile)assertPrivate(file,before,privateProfile);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes:Buffer|undefined;
 try{if(stamp(fs.fstatSync(fd))!==stamp(before))throw Error();bytes=fs.readFileSync(fd);if(stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error();return bytes;}
 catch{bytes?.fill(0);throw Error('Guest release input changed');}finally{fs.closeSync(fd);}
}
/** Fixed native profile only. The signed host pins trust, never a guest source/version. */
export function selectedCustomerGuestRelease(platform:'darwin'|'win32'):Readonly<{release:CustomerGuestReleasePayload;stagedArchive:string}>|null {
 if(!isCustomerHostRuntime()||!app.isReady())throw Error('Installed native host required');
 const profile=app.getPath('userData'),selection=path.join(profile,'customer-guest-release-'+platform+'.json');
 try{fs.lstatSync(selection);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
 const trust=read(path.join(process.resourcesPath,'customer-guest-release-trust.json'),4096),envelope=read(selection,4*1024*1024,profile);
 try{return Object.freeze({release:verifyCustomerGuestRelease(JSON.parse(envelope.toString('utf8')),JSON.parse(trust.toString('utf8')),platform),stagedArchive:path.join(profile,'customer-guest-release-'+platform+'.zip')});}
 finally{trust.fill(0);envelope.fill(0);}
}
/** Copy only the selected, signed archive's private staging slot. No tokens or renderer paths. */
export function openSelectedCustomerGuestArchive(file:string,maximum:number):Readonly<{fd:number;assertCurrent():void;close():void}> {
 const profile=app.getPath('userData');
 if(!['customer-guest-release-darwin.zip','customer-guest-release-win32.zip'].includes(path.basename(file))||path.dirname(file)!==profile)throw Error('Fixed native guest archive slot required');
 // Native custody proves privacy before opening a stable descriptor. Large
 // archives stream from this descriptor; only metadata lives in memory.
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||!canonical(file))throw Error('Private staged guest archive required');
 assertPrivate(file,before,profile);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 const assertCurrent=()=>{if(stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Staged guest archive changed');};
 try{assertCurrent();return Object.freeze({fd,assertCurrent,close:()=>fs.closeSync(fd)});}catch(error){fs.closeSync(fd);throw error;}
}
