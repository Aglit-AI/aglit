'use strict';
// Native development identity only; no source/profile adoption.
const fs=require('node:fs'),path=require('node:path');
const kind='aglit-windows-source-identity-v1';
function need(ok){if(!ok)throw Error('Original development identity required');}
function validateIdentity(v,base){
 need(v&&Object.keys(v).sort().join(',')==='familyName,hostBinding,kind,name,publisher,sid');
 need(v.kind===kind&&new RegExp('^'+base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\.Dev\\.[a-f0-9]{8}$').test(v.name));
 need(v.publisher==='CN=Aglit Source Development'&&v.familyName===v.name+'_kg17m22qqw42j');
 need(/^S-1-(?:\d+-){1,14}\d+$/.test(v.sid)&&/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding));return v;
}
const nativeOwner=String.raw`$ErrorActionPreference='Stop';$i=[Security.Principal.WindowsIdentity]::GetCurrent();try{if(!$i.IsAuthenticated -or !$i.User -or $i.IsSystem -or ([Security.Principal.WindowsPrincipal]::new($i)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Original user required'};$m=(Get-CimInstance Win32_ComputerSystemProduct).UUID;if(!$m -or $m -eq '00000000-0000-0000-0000-000000000000'){throw 'Original machine required'};$h=[Security.Cryptography.SHA256]::Create();try{$b='customer-windows:'+([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($m.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};@{sid=$i.User.Value;hostBinding=$b}|ConvertTo-Json -Compress}finally{$i.Dispose()}`;
function assertOwner(identity,owner){need(owner&&identity.sid===owner.sid&&identity.hostBinding===owner.hostBinding);}
function selectIdentity({host,base,custody,powershell}){
 const file=path.join(host,'.dev/windows-store-development/source-identity.json');
 const owner=JSON.parse(powershell(nativeOwner,{}));
 const identity=fs.existsSync(file)?validateIdentity(JSON.parse(custody.heldPrivateWindowsBytes(file,4096)),base):null;
 if(identity)assertOwner(identity,owner);
 return {identity,owner,file};
}
function storeIdentity(selection,custody){
 if(!selection.identity)return;
 if(!fs.existsSync(selection.file))custody.writePrivateWindowsFile(selection.file,Buffer.from(JSON.stringify(selection.identity)+'\n'));
 else need(JSON.stringify(JSON.parse(custody.heldPrivateWindowsBytes(selection.file,4096)))===JSON.stringify(selection.identity));
}
module.exports={validateIdentity,assertOwner,selectIdentity,storeIdentity,nativeOwner,kind};
