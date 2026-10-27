import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {app} from 'electron';
import type { CustomerCodexCommand } from './customer-codex-login';
import { customerWindowsCodexPackage } from './customer-windows-codex-package';
import { customerWindowsPowerShell } from './customer-windows-native';
import { ensureCustomerWindowsPrivateDirectory } from './customer-windows-guest-custody';
import {openCustomerWindowsCodexResource} from './customer-windows-codex-resource';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';

/** Acquire the same reviewed official app as guest bootstrap, then use its CLI,
 * never the GUI executable or a command discovered through PATH. */
export async function resolveCustomerWindowsCodexLoginCommand(root: string, assertOwner: () => Promise<unknown>,
  signal: AbortSignal): Promise<CustomerCodexCommand> {
  await assertOwner(); signal.throwIfAborted();
  if (process.platform !== 'win32' || !path.win32.isAbsolute(root) ||
      (await fs.promises.realpath(root)).toLowerCase() !== root.toLowerCase()) throw Error('Original Windows Host profile required');
  const directory=path.win32.join(root,'codex-dependency-'+randomUUID());
  await ensureCustomerWindowsPrivateDirectory(directory,true);
  const cancellation=new AbortController(),abort=()=>cancellation.abort();
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
  let checking=false;
  const timer=setInterval(()=>{if(checking)return;checking=true;void assertOwner().catch(abort).finally(()=>{checking=false;});},1000);
  const program=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$parent=$r.directory
$item=Get-Item -LiteralPath $parent -Force;$acl=Get-Acl -LiteralPath $parent
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private dependency staging required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private dependency staging required'}}
`+customerWindowsCodexPackage+String.raw`
$cli=Join-Path $vendorPackage.InstallLocation 'app\resources\codex.exe'
$item=Get-Item -LiteralPath $cli -Force
if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 512MB){throw 'Official package CLI required'}
[Console]::Write($cli)
`;
  try{
    if(app.isPackaged){
      const packaged=await openCustomerWindowsCodexResource(signal);
      try{
        await packaged.assertCurrent();signal.throwIfAborted();
        await fs.promises.copyFile(packaged.path,path.win32.join(directory,'native-baseline-'+customerWindowsCodexRelease.sha256+'.zip'),fs.constants.COPYFILE_EXCL);
        await packaged.assertCurrent();signal.throwIfAborted();
      }finally{await packaged.close();}
    }
    const command=await new Promise<string>((resolve,reject)=>{
      const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',program],
        {windowsHide:true,stdio:['pipe','pipe','pipe'],signal:cancellation.signal});
      let output='',failed=false;
      child.stdout.on('data',value=>{output+=value.toString();if(output.length>4096){failed=true;child.kill();}});
      child.stderr.resume();child.once('error',()=>{failed=true;});
      child.once('close',code=>code===0&&!failed&&!cancellation.signal.aborted?resolve(output.trim()):reject(Error('Official Codex dependency unavailable or cancelled')));
      child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({directory}));
    });
    await assertOwner();signal.throwIfAborted();
    if(!path.win32.isAbsolute(command)||path.win32.basename(command)!=='codex.exe'||
       (await fs.promises.realpath(command)).toLowerCase()!==command.toLowerCase())throw Error('Official package CLI required');
    return {command,args:[]};
  }finally{clearInterval(timer);signal.removeEventListener('abort',abort);await fs.promises.rm(directory,{recursive:true,force:true});}
}
