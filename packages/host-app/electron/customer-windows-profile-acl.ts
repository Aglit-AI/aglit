import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {customerWindowsPowerShellEnvironment} from './customer-windows-native';

export function windowsProfileAcl(profile: string, created: boolean): boolean {
  try {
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

