import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import transport from '../../host-setup-shared/src/contracts/customer-windows-host-transport.json';
import {customerWindowsPrivateFilePrelude} from '../../host-app/electron/customer-windows-private-file';

// This is a Host transport executable, not the Desktop release/runtime. Its
// admission remains fixed across Desktop upgrades and never discovers guest code.
export const customerWindowsHostTransport=Object.freeze(transport.node);
export async function customerWindowsHostTransportFile(){
 const file=path.join(process.resourcesPath,'windows-host-transport','node.exe');
 const before=await fs.promises.lstat(file,{bigint:true});
 const stamp=(v:fs.BigIntStats)=>[v.dev,v.ino,v.size,v.nlink,v.mtimeNs,v.ctimeNs].join(':');
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size!==BigInt(transport.node.bytes)||
    (await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Canonical admitted Host transport required');
 const hash=createHash('sha256');for await(const bytes of fs.createReadStream(file))hash.update(bytes);
 if(hash.digest('hex')!==transport.node.sha256||stamp(await fs.promises.lstat(file,{bigint:true}))!==stamp(before))throw Error('Host transport bytes changed');
 return {file,verify:async()=>{if(stamp(await fs.promises.lstat(file,{bigint:true}))!==stamp(before))throw Error('Host transport changed during copy');}};
}

/** Missing-only migration of Host transport storage. Never reads/replaces Desktop. */
export const customerWindowsHostTransportPlan=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original transport guest required'}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
foreach($p in @($root,(Join-Path $root 'profile'))){$item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Original private transport parent required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private transport parent access required'}}}
$marker=Join-Path $root 'profile\native-local-owner.json';[AglitPrivateGuestFile]::Verify($marker,$sid,$false);$owner=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($r.owner.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Original transport enrollment changed'}
foreach($name in $r.owner.PSObject.Properties.Name){if($owner.$name -cne $r.owner.$name){throw 'Original transport enrollment changed'}}
$directory=Join-Path $root 'host-transport-v1'
if(!(Test-Path -LiteralPath $directory)){
 $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
 [void][IO.Directory]::CreateDirectory($directory,$acl)
}
$item=Get-Item -LiteralPath $directory -Force;$acl=Get-Acl -LiteralPath $directory
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private Host transport directory required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private Host transport access required'}}
$node=Join-Path $directory 'node.exe';$present=Test-Path -LiteralPath $node
if($present){[AglitPrivateGuestFile]::Verify($node,$sid,$true);if((Get-Item -LiteralPath $node).Length -ne $r.bytes -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sha256){throw 'Existing Host transport differs; preserved'}}
@{path=$node;present=[bool]$present}|ConvertTo-Json -Compress
`;
