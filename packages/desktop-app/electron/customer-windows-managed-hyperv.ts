import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
import {runCustomerWindowsVerification} from './customer-windows-guest-custody';

export interface CustomerManagedWindowsHyperVEnrollment {
 kind:'aglit-managed-windows-hyperv-enrollment-v1';hostBinding:string;originalHostDns:string;
 runtimeSid:string;vmId:string;vmName:string;deviceId:string;publicKeyFingerprint:string;registrySha256:string;
}
export interface CustomerManagedWindowsHyperVState {
 enrollment:Readonly<CustomerManagedWindowsHyperVEnrollment>;
 state:'host-enrolled';power:'running'|'stopped'|'other';
 runtimeReady:false;guestTransportAvailable:false;
}
const inspect=String.raw`
$ErrorActionPreference='Stop'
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
if($st.PSIsContainer -or $st.Length -lt 1 -or $st.Length -gt 4096){throw 'Bounded native host enrollment required'}
$record=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
if((@($record.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName' -or $record.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $record.runtimeSid -cne $sid -or $record.hostBinding -cne $r.hostBinding){throw 'Original physical host and runtime user required'}
if($record.vmId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $record.vmName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$'){throw 'Exact enrolled Hyper-V VM required'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
$operators=New-Object Security.Principal.SecurityIdentifier('S-1-5-32-578')
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and !$principal.IsInRole($operators)){[Console]::Write('existing-hyperv-permission-required');exit}
$vm=@(Get-VM -Id ([guid]$record.vmId))
if($vm.Count -ne 1 -or $vm[0].Name -cne $record.vmName){throw 'Original registered Hyper-V VM unavailable'}
$power=if($vm[0].State -eq 'Running'){'running'}elseif($vm[0].State -in @('Off','Saved')){'stopped'}else{'other'}
[pscustomobject]@{enrollment=$record;power=$power}|ConvertTo-Json -Compress -Depth 4
`;
const recordKeys='deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,vmId,vmName';
/** Read-only adoption of an administrator-enrolled original VM. No guest authority is inferred. */
export async function readCustomerManagedWindowsHyperV():Promise<CustomerManagedWindowsHyperVState|null>{
 if(process.platform!=='win32'||!isCustomerHostRuntime())throw new Error('Installed Windows host controller required');
 const programData=process.env.ProgramData;
 if(!programData||!path.win32.isAbsolute(programData)||/[\r\n]/.test(programData))throw new Error('Native ProgramData required');
 const file=path.win32.join(programData,'Aglit AI Host Controller','managed','host-vm-enrollment.json');
 try{await fs.promises.lstat(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw new Error('Existing managed host enrollment unavailable');}
 const facts=await readCustomerWindowsNativeFacts();
 const raw=await runCustomerWindowsVerification(inspect,{hostBinding:facts.hostBinding});
 if(raw==='existing-hyperv-permission-required')throw new Error('Existing Hyper-V operator or elevated administrator access required; host enrollment grants no VM permissions');
 const value=JSON.parse(raw) as {enrollment:CustomerManagedWindowsHyperVEnrollment;power:CustomerManagedWindowsHyperVState['power']};
 const v=value?.enrollment;
 if(!value||Object.keys(value).sort().join(',')!=='enrollment,power'||!v||Object.keys(v).sort().join(',')!==recordKeys||v.kind!=='aglit-managed-windows-hyperv-enrollment-v1'||v.runtimeSid!==facts.sid||v.hostBinding!==facts.hostBinding||!/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding)||!/^S-1-5-21-(\d+-){3}\d+$/.test(v.runtimeSid)||!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(v.vmName)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.vmId)||!/^[a-f0-9]{16}$/.test(v.deviceId)||!/^([a-z0-9-]+)\.tail[a-z0-9]+\.ts\.net$/.test(v.originalHostDns)||![v.publicKeyFingerprint,v.registrySha256].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))||!['running','stopped','other'].includes(value.power))throw new Error('Closed original managed host enrollment required');
 return{enrollment:Object.freeze({...v}),state:'host-enrolled',power:value.power,runtimeReady:false,guestTransportAvailable:false};
}
/** Opens only the enrolled native VM viewer. Closing the controller never stops this VM. */
export async function openCustomerManagedWindowsHyperV(assertConsent:(state:CustomerManagedWindowsHyperVState)=>Promise<void>):Promise<void>{
 const before=await readCustomerManagedWindowsHyperV();if(!before)throw new Error('Administrator enrollment required');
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
 await new Promise<void>((resolve,reject)=>{const viewer=spawn(executable,['localhost',current.enrollment.vmName],{env,windowsHide:false,detached:true,stdio:'ignore'});viewer.once('error',()=>reject(new Error('Original managed VM viewer unavailable')));viewer.once('spawn',()=>{viewer.unref();resolve();});});
}
