'use strict';
// Local-only source relocation. Never export credentials or allocate a computer.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const kind='aglit-windows-source-identity-v1';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function need(ok){if(!ok)throw Error('Original development source adoption required; preserve both sources');}
function validateIdentity(v,base){
 need(v&&Object.keys(v).sort().join(',')==='familyName,hostBinding,kind,name,publisher,sid');
 need(v.kind===kind&&new RegExp('^'+base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\.Dev\\.[a-f0-9]{8}$').test(v.name));
 need(v.publisher==='CN=Aglit Source Development'&&v.familyName===v.name+'_kg17m22qqw42j');
 need(/^S-1-(?:\d+-){1,14}\d+$/.test(v.sid)&&/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding));return v;
}
const nativeOwner=String.raw`$ErrorActionPreference='Stop';$i=[Security.Principal.WindowsIdentity]::GetCurrent();try{if(!$i.IsAuthenticated -or !$i.User -or $i.IsSystem -or ([Security.Principal.WindowsPrincipal]::new($i)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Original user required'};$m=(Get-CimInstance Win32_ComputerSystemProduct).UUID;if(!$m -or $m -eq '00000000-0000-0000-0000-000000000000'){throw 'Original machine required'};$h=[Security.Cryptography.SHA256]::Create();try{$b='customer-windows:'+([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($m.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};@{sid=$i.User.Value;hostBinding=$b}|ConvertTo-Json -Compress}finally{$i.Dispose()}`;
function assertOwner(identity,owner){need(owner&&identity.sid===owner.sid&&identity.hostBinding===owner.hostBinding);}
function validateGuest(v,owner){need(v&&v.kind==='customer-windows-guest-v1'&&v.sid===owner.sid&&v.hostBinding===owner.hostBinding&&typeof v.vmId==='string');}
function profileRoots(root){
 const roots=[root],mini=path.join(root,'mini-computers-v1');
 if(fs.existsSync(mini))for(const entry of fs.readdirSync(mini,{withFileTypes:true})){if(entry.isDirectory()){need(/^[a-f0-9-]{36}$/.test(entry.name));roots.push(path.join(mini,entry.name));}}
 return roots;
}
function selectIdentity({host,base,adoptFrom,custody,powershell}){
 const work=path.join(host,'.dev/windows-store-development'),file=path.join(work,'source-identity.json');
 const owner=JSON.parse(powershell(nativeOwner,{}));
 let identity=fs.existsSync(file)?validateIdentity(JSON.parse(custody.heldPrivateWindowsBytes(file,4096)),base):null;
 if(identity)assertOwner(identity,owner);
 if(!adoptFrom){
  const pending=path.join(work,'source-adoption-target.json');
  if(fs.existsSync(pending)){const r=JSON.parse(custody.heldPrivateWindowsBytes(pending,8192));need(identity&&r.familyName===identity.familyName&&typeof r.originalLayout==='string'&&fs.existsSync(path.join(host,'.dev/profiles'))&&!fs.existsSync(path.resolve(r.originalLayout,'../../profiles')));}
  return {identity,owner,file};
 }
 need(path.isAbsolute(adoptFrom)&&path.resolve(adoptFrom)===adoptFrom&&adoptFrom!==host&&fs.realpathSync.native(adoptFrom)===adoptFrom);
 need(path.relative(adoptFrom,host).startsWith('..'+path.sep)&&path.relative(host,adoptFrom).startsWith('..'+path.sep));
 const oldWork=path.join(adoptFrom,'.dev/windows-store-development');custody.admitWindowsDirectory(oldWork,false);
 const receipt=JSON.parse(custody.heldBytes(path.join(oldWork,'registration.json'),8192));
 need(receipt.kind==='aglit-windows-store-source-registration-v1'&&receipt.development===true&&path.dirname(receipt.layout)===oldWork&&/^registered-[a-f0-9]{20}$/.test(path.basename(receipt.layout)));
 const oldIdentityFile=path.join(oldWork,'source-identity.json');
 const original=fs.existsSync(oldIdentityFile)?validateIdentity(JSON.parse(custody.heldPrivateWindowsBytes(oldIdentityFile,4096)),base):validateIdentity({kind,name:base+'.Dev.'+sha(Buffer.from(fs.realpathSync(adoptFrom))).slice(0,8),publisher:'CN=Aglit Source Development',familyName:receipt.familyName,...owner},base);
 assertOwner(original,owner);need(original.name===receipt.name&&original.familyName===receipt.familyName);
 if(identity)need(JSON.stringify(identity)===JSON.stringify(original));identity=original;
 const sourceProfiles=path.join(adoptFrom,'.dev/profiles'),profiles=path.join(host,'.dev/profiles');
 need(fs.existsSync(sourceProfiles)&&!fs.existsSync(profiles));custody.admitWindowsDirectory(sourceProfiles,true);
 need(fs.statSync(sourceProfiles).dev===fs.statSync(path.join(host,'.dev')).dev);
 let guests=0;
 for(const root of profileRoots(sourceProfiles)){
  custody.admitWindowsDirectory(root,true);
  need(!require(path.join(adoptFrom,'.dev/windows-source-storage-encoding.cjs')).needsLegacyEncodingMigration(root));
  const current=path.join(root,'customer-windows-openvmm-v1/current.json');
  if(fs.existsSync(current)){validateGuest(JSON.parse(custody.heldPrivateWindowsBytes(current,16384)),owner);guests++;}
 }
 need(guests>0);
 let resumed=null;const pendingFile=path.join(work,'source-adoption-target.json');
 if(fs.existsSync(pendingFile)){const r=JSON.parse(custody.heldPrivateWindowsBytes(pendingFile,8192));need(Object.keys(r).sort().join(',')==='familyName,layout,originalLayout'&&r.familyName===identity.familyName&&r.originalLayout===receipt.layout&&path.dirname(r.layout)===work&&/^registered-[a-f0-9]{20}$/.test(path.basename(r.layout)));resumed={layout:r.layout};}
 const newReceipt=path.join(work,'registration.json');
 if(fs.existsSync(newReceipt)){const r=JSON.parse(custody.heldBytes(newReceipt,8192));need(r.kind===receipt.kind&&r.name===identity.name&&r.familyName===identity.familyName&&r.development===true&&path.dirname(r.layout)===work&&/^registered-[a-f0-9]{20}$/.test(path.basename(r.layout)));resumed={layout:r.layout,fullName:r.fullName};}
 const proof=JSON.parse(powershell(String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=@(Get-AppxPackage -Name $r.name);if($p.Count -ne 1 -or !$p[0].IsDevelopmentMode -or $p[0].Publisher -cne $r.publisher -or $p[0].PackageFamilyName -cne $r.familyName -or (($p[0].InstallLocation -ine $r.layout) -and (!$r.resumed -or $p[0].InstallLocation -ine $r.resumed.layout -or ($r.resumed.fullName -and $p[0].PackageFullName -cne $r.resumed.fullName)))){throw 'Exact original development registration required'};if(Get-Process -ErrorAction SilentlyContinue|Where-Object {try{$_.Path -and $_.Path.StartsWith($r.layout+'\',[StringComparison]::OrdinalIgnoreCase)}catch{$false}}){throw 'Stop original development launch before adopting'};@{fullName=$p[0].PackageFullName;layout=$p[0].InstallLocation}|ConvertTo-Json -Compress`,{...identity,layout:receipt.layout,resumed}));
 return {identity,owner,file,adoption:{sourceProfiles,profiles,sourceStamp:[fs.statSync(sourceProfiles).dev,fs.statSync(sourceProfiles).ino],oldWork,layout:proof.layout,fullName:proof.fullName,originalLayout:receipt.layout}};
}
function storeIdentity(selection,custody){
 if(!selection.identity)return;
 if(!fs.existsSync(selection.file))custody.writePrivateWindowsFile(selection.file,Buffer.from(JSON.stringify(selection.identity)+'\n'));
 else need(JSON.stringify(JSON.parse(custody.heldPrivateWindowsBytes(selection.file,4096)))===JSON.stringify(selection.identity));
}
function stageAdoption(selection,layout,custody){
 if(!selection.adoption)return;storeIdentity(selection,custody);
 const file=path.join(path.dirname(selection.file),'source-adoption-target.json'),value={familyName:selection.identity.familyName,layout,originalLayout:selection.adoption.originalLayout};
 if(!fs.existsSync(file))custody.writePrivateWindowsFile(file,Buffer.from(JSON.stringify(value)+'\n'));
 else need(JSON.stringify(JSON.parse(custody.heldPrivateWindowsBytes(file,8192)))===JSON.stringify(value));
}
function moveProfiles(selection,custody){
 if(!selection.adoption)return;const {sourceProfiles,profiles}=selection.adoption;
 need(fs.existsSync(sourceProfiles)&&!fs.existsSync(profiles));custody.admitWindowsDirectory(sourceProfiles,true);
 need(JSON.stringify([fs.statSync(sourceProfiles).dev,fs.statSync(sourceProfiles).ino])===JSON.stringify(selection.adoption.sourceStamp));
 fs.renameSync(sourceProfiles,profiles);custody.admitWindowsDirectory(profiles,true);
}
module.exports={validateIdentity,assertOwner,validateGuest,selectIdentity,storeIdentity,stageAdoption,moveProfiles,nativeOwner,kind};
