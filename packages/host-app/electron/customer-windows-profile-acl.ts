import path from 'node:path';
import {app} from 'electron';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {customerWindowsPowerShellEnvironment} from './customer-windows-native';
import {isAdmittedDesktopWindowsVm,type AdmittedDesktopWindowsVm} from '../../desktop-app/electron/desktop-windows-vm-runtime';

declare const __AGLIT_WINDOWS_PROFILE_ACL_NATIVE__:Readonly<{path:string;bytes:number;sha256:string}>|undefined;
let nativeBinding:Readonly<{verifyPrivateDirectory:(directory:string)=>boolean}>|undefined;
/** Admit immutable implementation bytes once; directory authority is NEVER cached. */
export function prepareWindowsProfileAclBinding(resources:string,desktop?:AdmittedDesktopWindowsVm):void {
  const pin=typeof __AGLIT_WINDOWS_PROFILE_ACL_NATIVE__==='undefined'?undefined:__AGLIT_WINDOWS_PROFILE_ACL_NATIVE__;
  if(desktop&&!isAdmittedDesktopWindowsVm(desktop))throw Error('Admitted Desktop VM package required');
  if(!pin&&!desktop){
    if(process.platform==='win32'&&app?.isPackaged)throw Error('Packaged native profile verifier required');
    return;
  }
  if(nativeBinding)return;
  const expected=pin;
  if(process.platform!=='win32'||process.arch!=='x64'||path.resolve(resources)!==path.resolve(process.resourcesPath)||!desktop&&(!expected||expected.path!=='windows-profile-acl.node'||!Number.isSafeInteger(expected.bytes)||expected.bytes<1||expected.bytes>4194304||! /^[a-f0-9]{64}$/.test(expected.sha256)))throw Error('Original native profile verifier required');
  const file=path.join(resources,'windows-profile-acl.node'),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>4194304||!desktop&&stat.size!==expected?.bytes||fs.realpathSync(file).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('Canonical native profile verifier required');
  const bytes=fs.readFileSync(file);
  if(desktop)desktop.assertFile('windows-profile-acl.node',bytes);
  else if(!expected||bytes.length!==expected.bytes||createHash('sha256').update(bytes).digest('hex')!==expected.sha256)
    throw Error('Source-bound native profile verifier required');
  const loaded=require(file) as {verifyPrivateDirectory?:(directory:string)=>boolean};
  if(!loaded||Object.keys(loaded).join(',')!=='verifyPrivateDirectory'||typeof loaded.verifyPrivateDirectory!=='function')throw Error('Closed native profile verifier required');
  nativeBinding=Object.freeze({verifyPrivateDirectory:loaded.verifyPrivateDirectory});
}

export function windowsProfileAcl(profile: string, created: boolean): boolean {
  try {
    if(!created&&nativeBinding)return nativeBinding.verifyPrivateDirectory(profile)===true;
    if(!created&&typeof __AGLIT_WINDOWS_PROFILE_ACL_NATIVE__!=='undefined')return false;
    if(!created&&process.platform==='win32'&&app?.isPackaged)return false;
    if (!process.env.SystemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot)) throw Error('Native SystemRoot unavailable');
    const script = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$item=Get-Item -LiteralPath $r.path -Force
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private profile required' }
if ($r.created) {
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
 foreach ($account in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
 }
 Set-Acl -LiteralPath $r.path -AclObject $acl
}
$acl=Get-Acl -LiteralPath $r.path
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected) { throw 'Profile owner changed' }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
 if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')) { throw 'Profile must be private' }
}
[Console]::Write('private')
`;
    return execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script], { encoding:'utf8',input:JSON.stringify({path:profile,created}),timeout:10000,maxBuffer:1024,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore'] }).trim() === 'private';
  } catch(error) {
    if(process.env.NODE_ENV==='development'){
      const failure=error as NodeJS.ErrnoException & {status?:number};
      console.warn(JSON.stringify({kind:'aglit-development-profile-acl-failure-v1',resource:path.win32.basename(profile),
        nativeCode:['ENOENT','ETIMEDOUT','EACCES','EPERM','ENOBUFS'].includes(failure.code??'')?failure.code:null,
        status:Number.isInteger(failure.status)?failure.status:null,nativeEnvironment:failure.message==='Native SystemRoot unavailable'}));
    }
    return false;
  }
}

