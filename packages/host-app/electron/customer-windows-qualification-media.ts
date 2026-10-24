import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {CustomerHostInstallationMediaAdapter} from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import {parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment} from '../../host-setup-shared/src/contracts/customer-managed-windows-factory';
import type {CustomerDownloadQualification} from './customer-download-observer';
import {CUSTOMER_WINDOWS_ISO_SHA256} from './customer-windows-acquisition';
import {runCustomerWindowsVerification} from './customer-windows-guest-custody';

const {readMaintenance}=require('../../host-setup-shared/src/native/customer-download-maintenance.cjs');
const nativeSource=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.sid -or [IO.Path]::GetFullPath($r.path) -ine $r.path){throw 'Original native installation media required'}
$p=$r.path
while($p){$item=Get-Item -LiteralPath $p -Force;if(($item.Attributes -band 0x00441400) -ne 0){throw 'Local non-provider media required'};$next=[IO.Path]::GetDirectoryName($p);if($next -eq $p){break};$p=$next}
$acl=Get-Acl -LiteralPath $r.path
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cnotin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Original media owner required'}
foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -eq 'Allow' -and ($ace.FileSystemRights -band [Security.AccessControl.FileSystemRights]'Write,Delete,ChangePermissions,TakeOwnership') -and $ace.IdentityReference.Value -cnotin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Protected media bytes required'}}
[Console]::Write('bound')
`;

/** A root-sealed read-only vendor source, never an employee/device access grant.
 * Ordinary setup retains its native picker and Windows license confirmation.
 * Qualification consumes the same create/bootstrap implementation with this
 * independently admitted source; it cannot choose a private guest artifact. */
export function createCustomerWindowsQualificationMedia(
 qualification:()=>Promise<CustomerDownloadQualification|null>,
):CustomerHostInstallationMediaAdapter&{licenseConfirmed():Promise<boolean>} {
 const admitted=async()=>{
  const capability=await qualification();if(!capability)return null;
  await capability.assert();
  const {receipt}=readMaintenance();
  if(process.platform!=='win32'||receipt.platform!=='win'||receipt.phase!=='active'||receipt.scopeId!==capability.scopeId)throw Error('Original native Windows qualification required');
  const media=receipt.windowsInstallationMedia;
  if(!media||media.sha256!==CUSTOMER_WINDOWS_ISO_SHA256||media.bytes!==9047330816||!path.win32.isAbsolute(media.path)||path.win32.normalize(media.path)!==media.path)throw Error('Prepare the verified official Windows image for this qualification');
  if(media.licenseAcknowledgment)parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment(media.licenseAcknowledgment,{operationId:capability.scopeId,image:media});
  return{capability,receipt,media};
 };
 return{
  async licenseConfirmed(){const value=await admitted();return !!value?.media.licenseAcknowledgment;},
  async selectInstallationMedia(signal){
   const value=await admitted();if(!value)return null;
   const {capability,receipt,media}=value;signal.throwIfAborted();
   if(await runCustomerWindowsVerification(nativeSource,{path:media.path,sid:receipt.owner.sid})!=='bound')throw Error('Original native Windows media unavailable');
   await capability.assert();signal.throwIfAborted();
   const fd=await fs.promises.open(media.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
   try{
    const before=await fd.stat(),named=await fs.promises.lstat(media.path);
    if(!before.isFile()||before.nlink!==1||before.size!==media.bytes||stamp(before)!==stamp(named)||named.isSymbolicLink()||(await fs.promises.realpath(media.path)).toLowerCase()!==media.path.toLowerCase())throw Error('Canonical official Windows media required');
    const digest=createHash('sha256');for await(const chunk of fd.createReadStream({autoClose:false,signal}))digest.update(chunk);
    if(digest.digest('hex')!==media.sha256||stamp(before)!==stamp(await fd.stat())||stamp(before)!==stamp(await fs.promises.lstat(media.path)))throw Error('Official Windows media changed');
    await capability.assert();signal.throwIfAborted();
    return Object.freeze({platform:'windows' as const,path:media.path,sha256:media.sha256,bytes:media.bytes});
   }finally{await fd.close();}
  },
 };
}
