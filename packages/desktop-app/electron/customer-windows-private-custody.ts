import {windowsProfileAcl} from './customer-windows-profile-acl';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../../host-app/electron/customer-windows-native';

const privateDirectoryScript = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$item=Get-Item -LiteralPath $r.path -Force
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private directory required' }
if ($r.created) {
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
 foreach ($account in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
 }
 Set-Acl -LiteralPath $r.path -AclObject $acl
}
$acl=Get-Acl -LiteralPath $r.path
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or !$acl.AreAccessRulesProtected) { throw 'Private directory owner changed' }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
 if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')) { throw 'Private directory access changed' }
}
[Console]::Write('private')
`;
export async function runCustomerWindowsVerification(script: string, input?: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(customerWindowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { windowsHide: true, env: customerWindowsPowerShellEnvironment(), stdio: ['pipe','pipe','pipe'] });
    let output = ''; let bytes = 0; let failed = false;
    const timeout = setTimeout(() => { failed = true; child.kill(); }, 10000);
    child.stdout.on('data', value => { bytes += value.length; if (bytes > 4096) { failed = true; child.kill(); } else output += value.toString(); });
    // Never expose native subprocess diagnostics (paths/account names may be present).
    child.stderr.resume();
    child.once('error', () => { clearTimeout(timeout); reject(new Error('Native Windows verification unavailable')); });
    child.once('close', code => { clearTimeout(timeout); code === 0 && !failed ? resolve(output.trim()) : reject(new Error('Native Windows verification failed')); });
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? '' : JSON.stringify(input));
  });
}

const directoryInitializations=new Map<string,Promise<void>>();
export async function ensureCustomerWindowsPrivateDirectory(directory: string, requireNew = false): Promise<void> {
  const key=directory.toLowerCase(),pending=directoryInitializations.get(key);
  if(pending){
    if(requireNew)throw new Error('New private Windows directory required');
    await pending;
    // Coordination grants no authority: every waiter rechecks the actual path
    // and DACL after the creating caller has finished its private initialization.
    const st=await fs.promises.lstat(directory);
    if(!st.isDirectory()||st.isSymbolicLink()||(await fs.promises.realpath(directory)).toLowerCase()!==key)
      throw new Error('Canonical private Windows directory required');
    if(!windowsProfileAcl(directory,false))throw new Error('Private custody directory required');
    return;
  }
  const initialization=initializeCustomerWindowsPrivateDirectory(directory,requireNew);
  directoryInitializations.set(key,initialization);
  try{await initialization;}finally{if(directoryInitializations.get(key)===initialization)directoryInitializations.delete(key);}
}
async function initializeCustomerWindowsPrivateDirectory(directory: string, requireNew: boolean): Promise<void> {
    let created = false;
    try { await fs.promises.mkdir(directory); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if(requireNew&&!created)throw new Error('New private Windows directory required');
    const st = await fs.promises.lstat(directory);
    if (!st.isDirectory() || st.isSymbolicLink() || (await fs.promises.realpath(directory)).toLowerCase() !== directory.toLowerCase())
      throw new Error('Canonical private Windows directory required');
    if(!created){if(!windowsProfileAcl(directory,false))throw new Error('Private custody directory required');}
    else if (await runCustomerWindowsVerification(privateDirectoryScript, { path: directory, created }) !== 'private') throw new Error('Private custody directory required');
}
