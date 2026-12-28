'use strict';
const contract=require('./customer-managed-windows-employee-restore.schema.json');
const sha=/^[a-f0-9]{64}$/,uuid=new RegExp(contract.$defs.uuid.pattern),leaf=new RegExp(contract.$defs.leaf.pattern);
const need=(v)=>{if(!v)throw Error('Closed original Windows employee restore contract required');};
const closed=(v,keys)=>{need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(','));};
const count=(v,max=1099511627776,min=0)=>need(Number.isSafeInteger(v)&&v>=min&&v<=max);
const hash=v=>need(typeof v==='string'&&sha.test(v));
const seal=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))seal(child);Object.freeze(value);}return value;};
const relative=value=>{need(typeof value==='string'&&value.length>0&&value.length<=2048&&!/[\\:\x00-\x1f\x7f<>"|?*]/.test(value));for(const part of value.split('/'))need(part&&!['.','..'].includes(part)&&!/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));return value;};
function parseManagedWindowsEmployeeRestoreSelector(value){
 closed(value,contract.$defs.selector.required);need(value.version===1&&value.kind===contract.$defs.selector.properties.kind.const&&uuid.test(value.operationId));hash(value.requestSha256);return Object.freeze({...value});
}
function parseManagedWindowsDesktopReleaseChannel(value){need(typeof value==='string'&&contract.$defs.desktopReleaseChannel.enum.includes(value));return value;}
function source(value){
 const definition={'verified-user-tree-v1':'treeSource','verified-readonly-image-v1':'imageSource','verified-app-state-reset-v1':'resetSource'}[value?.adapter];need(definition);closed(value,contract.$defs[definition].required);need(typeof value.backupDirectoryLeaf==='string'&&typeof value.originalUserHomeLeaf==='string'&&leaf.test(value.backupDirectoryLeaf)&&leaf.test(value.originalUserHomeLeaf));relative(value.backupDirectoryLeaf);relative(value.originalUserHomeLeaf);
 for(const name of ['retirementSha256','custodyPlanSha256'])hash(value[name]);
 if(value.adapter==='verified-readonly-image-v1'){for(const name of ['imageCopyProofSha256','criticalProofSha256','imageSha256'])hash(value[name]);count(value.imageBytes,1099511627776,1);return value;}
 const reset=value.adapter==='verified-app-state-reset-v1';if(reset){need(value.externalWork==='not-restored-by-user-authorized-reset');hash(value.copyProofSha256);}hash(value.verificationSha256);need(Array.isArray(value.manifests)&&value.manifests.length===(reset?1:3));const names=new Set();
 for(const row of value.manifests){closed(row,contract.$defs.manifest.required);need(contract.$defs.manifest.properties.name.enum.includes(row.name)&&!names.has(row.name));names.add(row.name);hash(row.sha256);count(row.files,1000000,1);count(row.bytes,1099511627776,1);}
 need(names.has('verified-file-hashes.jsonl'));return value;
}
/** Binding parsing is REQUIRED from the authoritative native enrollment contract.
 * This module validates the restoration contract, never grants enrollment authority. */
function parseManagedWindowsEmployeeRestorePlan(value,parseNativeBinding){
 closed(value,contract.$defs.plan.required);need(typeof parseNativeBinding==='function'&&value.version===1&&value.kind===contract.$defs.plan.properties.kind.const&&uuid.test(value.operationId));
 parseManagedWindowsDesktopReleaseChannel(value.desktopReleaseChannel);
 const binding=parseNativeBinding(value.binding);need(binding.restoreOperationId===value.operationId);source(value.source);
 closed(value.archive,contract.$defs.archive.required);hash(value.archive.sha256);hash(value.archive.inventorySha256);count(value.archive.bytes,1099511627776,1);count(value.archive.entries,1000000,4);count(value.archive.totalBytes,1099511627776,1);
 closed(value.accounting,contract.$defs.accounting.required);for(const key of Object.keys(value.accounting))count(value.accounting[key],key.endsWith('Files')?1000000:1099511627776);
 const a=value.accounting;need(a.sourceFiles===a.restoredFiles+a.excludedFiles&&a.sourceBytes===a.restoredBytes+a.excludedBytes&&a.restoredFiles===value.archive.entries&&a.restoredBytes===value.archive.totalBytes);if(value.source.adapter!=='verified-readonly-image-v1')need(a.sourceFiles===value.source.manifests.reduce((n,r)=>n+r.files,0)&&a.sourceBytes===value.source.manifests.reduce((n,r)=>n+r.bytes,0));
 need(Array.isArray(value.criticalFiles)&&value.criticalFiles.length===4);const critical=new Set();for(const row of value.criticalFiles){closed(row,contract.$defs.critical.required);need(contract.$defs.critical.properties.name.enum.includes(row.name)&&!critical.has(row.name));critical.add(row.name);hash(row.sha256);count(row.bytes,1099511627776,1);}
 return seal(JSON.parse(JSON.stringify({...value,binding})));
}
const core='resources/app.asar.unpacked/dist-electron/desktop-app/api/src/services/core/';
const workerFiles=Object.freeze(['sqlite-storage-worker.cjs','sqlite-storage-request-scope.cjs','sqlite-storage-diagnostics.cjs','sqlite-email-routing-index.cjs','sqlite-task-list-index.cjs', 'sqlite-task-queue.cjs','sqlite-task-discovery-index.cjs','sqlite-storage-revisions.cjs','sqlite-task-capacity-reader.cjs'].map(v=>core+v));
const nodePath='resources/app.asar.unpacked/dist-electron/runtime/node.exe';
function parseManagedWindowsEmployeeRestoreTools(value){closed(value,['nodeSha256','files']);hash(value.nodeSha256);need(Array.isArray(value.files)&&value.files.length===9);const expected=new Set([nodePath,...workerFiles]);for(const row of value.files){closed(row,['path','sha256','bytes']);need(expected.delete(row.path));hash(row.sha256);count(row.bytes,1099511627776,1);}need(expected.size===0&&value.files.find(r=>r.path===nodePath).sha256===value.nodeSha256);return value;}
function parseManagedWindowsEmployeeRestoreResult(value,plan){closed(value,['version','kind','operationId','deviceId','vmId','archiveSha256','inventorySha256','files','bytes','identityFingerprint','rootAgentObserved','completed']);need(value.version===1&&value.kind==='aglit-managed-windows-employee-restore-result-v1'&&value.operationId===plan.operationId&&value.deviceId===plan.binding.deviceId&&value.vmId===plan.binding.vmId&&value.archiveSha256===plan.archive.sha256&&value.inventorySha256===plan.archive.inventorySha256&&value.files===plan.accounting.restoredFiles&&value.bytes===plan.accounting.restoredBytes&&value.identityFingerprint===plan.binding.publicKeyFingerprint&&value.rootAgentObserved===true&&value.completed===true);return Object.freeze({...value});}
const canonicalReadback=String.raw`
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{Worker}=require('node:worker_threads');
let input='';process.stdin.on('data',b=>{input+=b;if(Buffer.byteLength(input)>32768)throw Error('Bounded restore readback required');});
process.stdin.on('end',async()=>{let worker;try{
 const r=JSON.parse(input);if(!r||Object.keys(r).sort().join(',')!=='fingerprint,profile,worker')throw Error('Closed readback required');
 const key=crypto.createPrivateKey(fs.readFileSync(path.join(r.profile,'app-rsa-key.pem'))),pub=crypto.createPublicKey(key),der=pub.export({type:'spki',format:'der'});
 if(pub.asymmetricKeyType!=='rsa'||(pub.asymmetricKeyDetails?.modulusLength??0)<2048||crypto.createHash('sha256').update(der).digest('hex')!==r.fingerprint)throw Error('Original RSA identity required');
 const nonce=crypto.randomBytes(32);if(!crypto.verify('sha256',nonce,pub,crypto.sign('sha256',nonce,key)))throw Error('Original private identity unavailable');
 worker=new Worker(r.worker,{workerData:{databasePath:path.join(r.profile,'storage-v2.sqlite')},env:{...process.env,AGLIT_STORAGE_DIAGNOSTICS:'0'},execArgv:[]});
 let next=1;const pending=new Map();let readyResolve,readyReject;const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
 const timeout=setTimeout(()=>{readyReject(Error('Canonical storage timeout'));for(const p of pending.values())p.reject(Error('Canonical storage timeout'));},60000);
 worker.on('error',e=>{readyReject(e);for(const p of pending.values())p.reject(e);});worker.on('exit',()=>{for(const p of pending.values())p.reject(Error('Canonical worker exited'));});
 worker.on('message',m=>{if(m.ready===true){readyResolve();return;}const p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(Error('Canonical storage read failed')):p.resolve(m.result);});
 const get=async(namespace,key)=>{const id=next++;const result=await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});worker.postMessage({id,operation:'get',namespace,key,legacyPath:path.join(r.profile,namespace+'.json')});});return result===null?null:JSON.parse(result);};
 try{await ready;const agents=await get('agents','list');if(!Array.isArray(agents)||agents.filter(a=>a&&a.id==='root-agent').length!==1)throw Error('Original root record required');
  for(const ns of ['customer-local-guest-configuration-v1','customer-guest-configuration'])if(await get(ns,'agent')!==null)throw Error('Copied local configuration authority denied');
  process.stdout.write(JSON.stringify({rootAgentObserved:true,identityFingerprint:r.fingerprint}));
 }finally{clearTimeout(timeout);await worker.terminate();worker=undefined;}
}catch{process.exitCode=1;}finally{if(worker)await worker.terminate();}});
`;
/** Fixed preactivation program. Inventory is inside the hash-admitted archive;
 * stdin carries only the closed plan/binding and actual selected-baseline pins. */
const managedWindowsEmployeeGuestRestoreProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
function Need($v){if(!$v){throw 'Original managed employee restore unavailable'}}
function Closed($v,[string]$keys){Need ($null -ne $v -and (@($v.PSObject.Properties.Name|Sort-Object)-join ',') -ceq $keys)}
function Sha($v){return $v -is [string] -and $v -cmatch '^[a-f0-9]{64}$'}
function Rel([string]$v){Need ($v -and $v.Length -le 2048 -and $v -cnotmatch '[\\:\x00-\x1f\x7f<>"|?*]');foreach($part in $v.Split('/')){Need ($part -and $part -cnotin @('.','..') -and $part -notmatch '[. ]$' -and $part -notmatch '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)')}}
Closed $r 'binding,plan,tools';$b=$r.binding;$p=$r.plan
Closed $p 'accounting,archive,binding,criticalFiles,desktopReleaseChannel,kind,operationId,source,version';Need ($p.desktopReleaseChannel -is [string] -and $p.desktopReleaseChannel -cin @('stable','canary'))
Need ($p.version -eq 1 -and $p.kind -ceq 'aglit-managed-windows-employee-restore-plan-v1' -and $p.operationId -cmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -and ($b|ConvertTo-Json -Depth 8 -Compress) -ceq ($p.binding|ConvertTo-Json -Depth 8 -Compress) -and $b.restoreOperationId -ceq $p.operationId)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Need ($sid -ceq $b.guestSid -and (Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -and (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -ceq $b.vmId -and $b.guestHardwareId -ceq $b.vmId)
$local=[Environment]::GetFolderPath('LocalApplicationData');$customer=Join-Path $local 'Aglit Customer Guest';$application=Join-Path $customer 'application'
function Canonical([string]$file){$full=[IO.Path]::GetFullPath($file);Need ($full -ieq $file);for($at=$file;$at;$at=Split-Path -Parent $at){if(Test-Path -LiteralPath $at){$st=Get-Item -LiteralPath $at -Force;Need (!($st.Attributes -band [IO.FileAttributes]::ReparsePoint))}}}
function Private([string]$file){Canonical $file;$a=Get-Acl -LiteralPath $file;Need ($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid -and $a.AreAccessRulesProtected);foreach($ace in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){Need ($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Value -cin @($sid,'S-1-5-18'))}}
function NewPrivate([string]$directory){Canonical $directory;Need (!(Test-Path -LiteralPath $directory));$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$a.SetAccessRuleProtection($true,$false);foreach($who in @($sid,'S-1-5-18')){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))};[void]([IO.DirectoryInfo]::new($directory).Create($a));Private $directory}
function ProtectFile([string]$file){$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))};[IO.File]::SetAccessControl($file,$acl);Private $file}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Text;using Microsoft.Win32.SafeHandles;
public sealed class AglitEmployeeRestorePathLease:IDisposable {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attr;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,IntPtr data,uint bytes);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder name,uint length,uint flags);
 readonly List<SafeFileHandle> held=new List<SafeFileHandle>();
 static void Need(bool value){if(!value)throw new InvalidOperationException("Held canonical restore path required");}
 static void Check(SafeFileHandle handle,string path,bool directory){Info info=default(Info);Need(!handle.IsInvalid&&GetFileInformationByHandle(handle,out info));Need((info.Attr&0x400)==0&&((info.Attr&0x10)!=0)==directory&&(directory||info.Links==1));var name=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,name,32768,0);Need(n>4&&n<32768&&name.ToString().StartsWith(@"\\?\")&&String.Equals(name.ToString().Substring(4),path,StringComparison.OrdinalIgnoreCase));}
 public AglitEmployeeRestorePathLease(string file){try{for(string p=Path.GetDirectoryName(file);!String.IsNullOrEmpty(p);p=Path.GetDirectoryName(p)){var h=CreateFile(p,0x80,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero);held.Add(h);Check(h,p,true);}}catch{Dispose();throw;}}
 public static FileStream OpenFile(string path){var h=CreateFile(path,0x80000000,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Check(h,path,false);return new FileStream(h,FileAccess.Read);}catch{h.Dispose();throw;}}
 public static void RemovePending(string path,byte[] expected){using(var parents=new AglitEmployeeRestorePathLease(path)){var h=CreateFile(path,0x80010000,1,IntPtr.Zero,3,0x2200000,IntPtr.Zero);try{Check(h,path,false);using(var stream=new FileStream(h,FileAccess.Read)){Need(stream.Length==expected.Length);for(int i=0;i<expected.Length;i++)Need(stream.ReadByte()==expected[i]);IntPtr disposition=Marshal.AllocHGlobal(1);try{Marshal.WriteByte(disposition,1);Need(SetFileInformationByHandle(h,4,disposition,1));}finally{Marshal.FreeHGlobal(disposition);}}}finally{h.Dispose();}}}
 public void Dispose(){foreach(var h in held)h.Dispose();held.Clear();}
}
'@
Private $customer;Private (Join-Path $customer 'profile');$ownerFile=Join-Path $customer 'profile\native-local-owner.json';Private $ownerFile;$owner=Get-Content -LiteralPath $ownerFile -Raw|ConvertFrom-Json
Closed $owner 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId'
Need ($owner.kind -ceq 'customer-windows-local-guest-owner-v1' -and $owner.vmId -ceq $b.vmName)
foreach($name in @('installationId','hostBinding','guestSid','guestHardwareId','enrollmentRevision')){Need ($owner.$name -ceq $b.$name)}
$stage=Join-Path (Join-Path $local 'Aglit Managed Restore') $p.operationId;Private $stage;$archive=Join-Path $stage 'payload.zip';Private $archive
Closed $p.archive 'bytes,entries,inventorySha256,sha256,totalBytes';Need ((Sha $p.archive.sha256) -and (Sha $p.archive.inventorySha256) -and $p.archive.entries -ge 4 -and $p.archive.entries -le 1000000 -and $p.archive.totalBytes -gt 0 -and $p.archive.totalBytes -le 1TB)
$archiveStat=Get-Item -LiteralPath $archive -Force;Need (!$archiveStat.PSIsContainer -and $archiveStat.Length -eq $p.archive.bytes)
Closed $r.tools 'files,nodeSha256';Need ((Sha $r.tools.nodeSha256) -and @($r.tools.files).Count -eq 9)
$required=@('${nodePath}',${workerFiles.map(v=>"'"+v+"'").join(',')});$seenTools=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$toolHandles=[Collections.Generic.List[IDisposable]]::new()
try{
foreach($tool in @($r.tools.files)){Closed $tool 'bytes,path,sha256';Need ($tool.path -cin $required -and $seenTools.Add($tool.path) -and (Sha $tool.sha256));$f=Join-Path $application $tool.path.Replace('/','\');Canonical $f;$toolHandles.Add([AglitEmployeeRestorePathLease]::new($f));$handle=[AglitEmployeeRestorePathLease]::OpenFile($f);$toolHandles.Add($handle);$hash=[Security.Cryptography.SHA256]::Create();try{Need ($handle.Length -eq $tool.bytes -and ([BitConverter]::ToString($hash.ComputeHash($handle))).Replace('-','').ToLowerInvariant() -ceq $tool.sha256)}finally{$hash.Dispose()};$handle.Position=0}
Need ($seenTools.Count -eq 9 -and ($r.tools.files|Where-Object {$_.path -ceq '${nodePath}'}).sha256 -ceq $r.tools.nodeSha256)
$profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI';$pending=Join-Path $profile '.aglit-employee-restore-pending.json';$completed=Join-Path $stage 'completed.json'
Need (!(Test-Path -LiteralPath $completed) -and !(Test-Path -LiteralPath $pending))
# No Aglit runtime is allowed to consume partial SQL/WAL or identity data.
Need (@(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'").Count -eq 0)
if($p.source.adapter -ceq 'verified-user-tree-v1'){Closed $p.source 'adapter,backupDirectoryLeaf,custodyPlanSha256,manifests,originalUserHomeLeaf,retirementSha256,verificationSha256'}elseif($p.source.adapter -ceq 'verified-app-state-reset-v1'){Closed $p.source 'adapter,backupDirectoryLeaf,copyProofSha256,custodyPlanSha256,externalWork,manifests,originalUserHomeLeaf,retirementSha256,verificationSha256';Need ($p.source.externalWork -ceq 'not-restored-by-user-authorized-reset')}else{Need ($p.source.adapter -ceq 'verified-readonly-image-v1');Closed $p.source 'adapter,backupDirectoryLeaf,criticalProofSha256,custodyPlanSha256,imageBytes,imageCopyProofSha256,imageSha256,originalUserHomeLeaf,retirementSha256'};Need ($p.source.originalUserHomeLeaf -cmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' -and $p.source.originalUserHomeLeaf -cnotin @('.','..'))
$originalHome=Join-Path (Join-Path $env:SystemDrive 'Users') $p.source.originalUserHomeLeaf
Add-Type -AssemblyName System.IO.Compression
$toolHandles.Add([AglitEmployeeRestorePathLease]::new($archive));$zipFile=[AglitEmployeeRestorePathLease]::OpenFile($archive);$hash=[Security.Cryptography.SHA256]::Create();try{Need ($zipFile.Length -eq $p.archive.bytes -and ([BitConverter]::ToString($hash.ComputeHash($zipFile))).Replace('-','').ToLowerInvariant() -ceq $p.archive.sha256)}finally{$hash.Dispose()};$zipFile.Position=0;$zip=[IO.Compression.ZipArchive]::new($zipFile,[IO.Compression.ZipArchiveMode]::Read,$false)
try{
 Need ($zip.Entries.Count -eq $p.archive.entries+1)
 $index=@($zip.Entries|Where-Object {$_.FullName -ceq 'inventory.json'});Need ($index.Count -eq 1 -and $index[0].Length -gt 0 -and $index[0].Length -le 256MB)
 $stream=$index[0].Open();$memory=[IO.MemoryStream]::new();try{$stream.CopyTo($memory);$inventoryBytes=$memory.ToArray()}finally{$stream.Dispose();$memory.Dispose()}
 $sha=[Security.Cryptography.SHA256]::Create();try{Need (([BitConverter]::ToString($sha.ComputeHash($inventoryBytes))).Replace('-','').ToLowerInvariant() -ceq $p.archive.inventorySha256)}finally{$sha.Dispose()}
 $inventory=[Text.UTF8Encoding]::new($false,$true).GetString($inventoryBytes)|ConvertFrom-Json
 Closed $inventory 'accounting,entries,exclusions,kind,operationId,retainedSourceLinks,version';Need ($inventory.version -eq 1 -and $inventory.kind -ceq 'aglit-managed-windows-employee-restore-inventory-v1' -and $inventory.operationId -ceq $p.operationId -and @($inventory.entries).Count -eq $p.archive.entries)
 # Link bytes remain inert custody metadata; no restored link can redirect a write.
 Need (@($inventory.retainedSourceLinks).Count -le 1000000);$linkNames=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
 foreach($link in @($inventory.retainedSourceLinks)){Closed $link 'attributes,relativePath,reparseDataBase64,reparseTag';Rel $link.relativePath;Need ($linkNames.Add($link.relativePath) -and ($link.attributes -band 0x400) -ne 0 -and $link.reparseTag -gt 0 -and $link.reparseDataBase64 -is [string] -and $link.reparseDataBase64.Length -le 21848);$opaque=[Convert]::FromBase64String($link.reparseDataBase64);Need ($opaque.Length -ge 8 -and $opaque.Length -le 16384 -and [BitConverter]::ToUInt32($opaque,0) -eq $link.reparseTag)}
 Need (($inventory.accounting|ConvertTo-Json -Compress) -ceq ($p.accounting|ConvertTo-Json -Compress))
 $targets=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$zipNames=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal);$total=0L;$critical=@{}
 $actualNames=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal);foreach($entry in $zip.Entries){Need ($actualNames.Add($entry.FullName) -and ($entry.FullName -ceq 'inventory.json' -or $entry.FullName -cmatch '^f/[0-9]{9}$'))}
 foreach($row in @($inventory.entries)){
  Closed $row 'bytes,entry,relativePath,scope,sha256';Rel $row.relativePath;Need ($row.scope -cin @('profile','original-user') -and $row.entry -cmatch '^f/[0-9]{9}$' -and $zipNames.Add($row.entry) -and (Sha $row.sha256) -and $row.bytes -ge 0 -and $row.bytes -le 1TB)
  $root=if($row.scope -ceq 'profile'){$profile}else{$originalHome};$target=Join-Path $root $row.relativePath.Replace('/','\');Canonical $target
  Need ($targets.Add($target) -and !(Test-Path -LiteralPath $target));$entry=$zip.GetEntry($row.entry);Need ($null -ne $entry -and $entry.Length -eq $row.bytes -and (($entry.ExternalAttributes -shr 16) -band 61440) -ne 40960 -and !($entry.ExternalAttributes -band 0x400));$total+=[long]$row.bytes
  if($row.scope -ceq 'profile' -and $row.relativePath -cin @('app-rsa-key.pem','storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm')){$critical[$row.relativePath]=$row}
 }
 Need ($total -eq $p.archive.totalBytes -and $critical.Count -eq 4 -and @($p.criticalFiles).Count -eq 4)
 foreach($pin in @($p.criticalFiles)){Closed $pin 'bytes,name,sha256';Need ($critical.ContainsKey($pin.name) -and $critical[$pin.name].sha256 -ceq $pin.sha256 -and $critical[$pin.name].bytes -eq $pin.bytes)}
 # Complete destination/collision admission precedes the first restored byte.
 if(!(Test-Path -LiteralPath $profile)){NewPrivate $profile}else{Private $profile;Need (@(Get-ChildItem -LiteralPath $profile -Force|Select-Object -First 1).Count -eq 0)}
 $pendingBytes=[Text.UTF8Encoding]::new($false).GetBytes((@{kind='aglit-managed-windows-employee-restore-pending-v1';operationId=$p.operationId;archiveSha256=$p.archive.sha256}|ConvertTo-Json -Compress));$pendingStream=[IO.File]::Open($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$pendingStream.Write($pendingBytes,0,$pendingBytes.Length);$pendingStream.Flush($true)}finally{$pendingStream.Dispose()};ProtectFile $pending
 foreach($row in @($inventory.entries)){
  $root=if($row.scope -ceq 'profile'){$profile}else{$originalHome};$target=Join-Path $root $row.relativePath.Replace('/','\');$parent=Split-Path -Parent $target
  $missing=[Collections.Generic.List[string]]::new();for($at=$parent;!(Test-Path -LiteralPath $at);$at=Split-Path -Parent $at){Need ($at);$missing.Add($at)};for($i=$missing.Count-1;$i -ge 0;$i--){NewPrivate $missing[$i]};Canonical $target
  $pathLease=[AglitEmployeeRestorePathLease]::new($target)
  try{$entry=$zip.GetEntry($row.entry);$input=$entry.Open();$output=[IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
   try{$input.CopyTo($output);$output.Flush($true)}finally{$output.Dispose();$input.Dispose()};$copied=[AglitEmployeeRestorePathLease]::OpenFile($target);$hash=[Security.Cryptography.SHA256]::Create();try{Need ($copied.Length -eq $row.bytes -and ([BitConverter]::ToString($hash.ComputeHash($copied))).Replace('-','').ToLowerInvariant() -ceq $row.sha256)}finally{$hash.Dispose();$copied.Dispose()}
  }finally{$pathLease.Dispose()}
 }
}finally{$zip.Dispose();$zipFile.Dispose()}
$node=Join-Path $application '${nodePath.replace(/\//g,'\\')}';$worker=Join-Path $application '${workerFiles[0].replace(/\//g,'\\')}'
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from(''${Buffer.from(canonicalReadback).toString('base64')}'',''base64'').toString())"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true;$start.EnvironmentVariables.Remove('NODE_OPTIONS');$start.EnvironmentVariables.Remove('NODE_PATH');$start.EnvironmentVariables['AGLIT_STORAGE_DIAGNOSTICS']='0'
$child=[Diagnostics.Process]::new();$child.StartInfo=$start
try{Need ($child.Start());$child.StandardInput.Write((@{profile=$profile;worker=$worker;fingerprint=$b.publicKeyFingerprint}|ConvertTo-Json -Compress));$child.StandardInput.Close();$read=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.ReadToEndAsync();if(!$child.WaitForExit(75000)){$child.Kill();Need ($child.WaitForExit(5000));throw 'Restore readback timeout'};Need ($child.ExitCode -eq 0 -and $read.Wait(2000) -and $errors.Wait(2000) -and $read.Result.Length -le 1024);$observed=$read.Result|ConvertFrom-Json;Closed $observed 'identityFingerprint,rootAgentObserved';Need ($observed.rootAgentObserved -eq $true -and $observed.identityFingerprint -ceq $b.publicKeyFingerprint)}finally{Need ($child.HasExited);$child.Dispose()}
$result=[ordered]@{version=1;kind='aglit-managed-windows-employee-restore-result-v1';operationId=$p.operationId;deviceId=$b.deviceId;vmId=$b.vmId;archiveSha256=$p.archive.sha256;inventorySha256=$p.archive.inventorySha256;files=$p.accounting.restoredFiles;bytes=$p.accounting.restoredBytes;identityFingerprint=$b.publicKeyFingerprint;rootAgentObserved=$true;completed=$true}
$out=[Text.UTF8Encoding]::new($false).GetBytes(($result|ConvertTo-Json -Compress));$file=[IO.File]::Open($completed,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$file.Write($out,0,$out.Length);$file.Flush($true)}finally{$file.Dispose()}
ProtectFile $completed
Private $pending;[AglitEmployeeRestorePathLease]::RemovePending($pending,$pendingBytes);[Console]::Write([Text.Encoding]::UTF8.GetString($out))
}finally{foreach($handle in $toolHandles){$handle.Dispose()}}
`;
module.exports={contract,parseManagedWindowsEmployeeRestoreSelector,parseManagedWindowsDesktopReleaseChannel,parseManagedWindowsEmployeeRestorePlan,parseManagedWindowsEmployeeRestoreTools,parseManagedWindowsEmployeeRestoreResult,managedWindowsEmployeeWorkerFiles:workerFiles,managedWindowsEmployeeNodePath:nodePath,managedWindowsEmployeeRelativePath:relative,managedWindowsEmployeeGuestRestoreProgram};
