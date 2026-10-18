import fs from 'node:fs';
import path from 'node:path';
import {createHash,createPublicKey} from 'node:crypto';
import {isIP} from 'node:net';
import {spawn,type ChildProcess} from 'node:child_process';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
import {runCustomerWindowsVerification} from './customer-windows-guest-custody';
import {managedWindowsVmInspectionClient} from './customer-windows-managed-vm-broker';

export interface CustomerManagedWindowsHyperVEnrollment {
 kind:'aglit-managed-windows-hyperv-enrollment-v1';hostBinding:string;originalHostDns:string;
 runtimeSid:string;vmId:string;vmName:string;deviceId:string;publicKeyFingerprint:string;registrySha256:string;
 transport?:Readonly<CustomerManagedWindowsGuestTransport>;
}
interface GuestTransportIdentity {
 guestSid:string;guestHardwareId:string;guestNodePath:string;guestNodeSha256:string;devicePublicKey:string;
}
export interface CustomerManagedWindowsSshTransport extends GuestTransportIdentity {
 kind:'existing-pinned-ssh-v1';guestAddress:string;sshUser:string;sshHostKeyAlias:string;
 sshIdentityFile:string;sshIdentitySha256:string;sshKnownHostsFile:string;sshKnownHostsSha256:string;
}
export interface CustomerManagedWindowsDirectTransport extends GuestTransportIdentity {
 kind:'existing-powershell-direct-v1';credentialFile:string;credentialSha256:string;
}
export type CustomerManagedWindowsGuestTransport=CustomerManagedWindowsSshTransport|CustomerManagedWindowsDirectTransport;
export interface CustomerManagedWindowsHyperVState {
 enrollment:Readonly<CustomerManagedWindowsHyperVEnrollment>;
 state:'host-enrolled';power:'running'|'stopped'|'other';
 runtimeReady:false;guestTransportAvailable:boolean;
}
const inspect=String.raw`
$ErrorActionPreference='Stop'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules';$env:PATH='C:\Windows\System32'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$file=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\managed\host-vm-enrollment.json'
$directory=Split-Path -Parent $file;$parent=Split-Path -Parent $directory
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach($path in @($parent,$directory,$file)){
 $st=Get-Item -LiteralPath $path -Force;$acl=Get-Acl -LiteralPath $path
 if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned host enrollment required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($rule.IdentityReference.Value -eq $sid -and ([int]$rule.FileSystemRights -band 0xD0116))){throw 'Protected host enrollment access required'}}
}
$st=Get-Item -LiteralPath $file -Force
if($st.PSIsContainer -or $st.Length -lt 1 -or $st.Length -gt 32768){throw 'Bounded native host enrollment required'}
$record=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
$keys=@($record.PSObject.Properties.Name|Sort-Object)-join ','
if($keys -cne 'deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName' -and $keys -cne 'deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName'){throw 'Closed administrator enrollment required'}
if($record.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $record.runtimeSid -cne $sid -or $record.hostBinding -cne $r.hostBinding){throw 'Original physical host and runtime user required'}
if($record.vmId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $record.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$'){throw 'Exact enrolled Hyper-V VM required'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
$operators=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-578')
$nativeAccess=$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or $principal.IsInRole($operators)
if($nativeAccess){
 $vm=@(Get-VM -Id ([guid]$record.vmId))
 if($vm.Count -ne 1 -or $vm[0].Name -cne $record.vmName){throw 'Original registered Hyper-V VM unavailable'}
 $power=if($vm[0].State -eq 'Running'){'running'}elseif($vm[0].State -in @('Off','Saved')){'stopped'}else{'other'}
}else{
 $brokerRoot='C:\ProgramData\Aglit AI Host Controller\managed\vm-inspection-broker'
 if(!(Test-Path -LiteralPath (Join-Path $brokerRoot 'broker.ps1')) -or !(Test-Path -LiteralPath (Join-Path $brokerRoot 'plan.json'))){[Console]::Write('original-vm-inspection-broker-setup-required');exit}
 $broker=& {__ORIGINAL_VM_INSPECTION_BROKER__}
 $power=$broker.power
}
if($record.transport){
 $t=$record.transport
 $transportKeys=@($t.PSObject.Properties.Name|Sort-Object)-join ','
 if($t.kind -ceq 'existing-pinned-ssh-v1'){
  if($transportKeys -cne 'devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser'){throw 'Closed existing guest transport required'}
  $addresses=if($nativeAccess){@(Get-VMNetworkAdapter -VM $vm[0]|ForEach-Object {$_.IPAddresses})}else{@($broker.guestAddresses)}
  if($addresses -cnotcontains $t.guestAddress){throw 'Pinned guest address is not on the original VM'}
  $files=@(@($t.sshIdentityFile,$t.sshIdentitySha256),@($t.sshKnownHostsFile,$t.sshKnownHostsSha256))
 }elseif($t.kind -ceq 'existing-powershell-direct-v1'){
  if($transportKeys -cne 'credentialFile,credentialSha256,devicePublicKey,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind'){throw 'Closed existing guest transport required'}
  $files=@(,@($t.credentialFile,$t.credentialSha256))
 }else{throw 'Explicit existing guest transport required'}
 foreach($pair in $files){
  $p=[string]$pair[0];$st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p
  if(!$p -or ![IO.Path]::IsPathRooted($p) -or [IO.Path]::GetFullPath($p) -ine $p -or $st.PSIsContainer -or ($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1 -or $st.Length -gt 65536 -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Existing private guest SSH files required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Existing private guest SSH access required'}}
  for($at=Split-Path -Parent $p;$at;$at=Split-Path -Parent $at){$dir=Get-Item -LiteralPath $at -Force;if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical existing guest SSH path required'}}
  if((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pair[1]){throw 'Existing pinned guest SSH bytes changed'}
 }
}
[pscustomobject]@{enrollment=$record;power=$power}|ConvertTo-Json -Compress -Depth 4
`.replace('__ORIGINAL_VM_INSPECTION_BROKER__',()=>managedWindowsVmInspectionClient);
const recordKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName';
const transportKeys='devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser';
export function validateCustomerManagedWindowsTransport(value:unknown,fingerprint:string):Readonly<CustomerManagedWindowsGuestTransport>{
 const t=value as CustomerManagedWindowsGuestTransport;
 const nativePath=(v:unknown):v is string=>typeof v==='string'&&v.length<=4096&&/^[A-Za-z]:\\/.test(v)&&path.win32.normalize(v)===v&&!/[\x00-\x1f\x7f"<>|?*]/.test(v);
 if(!t||typeof t!=='object'||Array.isArray(t)||!nativePath(t.guestNodePath)||path.win32.basename(t.guestNodePath).toLowerCase()!=='node.exe'||
  !/^S-1-5-21-(\d+-){3}\d+$/.test(t.guestSid)||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(t.guestHardwareId)||
  !/^[a-f0-9]{64}$/.test(t.guestNodeSha256)||
  typeof t.devicePublicKey!=='string'||t.devicePublicKey.length>8192)throw new Error('Closed existing guest SSH enrollment required');
 if(t.kind==='existing-pinned-ssh-v1'){
  if(Object.keys(t).sort().join(',')!==transportKeys||isIP(t.guestAddress)!==4||! /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(t.guestAddress)||
   !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t.sshUser)||! /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(t.sshHostKeyAlias)||
   !nativePath(t.sshIdentityFile)||!nativePath(t.sshKnownHostsFile)||![t.sshIdentitySha256,t.sshKnownHostsSha256].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))throw new Error('Closed existing guest SSH enrollment required');
 }else if(t.kind==='existing-powershell-direct-v1'){
  if(Object.keys(t).sort().join(',')!=='credentialFile,credentialSha256,devicePublicKey,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind'||!nativePath(t.credentialFile)||! /^[a-f0-9]{64}$/.test(t.credentialSha256))throw new Error('Closed existing PowerShell Direct enrollment required');
 }else throw new Error('Explicit existing guest transport required');
 const key=createPublicKey(t.devicePublicKey);
 if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<2048||createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex')!==fingerprint)
  throw new Error('Registered original guest public key required');
 return Object.freeze({...t});
}
/** Read-only adoption of an administrator-enrolled original VM. No guest authority is inferred. */
export async function readCustomerManagedWindowsHyperV():Promise<CustomerManagedWindowsHyperVState|null>{
 if(process.platform!=='win32'||!isCustomerHostRuntime())throw new Error('Installed Windows host controller required');
 const programData=process.env.ProgramData;
 if(!programData||!path.win32.isAbsolute(programData)||/[\r\n]/.test(programData))throw new Error('Native ProgramData required');
 const file=path.win32.join(programData,'Aglit AI Host Controller','managed','host-vm-enrollment.json');
 try{await fs.promises.lstat(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('Existing managed host enrollment unavailable');}
 const facts=await readCustomerWindowsNativeFacts();
 const raw=await runCustomerWindowsVerification(inspect,{hostBinding:facts.hostBinding});
 if(raw==='original-vm-inspection-broker-setup-required')throw new Error('Administrator setup of the original VM inspection broker is required; host enrollment grants no Hyper-V permissions');
 if(raw==='existing-hyperv-permission-required')throw new Error('Existing Hyper-V operator or elevated administrator access required; host enrollment grants no VM permissions');
 const value=JSON.parse(raw) as {enrollment:CustomerManagedWindowsHyperVEnrollment;power:CustomerManagedWindowsHyperVState['power']};
 const v=value?.enrollment;
 const keys=v&&Object.keys(v).sort().join(',');
 if(!value||Object.keys(value).sort().join(',')!=='enrollment,power'||!v||(keys!==recordKeys&&keys!=='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName')||v.kind!=='aglit-managed-windows-hyperv-enrollment-v1'||v.runtimeSid!==facts.sid||v.hostBinding!==facts.hostBinding||!/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding)||!/^S-1-5-21-(\d+-){3}\d+$/.test(v.runtimeSid)||!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(v.vmName)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.vmId)||!/^[a-f0-9]{16}$/.test(v.deviceId)||!/^([a-z0-9-]+)\.tail[a-z0-9]+\.ts\.net$/.test(v.originalHostDns)||![v.publicKeyFingerprint,v.registrySha256].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))||!['running','stopped','other'].includes(value.power))throw new Error('Closed original managed host enrollment required');
 const transport=v.transport===undefined?undefined:validateCustomerManagedWindowsTransport(v.transport,v.publicKeyFingerprint);
 return{enrollment:Object.freeze({...v,...(transport?{transport}:{})}),state:'host-enrolled',power:value.power,runtimeReady:false,guestTransportAvailable:!!transport};
}

const ownedViewers=new Set<{child:ChildProcess;pid:number;executable:string;sid:string;creationTicks?:string;closed:boolean}>();
const viewerIdentity=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$p=[Diagnostics.Process]::GetProcessById([int]$r.pid)
$null=$p.Handle
$c=Get-CimInstance Win32_Process -Filter ("ProcessId="+[int]$r.pid)
$o=Invoke-CimMethod -InputObject $c -MethodName GetOwnerSid
if($p.HasExited -or !$c -or $o.ReturnValue -ne 0 -or $o.Sid -cne $r.sid -or $p.MainModule.FileName -ine $r.executable -or $c.ParentProcessId -ne $r.parentPid){throw 'Original owned viewer required'}
$ticks=$p.StartTime.ToUniversalTime().Ticks.ToString()
if($r.creationTicks -and $ticks -cne $r.creationTicks){throw 'Original viewer creation required'}
if($r.close){if($p.HasExited -or !$p.CloseMainWindow() -or !$p.WaitForExit(10000)){throw 'Owned viewer remains busy'};[Console]::Write('closed')}
else{[Console]::Write($ticks)}
`;
/** Closes only native viewers spawned by this controller, retaining the original
 * VM and all unrelated existing viewers. No force termination or VM operation. */
export async function detachCustomerManagedWindowsHyperVViewers():Promise<void>{
 for(const owned of ownedViewers){
  if(owned.closed){ownedViewers.delete(owned);continue;}
  if(!owned.creationTicks)throw new Error('Original owned viewer custody unavailable');
  const result=await runCustomerWindowsVerification(viewerIdentity,{pid:owned.pid,executable:owned.executable,
   sid:owned.sid,creationTicks:owned.creationTicks,parentPid:process.pid,close:true});
  if(result!=='closed')throw new Error('Owned managed viewer remains busy');
  // Native CloseMainWindow + WaitForExit proves the original process settled;
  // retain no PID-only claim as update authority.
  ownedViewers.delete(owned);
 }
}

/** Opens only the enrolled native VM viewer. Closing the controller never stops this VM. */
export async function openCustomerManagedWindowsHyperV(assertConsent:(state:CustomerManagedWindowsHyperVState)=>Promise<void>):Promise<void>{
 const before=await readCustomerManagedWindowsHyperV();if(!before)throw new Error('Administrator enrollment required');
 // Read-only broker inspection conveys no native console permission.
 const viewerAccess=await runCustomerWindowsVerification("$i=[Security.Principal.WindowsIdentity]::GetCurrent();$p=[Security.Principal.WindowsPrincipal]::new($i);if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)-or $p.IsInRole([Security.Principal.SecurityIdentifier]::new('S-1-5-32-578'))){[Console]::Write('native-viewer-permitted')}",{});
 if(viewerAccess!=='native-viewer-permitted')throw new Error('Existing native Hyper-V console permission required; read-only inspection does not grant console access');
 await assertConsent(before);
 const current=await readCustomerManagedWindowsHyperV();
 if(!current||JSON.stringify(current.enrollment)!==JSON.stringify(before.enrollment))throw new Error('Original managed host enrollment changed');
 if(current.power!=='running')throw new Error('Original managed VM must already be running; automatic start is not authorized by adoption');
 const root=process.env.SystemRoot;
 if(!root||!path.win32.isAbsolute(root))throw new Error('Native Windows viewer required');
 const executable=path.win32.join(root,'System32','vmconnect.exe');
 const st=await fs.promises.lstat(executable);
 if(!st.isFile()||st.isSymbolicLink()||(await fs.promises.realpath(executable)).toLowerCase()!==executable.toLowerCase())throw new Error('Native Hyper-V viewer required');
 const env:NodeJS.ProcessEnv={SystemRoot:root,PATH:path.win32.join(root,'System32')};
 for(const name of ['WINDIR','USERPROFILE','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 await new Promise<void>((resolve,reject)=>{
  const viewer=spawn(executable,['localhost',current.enrollment.vmName],{env,windowsHide:false,detached:true,stdio:'ignore'});
  viewer.once('error',()=>reject(new Error('Original managed VM viewer unavailable')));
  viewer.once('spawn',()=>{
   if(!viewer.pid){reject(new Error('Original managed VM viewer unavailable'));return;}
   const owned={child:viewer,pid:viewer.pid,executable,sid:current.enrollment.runtimeSid,creationTicks:undefined as string|undefined,closed:false};
   ownedViewers.add(owned);viewer.once('close',()=>{owned.closed=true;ownedViewers.delete(owned);});
   void runCustomerWindowsVerification(viewerIdentity,{pid:owned.pid,executable,sid:owned.sid,parentPid:process.pid,close:false})
    .then(ticks=>{if(!/^\d{15,20}$/.test(ticks))throw new Error('Original viewer creation unavailable');owned.creationTicks=ticks;viewer.unref();resolve();})
    .catch(()=>{if(owned.closed){resolve();return;}reject(new Error('Original owned viewer custody unavailable'));});
  });
 });
}
