'use strict';
// Fixed native administrative observation only. This reader cannot checkpoint,
// restore, reset a profile, grant accounts or choose another guest/application.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const schema=require('../contracts/customer-qualification-maintenance.schema.json');
const {matches,hash}=require('../contracts/customer-download-native-acceptance.cjs');
const {processIdentity,hashFile}=require('./customer-download-process.cjs');
const need=x=>{if(!x)throw Error('Original administrative customer qualification scope required');};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.uid,s.mode,s.mtimeMs,s.ctimeMs].join(':');
function windowsPowerShell(){need(process.platform==='win32'&&typeof process.env.SystemRoot==='string'&&/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot));return path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');}
function windows(source,data){return cp.execFileSync(windowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{input:JSON.stringify(data),encoding:'utf8',timeout:15000,maxBuffer:131072,windowsHide:true}).trim();}
function nativeOwner(){
 if(process.platform==='darwin'){
  const uid=process.getuid();need(Number.isSafeInteger(uid)&&uid>=501);
  const raw=cp.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:65536});
  const ids=[...raw.matchAll(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/g)];need(ids.length===1);
  return{uid,hostBinding:ids[0][1].toLowerCase()};
 }
 need(process.platform==='win32');return JSON.parse(windows(String.raw`$ErrorActionPreference='Stop';[pscustomobject]@{sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;hostBinding=(Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant()}|ConvertTo-Json -Compress`,{}));
}
function rootDirectory(){
 if(process.platform==='darwin')return '/Library/Application Support/Aglit AI/customer-qualification-maintenance';
 return windows(String.raw`$ErrorActionPreference='Stop';[Console]::Write((Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\customer-qualification-maintenance'))`,{});
}
function rootBytes(file){
 if(process.platform==='win32'){
  const result=windows(String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$root=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller\customer-qualification-maintenance'
if($r.file -cne (Join-Path $root 'active.json') -and $r.file -notmatch ('^'+[regex]::Escape((Join-Path $root 'receipts'))+'\\[a-f0-9-]{36}\.json$')){throw 'Fixed root qualification receipt required'}
foreach($p in @($root,(Split-Path $r.file),$r.file)){$item=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-18','S-1-5-32-544')){throw 'Administrative receipt custody required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]'Write,Delete,ChangePermissions,TakeOwnership') -and $rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544')){throw 'Administrative receipt custody required'}}}
$stream=[IO.File]::Open($r.file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{if($stream.Length -lt 1 -or $stream.Length -gt 65536){throw 'Bounded root receipt required'};$b=New-Object byte[] ([int]$stream.Length);$at=0;while($at -lt $b.Length){$n=$stream.Read($b,$at,$b.Length-$at);if($n -lt 1){throw 'Root receipt changed'};$at+=$n};if($stream.Length -ne $b.Length){throw 'Root receipt changed'};[Console]::Write([Convert]::ToBase64String($b))}finally{$stream.Dispose()}
`,{file});return Buffer.from(result,'base64');
 }
 for(let current=path.dirname(file);;current=path.dirname(current)){
  const s=fs.lstatSync(current);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===0&&!(s.mode&0o022)&&fs.realpathSync(current)===current);if(current==='/Library')break;need(current.startsWith('/Library/'));
 }
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
  const s=fs.fstatSync(fd);need(s.isFile()&&s.uid===0&&!(s.mode&0o022)&&s.nlink===1&&s.size>=1&&s.size<=65536&&fs.realpathSync(file)===file);
  const bytes=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return bytes;
 }finally{fs.closeSync(fd);}
}
function readMaintenance(scopeId){
 if(scopeId!==undefined)need(typeof scopeId==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(scopeId));
 const file=scopeId?path.join(rootDirectory(),'receipts',scopeId+'.json'):path.join(rootDirectory(),'active.json');
 const bytes=rootBytes(file),receipt=JSON.parse(bytes.toString('utf8'));need(matches(schema.$defs.receipt,receipt,schema));
 need((receipt.originalState===undefined&&receipt.windowsInstallationMedia===undefined)||receipt.platform==='win');
 const owner=nativeOwner();need(receipt.platform===(process.platform==='darwin'?'mac':'win')&&receipt.owner.hostBinding.toLowerCase()===owner.hostBinding.toLowerCase()&&('uid'in owner?receipt.owner.uid===owner.uid:receipt.owner.sid===owner.sid));
 need(receipt.createdAt<=receipt.updatedAt&&receipt.updatedAt<=Date.now()&&receipt.helperSourceSha256===schema['x-aglit-maintenance-helper-sources']?.[receipt.platform]);
 if(receipt.phase==='active'){
  need(!receipt.originalRestored&&!receipt.freshProfilePreserved&&receipt.nativeEventJournalSha256===undefined);
  const coordinator=processIdentity(receipt.coordinator.pid);need(coordinator.birthDigest===receipt.coordinator.birthDigest&&hashFile(coordinator.executable)===receipt.coordinator.executableSha256);
 }else need(receipt.originalRestored&&receipt.freshProfilePreserved&&scopeId===receipt.scopeId);
 return Object.freeze({file,bytes,sha256:hash(bytes),receipt});
}
module.exports={readMaintenance,nativeOwner,rootDirectory};
