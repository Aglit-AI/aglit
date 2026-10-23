import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readCustomerWindowsGuestLocalOwner } from '../user/customer-windows-guest-local-owner';
import { createCustomerWindowsNativeVerifier } from '../user/customer-windows-owner-verifier';

// POSIX mode bits do not protect Windows files. Preserve the original guest's
// narrow ACL and make it explicit before publishing a replacement credential.
const verifier = createCustomerWindowsNativeVerifier(String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
while($null -ne ($line=[Console]::In.ReadLine())){
 try{
  $r=$line|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile';$ipc=Join-Path $profile 'ipc'
  if($line.Length -gt 16384 -or (@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'directory,file,sid' -or $r.directory -isnot [bool] -or $r.sid -cne $sid){throw 'Original SDK writer required'}
  if($r.directory){if($r.file -ine $ipc){throw 'Fixed SDK directory required'}}elseif([IO.Path]::GetDirectoryName($r.file) -ine $ipc -or [IO.Path]::GetFileName($r.file) -cnotmatch '^sdk-(ipc|token)\.json(\.[a-f0-9-]{36}\.tmp)?$'){throw 'Fixed SDK credential required'}
  foreach($p in @($profile,$ipc,$r.file)|Select-Object -Unique){
   $item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
   if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private SDK path required'}
   if($p -ieq $profile -and !$acl.AreAccessRulesProtected){throw 'Protected native profile required'}
   foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private SDK access required'}}
  }
  $item=Get-Item -LiteralPath $r.file -Force;if($item.PSIsContainer -ne $r.directory){throw 'Original SDK path type required'}
  $acl=Get-Acl -LiteralPath $r.file
  if(!$acl.AreAccessRulesProtected){$acl.SetAccessRuleProtection($true,$true);Set-Acl -LiteralPath $r.file -AclObject $acl}
  if(!(Get-Acl -LiteralPath $r.file).AreAccessRulesProtected){throw 'Protected SDK publication required'}
  [Console]::Out.WriteLine('{"protected":true}')
 }catch{[Console]::Out.WriteLine('{"error":"private_sdk_path"}')}
 [Console]::Out.Flush()
}
`);

export function writeLocalSdkJson(file: string, value: unknown, beforeRename?: () => void): void {
  const directory = path.dirname(file);
  const owner = readCustomerWindowsGuestLocalOwner(path.dirname(directory));
  const protect = (target: string, isDirectory: boolean) => {
    if (!owner) return;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || (isDirectory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
        fs.realpathSync(target).toLowerCase() !== target.toLowerCase()) throw new Error('Canonical private SDK path required');
    const result = verifier.read(JSON.stringify({ file: target, directory: isDirectory, sid: owner.guestSid })) as { protected?: boolean };
    if (result?.protected !== true) throw new Error('Private Windows SDK publication unavailable');
    const current = fs.lstatSync(target);
    if (current.ino !== stat.ino || current.dev !== stat.dev) throw new Error('Private SDK path changed');
  };
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  protect(directory, true);
  if (fs.existsSync(file)) protect(file, false);
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    protect(temporary, false);
    beforeRename?.();
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
