#!/usr/bin/env node
'use strict';
// Required public-release checks. No installer, rollout engine, approval or identity grants.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {parseReceipt,publicReleaseUrl,fields}=require('./github-package-contract.cjs');
const {computeBuildIdentity}=require('../../packages/desktop-app/scripts/utils/build-info-fingerprint.js');
const root=path.resolve(__dirname,'../..');
const need=(value,message)=>{if(!value)throw Error(message);};
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
const managedMacSuite='managed-mac-native-tools-v2';
const managedMacChecks=Object.freeze(['computer-inventory','file-write','file-edit','file-readback','browser-control','browser-capture','download','terminal']);
function completeManagedMacProof(value){
 return value?.kind==='aglit-public-release-tools-v2'&&value.suite===managedMacSuite&&value.state==='completed'&&value.sessionExecution==='not-dispatched'&&value.taskCompletion?.state==='completed'&&value.cleanup?.state==='completed'&&Array.isArray(value.executions)&&value.executions.some(execution=>execution.id===value.taskCompletion.executionId&&execution.tool==='p1_task'&&execution.action==='update'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.proofSha256)&&value.executions.some(execution=>execution.id===value.taskCompletion.readbackExecutionId&&execution.tool==='p1_task'&&execution.action==='get'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.readbackProofSha256)&&
  JSON.stringify(Object.keys(value.checks??{}).sort())===JSON.stringify([...managedMacChecks].sort())&&new Set(managedMacChecks.map(name=>value.checks[name]?.executionId)).size===managedMacChecks.length&&managedMacChecks.every(name=>{const check=value.checks[name];return check&&/^[a-f0-9]{64}$/.test(check.proofSha256)&&value.executions?.some(execution=>execution.id===check.executionId&&execution.state==='completed'&&execution.proofSha256===check.proofSha256);});
}
const cohorts={canary:{mac:['Agle','Mike','Miki'],win:['Eglit']},stable:{mac:['Milly','Brian'],win:['Iris']}};
function selection(packageName,channel,built,registry){
 need(['desktop-app','host-app'].includes(packageName)&&['canary','stable'].includes(channel),'Exact package and release channel required');
 need(built&&['mac','win'].includes(built.platform)&&/^[a-f0-9]{40}$/.test(built.source)&&/^\d+\.\d+\.\d+$/.test(built.version)&&Array.isArray(built.assets)&&built.assets.length===3,'Saved native package build receipt required');
 return cohorts[channel][built.platform].map(name=>{
  const matches=registry.filter(d=>d.deviceName===name&&d.platform===built.platform&&d.rolloutEnabled===true&&d.runtimeTarget!=='host');
  need(matches.length===1&&/^[a-f0-9]{16}$/.test(matches[0].deviceId)&&/^[a-f0-9]{64}$/.test(matches[0].deviceIdentity?.publicKeyFingerprint),'Original enabled cohort member missing: '+name);
  return matches[0];
 });
}
function admitPublic(packageName,built,value){
 const receipt=parseReceipt(value);
 need(receipt.package===packageName&&receipt.platform===built.platform&&receipt.sourceCommit===built.source&&receipt.version===built.version,'Published package source/version/platform differs from saved build');
 need(JSON.stringify(receipt.assets.map(({name,size,sha256})=>({name,size,sha256})))===JSON.stringify(built.assets),'Published package bytes differ from saved build');
 return receipt;
}
function readPublicMacZip(built,receipt,packageName,reader){
 need(receipt.package===packageName&&receipt.platform==='mac'&&typeof built.directory==='string'&&path.isAbsolute(built.directory),'Actual public Mac package artifact required');
 const asset=receipt.assets.find(row=>row.name.endsWith('.zip'));
 need(asset&&built.assets.some(row=>row.name===asset.name&&row.size===asset.size&&row.sha256===asset.sha256),'Exact inspected public ZIP required');
 need(['read-public-release-build-info.py','read-public-release-host-info.py'].includes(reader),'Fixed public ZIP reader required');
 const file=path.join(built.directory,asset.name),stat=fs.lstatSync(file);
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':');
 need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size===asset.size&&stat.size>0&&stat.size<=8*1024**3&&fs.realpathSync(file)===file,'Original regular public ZIP required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 try{
  need(stamp(fs.fstatSync(fd))===stamp(stat),'Public ZIP changed before inspection');
  const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(128*1024);let total=0,count;
  while((count=fs.readSync(fd,buffer,0,buffer.length,null))){total+=count;need(total<=asset.size,'Public ZIP grew');hash.update(buffer.subarray(0,count));}
  need(total===asset.size&&hash.digest('hex')===asset.sha256,'Public ZIP bytes differ from inspected receipt');
  // The fixed reader inherits this same held occurrence; no artifact path, code,
  // installed metadata or caller-asserted fingerprint supplies the build identity.
  const bytes=execFileSync('python3',['-I','-B',path.join(__dirname,reader)],{stdio:['ignore','pipe','pipe',fd],timeout:120000,maxBuffer:1024*1024});
  need(stamp(fs.fstatSync(fd))===stamp(stat)&&stamp(fs.lstatSync(file))===stamp(stat)&&fs.realpathSync(file)===file,'Public ZIP changed during identity inspection');
  return {asset,bytes};
 }finally{fs.closeSync(fd);}
}
function publicBuildIdentity(built,receipt){
 const {asset,bytes}=readPublicMacZip(built,receipt,'desktop-app','read-public-release-build-info.py');
  const info=JSON.parse(bytes.toString('utf8')),seen=new Set();
  need(info.gitCommit===receipt.sourceCommit&&info.version===receipt.version&&info.dirty===false&&/^[a-f0-9]{64}$/.test(info.fingerprint)&&Array.isArray(info.files)&&info.files.length>0&&info.files.length<=50000,'Actual public source/version/build manifest differs');
  for(const row of info.files){need(row&&typeof row.path==='string'&&row.path.length>0&&row.path.length<=2048&&!seen.has(row.path)&&/^[a-f0-9]{64}$/.test(row.sha256)&&Number.isSafeInteger(row.bytes)&&row.bytes>=0,'Actual public runtime file identity required');seen.add(row.path);}
  need(computeBuildIdentity(info).fingerprint===info.fingerprint&&info.buildId===info.fingerprint.slice(0,12),'Public build manifest identity differs');
  return Object.freeze({zipName:asset.name,zipBytes:asset.size,zipSha256:asset.sha256,buildInfoSha256:digest(bytes),buildFingerprint:info.fingerprint});
}
function publicMacHostIdentity(built,receipt){
 const {asset,bytes}=readPublicMacZip(built,receipt,'host-app','read-public-release-host-info.py'),info=JSON.parse(bytes.toString('utf8'));
 need(fields(info.entry,require('./customer-controller-entry.schema.json'))&&info.entry.sourceCommit===receipt.sourceCommit&&info.entry.version===receipt.version&&info.version===receipt.version&&['ai.aglit.desktop','ai.aglit.customer-host'].includes(info.bundleId),'Exact public signed Host source/version required');
 const expected=['Contents/MacOS/Aglit AI','Contents/Resources/app.asar','Contents/Resources/customer-host-entry.json','Contents/Info.plist','Contents/_CodeSignature/CodeResources'];
 need(Array.isArray(info.files)&&info.files.length===5&&JSON.stringify(info.files.map(row=>row.path))===JSON.stringify(expected)&&info.files.every(row=>Object.keys(row).sort().join(',')==='bytes,path,sha256'&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=1024**3&&/^[a-f0-9]{64}$/.test(row.sha256)),'Exact public Host byte manifest required');
 return Object.freeze({kind:'aglit-public-mac-host-build-v1',sourceCommit:receipt.sourceCommit,version:receipt.version,bundleId:info.bundleId,files:info.files,zipName:asset.name,zipBytes:asset.size,zipSha256:asset.sha256});
}
function macPhysicalHostCommand(device,connection,publicHost){
 need(connection&&connection.physicalHost===(device.rolloutHostDns||device.dns)&&typeof connection.physicalHostSshUser==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(connection.physicalHostSshUser)&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(connection.physicalHost),'Explicit original physical Mac SSH binding required');
 need(typeof device.vmName==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(device.vmName)&&!['.','..'].includes(device.vmName),'Original registered Mac VM required');
 const source=fs.readFileSync(path.join(__dirname,'read-original-mac-host-release.py'),'utf8');
 const data=Buffer.from(JSON.stringify({deviceId:device.deviceId,fingerprint:device.deviceIdentity.publicKeyFingerprint,vmName:device.vmName,publicHost})).toString('base64');
 // Managed physical hosts already carry user-space Python. Calling Apple's
 // stub first opens a developer-tools installer on hosts without Command Line Tools.
 const python='if [ -x "$HOME/.local/bin/python3" ]; then aglit_python="$HOME/.local/bin/python3"; '+
  'elif [ -x /usr/bin/python3 ] && /usr/bin/xcode-select -p >/dev/null 2>&1; then aglit_python=/usr/bin/python3; '+
  'else printf "%s\\n" "Existing native Python unavailable" >&2; exit 1; fi; exec "$aglit_python" -I -B -c ';
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,python+quote(source)+' '+quote(data)];
}
function readMacPhysicalHost(device,connection,publicHost){
 let result;try{result=JSON.parse(execFileSync('ssh',macPhysicalHostCommand(device,connection,publicHost),{encoding:'utf8',timeout:180000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}catch{throw Error('Required '+device.deviceName+' original physical Mac Host proof failed/unavailable; preserve its native owner');}const identity=result.identity;
 need(identity?.kind==='aglit-original-mac-host-release-v1'&&identity.uid>0&&identity.pid>1&&identity.deviceId===device.deviceId&&identity.deviceFingerprint===device.deviceIdentity.publicKeyFingerprint&&identity.sourceCommit===publicHost.sourceCommit&&identity.version===publicHost.version&&/^[a-f0-9]{64}$/.test(identity.birthDigest)&&Number.isSafeInteger(result.observedAt),'Actual original physical Mac Host proof differs');
 need(publicHost.files.every(row=>identity.files?.[row.path]===row.sha256),'Actual physical Host differs from the inspected public ZIP');return result;
}

async function waitMacPhysicalHost(device,connection,publicHost){
 macPhysicalHostCommand(device,connection,publicHost); // Invalid original transport fails before waiting.
 const deadline=Date.now()+10*60000;
 while(true){
  try{return readMacPhysicalHost(device,connection,publicHost);}
  catch(error){if(Date.now()>=deadline)throw error;}
  // Publication precedes the client's five-minute poll. A failed observation
  // never counts as adoption; only a complete exact public-byte proof returns.
  await new Promise(resolve=>setTimeout(resolve,15000));
 }
}

function verificationConfigFile(env=process.env,home=require('node:os').homedir()){
 const file=env.AGLIT_PACKAGE_VERIFICATION_CONFIG??env.AGLIT_PIPELINE_RUNNER_CONFIG??path.join(home,'.aglit-ai','package-cd','verification.json');
 need(typeof file==='string'&&path.isAbsolute(file),'Absolute private operator connection config required');return file;
}
function privateJson(file){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=1048576&&fs.realpathSync(file)===path.resolve(file),'Bounded original operator file required');
 if(process.platform!=='win32')need(s.uid===process.getuid()&&!(s.mode&0o077),'Private original operator file required');
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode].join(':');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 try{need(stamp(fs.fstatSync(fd))===stamp(s),'Operator file changed before read');const bytes=fs.readFileSync(fd);need(bytes.length===s.size&&stamp(fs.fstatSync(fd))===stamp(s)&&stamp(fs.lstatSync(file))===stamp(s)&&fs.realpathSync(file)===path.resolve(file),'Operator file changed during read');return JSON.parse(bytes.toString('utf8'));}finally{fs.closeSync(fd);}
}
function guestCommand(device,connection,program){
 need(connection&&connection.physicalHost===(device.rolloutHostDns||device.dns),'Original physical host binding required: '+device.deviceName);
 need(typeof connection.nodeExecutable==='string'&&/^\/[A-Za-z0-9/._ -]+$/.test(connection.nodeExecutable),'Existing guest Node executable required');
 const user=value=>typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(value);
 const host=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(value);
 let command='env ELECTRON_RUN_AS_NODE=1 '+quote(connection.nodeExecutable)+' -e '+quote('eval(Buffer.from('+JSON.stringify(Buffer.from(program).toString('base64'))+',"base64").toString())');
 let destination;
 if(connection.transport==='tart'){
  need(connection.vmName===device.vmName&&/^[A-Za-z0-9._-]{1,128}$/.test(connection.vmName),'Original registered Tart VM required');
  const physicalUser=connection.physicalHostSshUser??connection.sshUser;
  need(user(physicalUser)&&host(connection.physicalHost),'Explicit original physical-host SSH user required');
  // Resolve only this registered VM on its original physical host. Never boot it.
  const code="import ipaddress,shutil,subprocess,sys\ntart=shutil.which('tart')\nif not tart: raise SystemExit('Registered Tart executable unavailable')\nr=subprocess.run([tart,'ip',sys.argv[1]],capture_output=True,text=True,timeout=8,check=True)\na=ipaddress.ip_address(r.stdout.strip())\nif a.version!=4 or not a.is_private: raise SystemExit('Registered guest address unavailable')\nraise SystemExit(subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',sys.argv[2]+'@'+str(a),'/bin/sh -lc '+sys.argv[3]],timeout=1080).returncode)";
  need(user(connection.guestSshUser??'admin'),'Existing guest SSH user required');
  command='PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" python3 -c '+quote(code)+' '+quote(connection.vmName)+' '+quote(connection.guestSshUser??'admin')+' '+quote(quote(command));
  destination=physicalUser+'@'+connection.physicalHost;
 }else{
  need(['ssh','local'].includes(connection.transport)&&connection.guestDns===device.dns&&host(connection.guestDns)&&user(connection.sshUser),'Existing registered guest SSH connection required');
  destination=connection.sshUser+'@'+connection.guestDns;
 }
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',destination,command];
}
// Fixed installed Host handoff on the original registered physical Windows
// host. The signed/accepted-unsigned Host owns DPAPI/VBox/provider authority;
// SSH or the original local OS session carries only the same closed selector.
function windowsHostCommand(device,connection,selector){
 const local=connection?.transport==='windows-host-local';
 need(connection&&(local||connection.transport==='windows-host')&&connection.physicalHost===(device.rolloutHostDns||device.dns)&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(connection.physicalHost)&&typeof connection.physicalHostSshUser==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(connection.physicalHostSshUser),'Existing original Windows physical-host binding required');
 if(local)need(process.platform==='win32'&&fields(connection,require('./package-windows-local-host-verification.schema.json')),'Closed original local Windows connection required');
 const encoded=Buffer.from(JSON.stringify(selector)).toString('base64url');
 const source=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
__LOCAL_GUARD__
$exe=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Aglit AI\Aglit AI.exe'
$i=Get-Item -LiteralPath $exe -Force;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Installed native Host required'}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$exe;$start.Arguments='--aglit-public-release-check=__SELECTOR__';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Threading.Tasks;
public static class AglitReleaseClientOutput { public static async Task<string> Read(StreamReader source,int maximum){var result=new StringBuilder();var buffer=new char[4096];int count;while((count=await source.ReadAsync(buffer,0,buffer.Length))>0){if(result.Length+count>maximum)throw new InvalidOperationException("Bounded release result required");result.Append(buffer,0,count);}return result.ToString();}}
'@
$p=[Diagnostics.Process]::new();$p.StartInfo=$start
try{if(!$p.Start()){throw 'Actual release client required'};$output=[AglitReleaseClientOutput]::Read($p.StandardOutput,1048576);$errors=[AglitReleaseClientOutput]::Read($p.StandardError,1024)
if(!$p.WaitForExit(780000)){throw 'Original release client unresolved; preserve its owner and intent'}
if($p.ExitCode -ne 0-or !$output.Wait(2000)-or !$errors.Wait(2000)-or $errors.Result.Length -gt 0){throw 'Original native verification unavailable'}
[Console]::Write($output.Result)
}finally{if($p.HasExited){$p.Dispose()}}
`.replace('__SELECTOR__',encoded).replace('__LOCAL_GUARD__',local?String.raw`$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($identity.User.Value -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or ($identity.Name.Split('\')[-1]) -ine '${connection.physicalHostSshUser}'){throw 'Original local runtime account required'}
$local=@(Get-NetIPAddress -ErrorAction Stop|ForEach-Object {$_.IPAddress})
$assigned=@([Net.Dns]::GetHostAddresses('${connection.physicalHost}')|ForEach-Object {$_.IPAddressToString})
if(!@($assigned|Where-Object {$local -contains $_}).Count){throw 'Original registered physical Windows host required'}
`:'');
 if(local)return ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')];
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(source,'utf16le').toString('base64')];
}
function windowsHostInvocation(device,connection,selector){
 const args=windowsHostCommand(device,connection,selector);
 if(connection.transport!=='windows-host-local')return {file:'ssh',args};
 const systemRoot=process.env.SystemRoot;
 need(typeof systemRoot==='string'&&/^[A-Za-z]:\\[^\r\n\x00]+$/.test(systemRoot),'Native Windows system directory required');
 return {file:path.win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),args};
}
// Runs only inside the original managed Mac. Private SDK credentials never leave it.
async function verifyManagedMac(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process'),http=require('node:http');
 const need=(value,message)=>{if(!value)throw Error(message);};
 const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
 need(process.platform==='darwin'&&['desktop-app','host-app'].includes(input.package),'Supported managed Mac Desktop runtime required');
 let deadline;const profile=path.join(os.homedir(),'Library/Application Support/Aglit AI'),ipc=path.join(profile,'ipc');
 function privatePath(file,directory=false){const s=fs.lstatSync(file);need((directory?s.isDirectory():s.isFile())&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o077)&&fs.realpathSync(file)===file,'Original private SDK custody required');return s;}
 privatePath(ipc,true);
 function read(file,limit=1048576,privateMode=true){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&(!privateMode||!(s.mode&0o077))&&s.size>0&&s.size<=limit&&fs.realpathSync(file)===file,'Original bounded proof file required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const a=fs.fstatSync(fd);need(a.ino===s.ino&&a.dev===s.dev,'Proof file changed');const bytes=fs.readFileSync(fd),b=fs.fstatSync(fd),c=fs.lstatSync(file);need([a.ino,a.dev,a.size,a.mtimeMs,a.ctimeMs].join(':')===[b.ino,b.dev,b.size,b.mtimeMs,b.ctimeMs].join(':')&&c.ino===a.ino&&c.dev===a.dev,'Proof file changed');return bytes;}finally{fs.closeSync(fd);}
 }
 const fingerprint=hash(crypto.createPublicKey(read(path.join(profile,'app-rsa-key.pem'),65536)).export({type:'spki',format:'der'}));
 need(fingerprint===input.fingerprint,'Original enrolled device fingerprint differs');
 const sdkFile=path.join(ipc,'sdk-ipc.json'),sdkBytes=read(sdkFile,16384),sdk=JSON.parse(sdkBytes),origin=new URL(sdk.httpBaseUrl);
 need(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&!origin.username&&!origin.password&&!origin.search&&!origin.hash&&typeof sdk.token==='string'&&sdk.token.length>0&&sdk.token.length<=8192,'Existing loopback SDK required');
 function custody(){need(read(sdkFile,16384).equals(sdkBytes),'Original SDK custody changed');}
 async function request(route,body,base=origin,timeoutMs=30000){
  custody();const response=await fetch(new URL(route,base),{method:body===undefined?'GET':'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=2*1024**2,'Bounded SDK response required');chunks.push(Buffer.from(chunk));}custody();need(response.ok,'Supported SDK request denied ('+response.status+'); inspect original verification');return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }
 let generation;
 async function live(){
  const status=await request('/__aglit/deploy/status'),s=status.supervisor,g=s?.generations?.[s.activeGenerationId];
  need(status.success===true&&g&&g.status==='ready'&&Number.isSafeInteger(g.pid)&&g.pid>1&&Number.isSafeInteger(g.mainPort)&&g.mainPort>0&&g.mainPort<=65535,'Active original serving generation required');
  const inventory=await request('/__aglit/deploy/inventory'),row=inventory.generations?.find(v=>v.id===g.id);
  need(inventory.deviceId===input.deviceId&&inventory.activeGenerationId===g.id&&row?.live===true&&row.pid===g.pid&&/^[a-f0-9]{40}$/.test(row.gitCommit),'Original active device runtime differs');
  const sockets=cp.execFileSync('/usr/sbin/lsof',['-n','-P','-a','-p',String(g.pid),'-iTCP:'+g.mainPort,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000,maxBuffer:65536});
  need(sockets.split('\n').includes('p'+g.pid),'Active SDK runtime port owner differs');
  const health=await request('/health',undefined,new URL('http://127.0.0.1:'+g.mainPort)),b=health.buildInfo;
  need(health.status==='ok'&&health.generationId===g.id&&b?.gitCommit===row.gitCommit&&b.dirty===false&&/^[a-f0-9]{64}$/.test(b.fingerprint),'Actual serving build identity differs');
  const value={generationId:g.id,pid:g.pid,mainPort:g.mainPort,sourceCommit:b.gitCommit,version:b.version??null,buildFingerprint:b.fingerprint};
  if(input.package==='desktop-app'&&value.sourceCommit===input.source&&value.version===input.version)need(value.buildFingerprint===input.publicBuild.buildFingerprint,'Serving runtime differs from the actual inspected public build');
  if(generation)need(JSON.stringify(value)===JSON.stringify(generation),'Serving runtime changed during verification');return value;
 }
 // Public clients poll every five minutes. Only healthy original old runtimes
 // may wait; identity, authority and process mismatches fail immediately.
 const adoptionDeadline=Date.now()+10*60000;
 while(true){const observed=await live();if(input.package==='host-app'||observed.sourceCommit===input.source&&observed.version===input.version){generation=observed;break;}need(Date.now()<adoptionDeadline,'Expected public release was not adopted within ten minutes');await new Promise(resolve=>setTimeout(resolve,15000));}
 deadline=Date.now()+4*60000;
 const suite='managed-mac-native-tools-v2',checkNames=['computer-inventory','file-write','file-edit','file-readback','browser-control','browser-capture','download','terminal'];
 const complete=value=>value?.kind==='aglit-public-release-tools-v2'&&value.suite===suite&&value.state==='completed'&&value.sessionExecution==='not-dispatched'&&value.taskCompletion?.state==='completed'&&value.cleanup?.state==='completed'&&Array.isArray(value.executions)&&value.executions.some(execution=>execution.id===value.taskCompletion.executionId&&execution.tool==='p1_task'&&execution.action==='update'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.proofSha256)&&value.executions.some(execution=>execution.id===value.taskCompletion.readbackExecutionId&&execution.tool==='p1_task'&&execution.action==='get'&&execution.state==='completed'&&/^[a-f0-9]{64}$/.test(execution.proofSha256)&&execution.proofSha256===value.taskCompletion.readbackProofSha256)&&JSON.stringify(Object.keys(value.checks??{}).sort())===JSON.stringify([...checkNames].sort())&&new Set(checkNames.map(name=>value.checks[name]?.executionId)).size===checkNames.length&&checkNames.every(name=>{const check=value.checks[name];return check&&/^[a-f0-9]{64}$/.test(check.proofSha256)&&value.executions?.some(execution=>execution.id===check.executionId&&execution.state==='completed'&&execution.proofSha256===check.proofSha256);});
 const directory=path.join(ipc,'public-release-verification');
 try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privatePath(directory,true);
 const identity=[input.package,input.channel,input.receiptSha256,input.deviceId,generation.generationId];
 const legacy=path.join(directory,hash(JSON.stringify(identity))+'.json');
 if(fs.existsSync(legacy))need(JSON.parse(read(legacy)).state==='completed','Original earlier verification is unresolved; preserve its session and inspect before a new suite');
 const file=path.join(directory,hash(JSON.stringify([...identity,suite]))+'.json');
 if(fs.existsSync(file)){
  const previous=JSON.parse(read(file));need(complete(previous)&&previous.receiptSha256===input.receiptSha256&&JSON.stringify(previous.publicBuild)===JSON.stringify(input.publicBuild)&&JSON.stringify(previous.runtime)===JSON.stringify(generation),'Original verification is unresolved; inspect its real session/executions, do not replay');
  return previous;
 }
 const attempt={kind:'aglit-public-release-tools-v2',suite,checks:{},cleanup:{state:'attention'},attemptId:crypto.randomUUID(),state:'attention',package:input.package,channel:input.channel,receiptSha256:input.receiptSha256,publicBuild:input.publicBuild,deviceId:input.deviceId,deviceFingerprint:fingerprint,runtime:generation,startedAt:Date.now(),agentId:null,sessionId:null,taskId:null,sessionExecution:'not-dispatched',executions:[]};
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 function save(){privatePath(file);const temp=file+'.'+crypto.randomUUID();const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);}
 const unpack=value=>{const r=value?.result??value;let result=r?._meta?.result??r?.structuredContent;try{result??=JSON.parse(r?.content?.find(c=>c.type==='text')?.text);}catch{}return{raw:r,result};};
 async function tool(name,args,cleanup=false){
  need(Date.now()<(cleanup?cleanupDeadline:deadline),'Verification window expired; inspect original attempt');
  const id=crypto.randomUUID(),arguments_={...args,x_aglit_ai_tool_reason:'Checking release tools',x_aglit_ai_risk_score:0};
  const body={jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:arguments_},_meta:{sessionId:attempt.sessionId,conversationSessionId:attempt.sessionId,requestedToolExecutionId:id,useDesktopApprovals:true}};
  const execution={id,tool:name,action:args.action,requestSha256:hash(JSON.stringify(body)),attemptedAt:Date.now(),state:'attention'};attempt.executions.push(execution);save();
  await request('/agents/'+encodeURIComponent(attempt.agentId)+'/tools/execute',body,origin,Math.max(1,Math.min(30000,(cleanup?cleanupDeadline:deadline)-Date.now())));
  // HTTP may acknowledge a deferred execution. Inspect only this exact real
  // canonical record until completion; never resend the mutation or trust 200.
  for(let probe=0;probe<30;probe++){
   need(Date.now()<(cleanup?cleanupDeadline:deadline),'Verification window expired; preserve exact execution');
   const candidates=[];
   for(const session of [path.join(profile,'agents',attempt.agentId,'sessions',attempt.sessionId),path.join(profile,'sessions',attempt.sessionId)]){
    const dir=path.join(session,'tool-use');if(!fs.existsSync(dir))continue;need(!fs.lstatSync(session).isSymbolicLink()&&!fs.lstatSync(dir).isSymbolicLink(),'Canonical tool proof directory required');
    const names=fs.readdirSync(dir);need(names.length<=20000,'Bounded tool proof directory required');for(const name of names)if(name.endsWith('_'+id+'.json'))candidates.push(path.join(dir,name));
   }
   need(candidates.length<=1,'Ambiguous real persisted tool execution: '+id);
   if(candidates.length){
    const bytes=read(candidates[0],2*1024**2,false),record=JSON.parse(bytes),m=record.metadata;
    const responseId=record.response?._meta?.executionId;
    need(record.deviceId===input.deviceId&&m?.agentId===attempt.agentId&&(m.toolExecutionId===id||responseId===id)&&(m.toolExecutionId===undefined||m.toolExecutionId===id)&&(responseId===undefined||responseId===id)&&(m.id===undefined||m.id===id)&&(m.sessionId===undefined||m.sessionId===attempt.sessionId)&&record.request?.toolName===name&&JSON.stringify(record.request.arguments)===JSON.stringify(arguments_)&&Date.parse(record.timestamp)>=execution.attemptedAt&&Date.parse(record.timestamp)<=Date.now()+5000,'Real tool execution identity differs: '+id);
    need(record.isError!==true&&record.response?.isError!==true&&!['pending','pending_approval','PENDING_APPROVAL','rejected'].includes(m.approvalStatus),'Tool failed or requires original approval; inspect '+id);
    if(m.isExecuting===false&&record.response){execution.state='completed';execution.proofSha256=hash(bytes);execution.completedAt=Date.now();save();return {...unpack(record.response),execution};}
   }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error('Exactly one completed real tool execution required; inspect '+id);
 }
 let cleanupDeadline=0,fixture,fixtureTimer,scope,scopeIdentity,browserStarted=false,browserTabKnown=false,computerStarted=false,terminalId;
 const ownedFiles=new Map();
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
 function holdOwned(file,expected){
  need(typeof file==='string'&&path.isAbsolute(file)&&file.length<=4096,'Native artifact path required');
  const original=fs.lstatSync(file);need(original.isFile()&&!original.isSymbolicLink()&&original.nlink===1&&original.uid===process.getuid()&&original.birthtimeMs>=attempt.startedAt-1000,'New owned release artifact required');
  const canonical=fs.realpathSync(file),fd=fs.openSync(canonical,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{need(stamp(fs.fstatSync(fd))===stamp(original),'Owned artifact occurrence changed');const bytes=Buffer.alloc(expected.length+1),count=fs.readSync(fd,bytes,0,bytes.length,0);need(count===expected.length&&bytes.subarray(0,count).equals(expected)&&stamp(fs.fstatSync(fd))===stamp(original)&&stamp(fs.lstatSync(file))===stamp(original),'Actual native artifact bytes differ');const old=ownedFiles.get(canonical);if(old)fs.closeSync(old.fd);ownedFiles.set(canonical,{fd,stamp:stamp(original)});return hash(expected);}catch(error){fs.closeSync(fd);throw error;}
 }
 function checked(name,response,details={}){attempt.checks[name]={executionId:response.execution.id,proofSha256:response.execution.proofSha256,...details};save();}
 async function schema(name,action){const response=await tool('p1_system',{action:'view_action_input_schema',tool_name:name,tool_action:action});need(response.raw?.content?.some(c=>c.type==='text'&&typeof c.text==='string'&&c.text.length>20),'Actual '+name+' action schema unavailable');}
 async function browserValue(code,title,cleanup=false){
  const prefix='aglit-release:'+attempt.attemptId+':'+crypto.randomUUID()+':';
  const response=await tool('p1_codex_browser',{action:'execute',code:'{ '+code+' nodeRepl.write('+JSON.stringify(prefix)+'+JSON.stringify(value)); }',title},cleanup);
  need(response.result?.success===true,'Native browser action failed');
  const blocks=(response.raw?.content??[]).filter(c=>c.type==='text'&&typeof c.text==='string'&&c.text.startsWith(prefix));need(blocks.length===1,'Exactly one native browser completion required; do not replay');
  return {...response,value:JSON.parse(blocks[0].text.slice(prefix.length).split(/\r?\n/,1)[0])};
 }
 try{
 const agents=await request('/agents'),list=Array.isArray(agents)?agents:agents.agents;
 need(Array.isArray(list)&&list.length===1&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(list[0].id),'One actual authorized agent required');attempt.agentId=list[0].id;save();
 // The server assigns the new canonical session ID and persists its device owner.
 const created=await request('/chats/init',{agentId:attempt.agentId,context:'public-release-verification',remotelyInitiated:true,focus:false});
 need(created.success===true&&created.agentId===attempt.agentId&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(created.sessionId),'Actual new canonical verification chat required');attempt.sessionId=created.sessionId;save();
 const title=await tool('p1_system',{action:'set_chat_title',title:'Verify public release tools',createTask:true});
 need(title.result?.success===true&&typeof title.result.taskId==='string','Actual linked verification task required');attempt.taskId=title.result.taskId;save();
 const task=await tool('p1_task',{action:'get',taskId:attempt.taskId});
 need(task.result?.success===true&&task.result.task?.id===attempt.taskId&&task.result.task.chatTarget?.deviceId===input.deviceId&&task.result.task.chatTarget?.agentId===attempt.agentId&&task.result.task.chatTarget?.sessionId===attempt.sessionId&&!['paused','completed','failed','cancelled'].includes(task.result.task.status)&&!task.result.task.pauseUntil,'Actual linked task/device/chat differs');
 const nativeSchema=await tool('p1_system',{action:'view_action_input_schema',tool_name:'p1_codex_computer',tool_action:'execute'});
 need(nativeSchema.raw?.content?.some(c=>c.type==='text'&&typeof c.text==='string'&&c.text.length>20),'Actual native computer action schema unavailable');
 computerStarted=true;
 const computer=await tool('p1_codex_computer',{action:'execute',code:'await cua.getState();',title:'Inspect native computer availability'});
 need(computer.result?.success===true,'Native computer transport failed');
 const inventories=[];
 for(const block of computer.raw?.content??[]){
  if(block.type!=='text'||typeof block.text!=='string'||block.text.length>2*1024**2)continue;
  let state;try{state=JSON.parse(block.text);}catch{continue;}
  if(!state||Object.keys(state).sort().join(',')!=='apps,browsers')continue;
  need(Array.isArray(state.apps)&&state.apps.length>0&&state.apps.length<=4096&&Array.isArray(state.browsers)&&state.browsers.length<=128,'Bounded actual native inventory required');
  need(state.apps.every(app=>app&&Object.keys(app).sort().join(',')==='displayName,id,isRunning'&&typeof app.id==='string'&&app.id.length>0&&app.id.length<=2048&&typeof app.displayName==='string'&&app.displayName.length>0&&app.displayName.length<=512&&typeof app.isRunning==='boolean')&&state.apps.some(app=>app.isRunning)&&new Set(state.apps.map(app=>app.id)).size===state.apps.length,'Actual running native app inventory required');
  inventories.push(hash(block.text));
 }
 need(inventories.length===1,'Actual native inventory JSON required; API documentation is not inventory');attempt.computerInventorySha256=inventories[0];checked('computer-inventory',computer,{inventorySha256:inventories[0]});
 await schema('p1_terminal','open');
 terminalId='aglit-release-'+attempt.attemptId;
 const opened=await tool('p1_terminal',{action:'open',windowId:terminalId,name:'Public release verification'});
 need(opened.result?.windowId===terminalId,'Owned native terminal was not opened');
 // Terminal history can create an ownerless global shell beside the actual
 // transcript. Fresh scoped chats always use the deterministic agent path.
 const session=path.join(profile,'agents',attempt.agentId,'sessions',attempt.sessionId),sessionStat=fs.lstatSync(session);need(sessionStat.isDirectory()&&!sessionStat.isSymbolicLink()&&sessionStat.uid===process.getuid()&&fs.realpathSync(session)===session,'Original canonical session custody required');
 const artifacts=path.join(session,'artifacts');try{fs.mkdirSync(artifacts,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const artifactStat=fs.lstatSync(artifacts);need(artifactStat.isDirectory()&&!artifactStat.isSymbolicLink()&&artifactStat.uid===process.getuid()&&fs.realpathSync(artifacts)===artifacts,'Canonical session artifact directory required');
 scope=path.join(artifacts,'public-release-'+attempt.attemptId);fs.mkdirSync(scope,{mode:0o700});privatePath(scope,true);scopeIdentity=fs.lstatSync(scope);
 attempt.artifactScope=scope;save();
 const note=path.join(scope,'release-note.txt'),before='AGLIT_FILE_'+attempt.attemptId+'_created\n',after='AGLIT_FILE_'+attempt.attemptId+'_edited\n';
 await schema('p1_file','write');
 const written=await tool('p1_file',{action:'write',file_path:note,content:before});
 need(written.raw?._meta?.filePath===note&&written.raw?._meta?.sessionId===attempt.sessionId&&written.raw?._meta?.windowId===terminalId,'Actual file write scope differs');checked('file-write',written,{sha256:holdOwned(note,Buffer.from(before))});
 await schema('p1_file','update');
 const edited=await tool('p1_file',{action:'update',file_path:note,old_string:before.trim(),new_string:after.trim(),expected_replacements:1,expected_current_sha256:hash(before),open_in_ide:false});
 need(edited.raw?._meta?.filePath===note&&edited.raw?._meta?.sessionId===attempt.sessionId&&edited.raw?._meta?.windowId===terminalId,'Actual file edit scope differs');checked('file-edit',edited,{sha256:holdOwned(note,Buffer.from(after))});
 await schema('p1_file','view');
 const viewed=await tool('p1_file',{action:'view',file_path:note,max_lines:10,open_in_ide:false}),inspection=viewed.raw?._meta?.inspectionReceipt;
 need(inspection?.version===1&&inspection.toolExecutionId===viewed.execution.id&&inspection.sessionId===attempt.sessionId&&inspection.originalFilePath===note&&inspection.originalSha256===hash(after)&&inspection.originalBytes===Buffer.byteLength(after)&&inspection.delivery==='text'&&viewed.raw?._meta?.continuation?.isPartial===false&&viewed.raw?.content?.some(c=>c.type==='text'&&c.text.includes(after.trim())),'Backend file inspection did not prove actual edited bytes');checked('file-readback',viewed,{sha256:inspection.originalSha256});
 const nonce=attempt.attemptId,download=Buffer.from('AGLIT_DOWNLOAD_'+nonce+'\n'),basePath='/'+nonce,downloadPath=basePath+'/release-download.txt';
 const html='<!doctype html><meta charset="utf-8"><title>Aglit release verification</title><h1>Aglit release verification</h1><label for="release-note">Release note</label><input id="release-note"><button id="apply-note">Apply check</button><p><output id="result">Waiting for check</output></p><a id="download" href="'+downloadPath+'" download="aglit-release-'+nonce+'.txt">Download check file</a><script nonce="'+nonce+'">document.getElementById("apply-note").addEventListener("click",()=>{document.getElementById("result").textContent=document.getElementById("release-note").value;});</script>';
 let fixtureOrigin;
 fixture=http.createServer((request,response)=>{
  if(!fixtureOrigin||request.method!=='GET'||request.headers.host!==new URL(fixtureOrigin).host||![basePath,downloadPath].includes(request.url)){response.writeHead(404);response.end();return;}
  response.setHeader('Cache-Control','no-store');response.setHeader('X-Content-Type-Options','nosniff');
  if(request.url===downloadPath){response.setHeader('Content-Type','text/plain');response.setHeader('Content-Disposition','attachment; filename="aglit-release-'+nonce+'.txt"');response.end(download);return;}
  response.setHeader('Content-Type','text/html; charset=utf-8');response.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; base-uri 'none'; frame-ancestors 'none'");response.end(html);
 });
 fixture.requestTimeout=5000;fixture.headersTimeout=5000;fixture.keepAliveTimeout=500;
 await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(0,'127.0.0.1',resolve);});fixtureOrigin='http://127.0.0.1:'+fixture.address().port;
 fixtureTimer=setTimeout(()=>{fixture.closeAllConnections();fixture.close();},Math.max(1,deadline-Date.now()));fixtureTimer.unref();
 await schema('p1_codex_browser','execute');browserStarted=true;
 const browser=await tool('p1_codex_browser',{action:'execute',code:'var aglitReleaseBrowser = await cua.getBrowser({id:"chrome"});',title:'Read installed native browser API'});
 need(browser.result?.success===true&&browser.raw?.content?.some(c=>c.type==='text'&&c.text.includes('createBrowserTab')),'Actual native browser API documentation unavailable');
 const tab=await tool('p1_codex_browser',{action:'execute',code:'var aglitReleaseTab = await cua.createBrowserTab("chrome",'+JSON.stringify(fixtureOrigin+basePath)+',{sessionName:'+JSON.stringify('🔎 '+attempt.taskId+' · Release sanity')+'});',title:'Open owned release verification tab'});
 need(tab.result?.success===true,'Native release tab creation failed');browserTabKnown=true;
 need(tab.raw?.content?.some(c=>c.type==='text'&&c.text.includes('playwright')&&c.text.includes('downloadMedia')),'Native browser control/download API documentation unavailable');
 const observed=await browserValue('const value = {tabId:aglitReleaseTab.id,...await aglitReleaseTab.playwright.evaluate(() => ({url:location.href,title:document.title,input:document.querySelector("#release-note")?.tagName,button:document.querySelector("#apply-note")?.textContent,download:document.querySelector("#download")?.href}))};','Inspect owned rendered release controls');
 need(typeof observed.value.tabId==='string'&&observed.value.tabId.length>0&&observed.value.url===fixtureOrigin+basePath&&observed.value.title==='Aglit release verification'&&observed.value.input==='INPUT'&&observed.value.button==='Apply check'&&observed.value.download===fixtureOrigin+downloadPath,'Actual owned browser controls differ');attempt.browserTabId=observed.value.tabId;save();
 const browserMarker='AGLIT_BROWSER_'+nonce;
 const controlled=await browserValue('await aglitReleaseTab.playwright.locator("#release-note").fill('+JSON.stringify(browserMarker)+',{}); await aglitReleaseTab.playwright.locator("#apply-note").click({}); const value = {tabId:aglitReleaseTab.id,...await aglitReleaseTab.playwright.evaluate(() => ({url:location.href,input:document.querySelector("#release-note").value,result:document.querySelector("#result").textContent}))};','Fill and apply release verification control');
 need(controlled.value.tabId===attempt.browserTabId&&controlled.value.url===fixtureOrigin+basePath&&controlled.value.input===browserMarker&&controlled.value.result===browserMarker,'Native browser fill/click outcome differs');checked('browser-control',controlled,{tabId:attempt.browserTabId,resultSha256:hash(browserMarker)});
 await schema('p1_codex_browser','capture');
 const captured=await tool('p1_codex_browser',{action:'capture',target_variable:'aglitReleaseTab'}),imageUri=captured.result?.imageAssetUri;
 need(captured.result?.success===true&&captured.result?.tabId===attempt.browserTabId&&captured.result?.streamId===attempt.browserTabId&&typeof imageUri==='string','Original owned browser screenshot binding unavailable');
 // Canonical audit storage strips inline base64. Read only the backend-retained
 // original image in this exact native capture's agent/session/tab directory.
 const imagePrefix='/session-assets/'+encodeURIComponent(attempt.agentId)+'/'+encodeURIComponent(attempt.sessionId)+'/native-control/browser/'+encodeURIComponent(attempt.browserTabId)+'/';
 need(imageUri.startsWith(imagePrefix)&&/^[a-f0-9]{64}\.(png|jpg)$/.test(imageUri.slice(imagePrefix.length)),'Canonical owned capture artifact required');
 const imageDirectory=path.join(session,'native-control','browser',attempt.browserTabId);
 for(const directory of [path.join(session,'native-control'),path.join(session,'native-control','browser'),imageDirectory])privatePath(directory,true);
 const imageFile=path.join(imageDirectory,imageUri.slice(imagePrefix.length)),imageBefore=fs.lstatSync(imageFile);
 need(imageBefore.nlink===1&&imageBefore.birthtimeMs>=captured.execution.attemptedAt-1000&&imageBefore.mtimeMs<=captured.execution.completedAt+5000,'Original fresh native capture occurrence required');
 const imageBytes=read(imageFile,10*1024**2);
 need(stamp(fs.lstatSync(imageFile))===stamp(imageBefore)&&(imageFile.endsWith('.png')?imageBytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):imageBytes[0]===255&&imageBytes[1]===216&&imageBytes[2]===255&&imageBytes[imageBytes.length-2]===255&&imageBytes[imageBytes.length-1]===217),'Actual retained native screenshot bytes differ');
 for(const directory of [path.join(session,'native-control'),path.join(session,'native-control','browser'),imageDirectory])privatePath(directory,true);
 checked('browser-capture',captured,{tabId:attempt.browserTabId,imageSha256:hash(imageBytes),imageBytes:imageBytes.length,imageAssetUri:imageUri});
 const downloaded=await browserValue('const savedPath = await aglitReleaseTab.playwright.locator("#download").downloadMedia({timeoutMs:15000}); const value = {tabId:aglitReleaseTab.id,savedPath};','Download owned release check file');
 need(downloaded.value.tabId===attempt.browserTabId,'Native download tab differs');checked('download',downloaded,{sha256:holdOwned(downloaded.value.savedPath,download),bytes:download.length,path:downloaded.value.savedPath});
 await schema('p1_terminal','type');
 const shellQuote=value=>"'"+value.replace(/'/g,"'\\''")+"'",marker='AGLIT_RELEASE_'+hash(JSON.stringify([input.source,input.version,nonce])).slice(0,32);
 const command="cat "+shellQuote(note)+"; test \"$(cat "+shellQuote(note)+")\" = "+shellQuote(after.trim())+"; aglit_status=$?; printf '%s\\n' "+shellQuote(marker)+"; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\"";
 const typed=await tool('p1_terminal',{action:'type',windowId:terminalId,text:command,submit_command:true});need(typed.result?.windowId===terminalId,'Owned native terminal input scope differs');
 let verified;
 for(let i=0;i<5;i++){
  const view=await tool('p1_terminal',{action:'view',windowId:terminalId}),r=view.result,output=(typeof r?.output==='string'?r.output:typeof r?.stdout==='string'?r.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  if(r?.windowId===terminalId&&r.processStatus==='idle'&&r.isProcessRunning===false&&output.split('\n').includes(after.trim())&&output.split('\n').includes(marker)&&/^COMMAND_EXIT_STATUS=0$/m.test(output)){verified=view;break;}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 need(verified,'Actual native terminal edited-file output/exit status unconfirmed');checked('terminal',verified,{windowId:terminalId,fileSha256:hash(after),markerSha256:hash(marker)});
 await live();
 }finally{
  cleanupDeadline=Date.now()+60000;
  const failures=[];
  async function clean(name,operation){try{await operation();}catch{failures.push(name);}}
  if(browserStarted){
   if(browserTabKnown)await clean('browser-tab',async()=>{const closed=await browserValue('const tabId=aglitReleaseTab.id; await aglitReleaseTab.close(); const value={closedTabId:tabId};','Close owned release verification tab',true);need(!attempt.browserTabId||closed.value.closedTabId===attempt.browserTabId,'Owned browser tab closure differs');});
   await clean('browser-runtime',async()=>{const result=await tool('p1_codex_browser',{action:'close'},true);need(result.result?.success===true,'Owned browser runtime closure unconfirmed');});
  }
  if(computerStarted)await clean('computer-runtime',async()=>{const result=await tool('p1_codex_computer',{action:'close'},true);need(result.result?.success===true,'Owned native computer closure unconfirmed');});
  if(terminalId)await clean('terminal',async()=>{const closed=await tool('p1_terminal',{action:'close',windowId:terminalId},true);need(closed.raw?._meta?.sessionClosed===true&&closed.raw?._meta?.windowId===terminalId,'Owned native terminal closure unconfirmed');});
  if(fixtureTimer)clearTimeout(fixtureTimer);
  if(fixture)await clean('fixture',()=>new Promise((resolve,reject)=>{fixture.closeAllConnections();fixture.close(error=>error&&error.code!=='ERR_SERVER_NOT_RUNNING'?reject(error):resolve());}));
  for(const [file,held] of ownedFiles){try{need(stamp(fs.fstatSync(held.fd))===held.stamp&&stamp(fs.lstatSync(file))===held.stamp,'Owned file changed; preserve for inspection');fs.unlinkSync(file);need(!fs.existsSync(file),'Owned file removal unconfirmed');}catch{failures.push('artifact');}finally{fs.closeSync(held.fd);}}
  if(scope)await clean('artifact-scope',async()=>{const current=fs.lstatSync(scope);need(current.isDirectory()&&!current.isSymbolicLink()&&current.dev===scopeIdentity.dev&&current.ino===scopeIdentity.ino&&current.uid===scopeIdentity.uid&&current.mode===scopeIdentity.mode&&fs.readdirSync(scope).length===0,'Owned artifact scope changed; preserve for inspection');fs.rmdirSync(scope);});
  attempt.cleanup={state:failures.length?'attention':'completed',completedAt:Date.now(),...(failures.length?{failed:failures}:{})};save();
 }
 need(attempt.cleanup.state==='completed','Owned release check cleanup incomplete; inspect original resources');
 need(checkNames.every(name=>attempt.checks[name]),'Required native tool check incomplete');
 await live();
 // This SDK-only chat never launches a model/provider run. Resolve only its
 // exact fresh linked task after all tool proof and resource cleanup passed.
 deadline=Date.now()+60000;
 await schema('p1_task','update');
 const currentTask=await tool('p1_task',{action:'get',taskId:attempt.taskId}),current=currentTask.result?.task;
 need(currentTask.result?.success===true&&current?.id===attempt.taskId&&current.chatTarget?.deviceId===input.deviceId&&current.chatTarget?.agentId===attempt.agentId&&current.chatTarget?.sessionId===attempt.sessionId&&current.status==='active'&&!current.pauseUntil&&!current.latestRunId&&!current.latestRunExecution,'Original verification task changed or acquired a run; preserve it');
 const completed=await tool('p1_task',{action:'update',taskId:attempt.taskId,status:'completed',resolution:'completed',resolutionNote:'Verified '+suite+' for '+input.package+' '+input.version+' at '+input.source+'; all required tool executions and owned-resource cleanup passed in session '+attempt.sessionId+'. No provider run was dispatched.'});
 need(completed.result?.success===true&&completed.result.task?.id===attempt.taskId&&completed.result.task?.status==='completed','Original verification task completion unconfirmed');
 const finalTask=await tool('p1_task',{action:'get',taskId:attempt.taskId});
 need(finalTask.result?.success===true&&finalTask.result.task?.id===attempt.taskId&&finalTask.result.task?.status==='completed'&&!finalTask.result.task?.latestRunId&&!finalTask.result.task?.latestRunExecution,'Original completed verification task/readback differs');
 await live();
 attempt.taskCompletion={state:'completed',executionId:completed.execution.id,proofSha256:completed.execution.proofSha256,readbackExecutionId:finalTask.execution.id,readbackProofSha256:finalTask.execution.proofSha256};
 attempt.state='completed';attempt.completedAt=Date.now();save();need(complete(attempt),'Full native release proof required');return attempt;
}
async function main(argv=process.argv.slice(2)){
 const options={};for(let i=0;i<argv.length;i+=2){need(['--package','--channel','--build-receipt'].includes(argv[i])&&!Object.hasOwn(options,argv[i])&&argv[i+1],'Use --package desktop-app|host-app --channel canary|stable --build-receipt <saved package receipt>');options[argv[i]]=argv[i+1];}
 const packageName=options['--package'],channel=options['--channel'];need(path.isAbsolute(options['--build-receipt']??''),'Absolute saved build receipt required');
 const built=privateJson(options['--build-receipt']),registry=JSON.parse(fs.readFileSync(path.join(root,'packages/pipeline-app/data/managed-device-registry.json'),'utf8')),devices=selection(packageName,channel,built,registry);
 const repository=publicReleaseUrl(packageName,'https://github.com/Aglit-AI/'+packageName+'-release'+(channel==='canary'?'-canary':''));
 const response=await fetch(repository+'/releases/download/v'+built.version+'/github-release-'+built.platform+'.json',{signal:AbortSignal.timeout(30000)});need(response.ok,'Exact public platform receipt unavailable ('+response.status+')');
 const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=65536,'Bounded public receipt required');chunks.push(Buffer.from(chunk));}const receipt=admitPublic(packageName,built,JSON.parse(Buffer.concat(chunks).toString('utf8'))),receiptSha256=digest(JSON.stringify(receipt));
 const publicBuild=built.platform==='mac'?(packageName==='host-app'?publicMacHostIdentity(built,receipt):publicBuildIdentity(built,receipt)):undefined;
 const config=privateJson(verificationConfigFile());
 const results=[];
 for(const device of devices){
  if(built.platform==='win'){
  const selector={kind:'aglit-public-release-check-v1',package:packageName,channel,sourceCommit:built.source,version:built.version,receiptSha256,deviceId:device.deviceId,deviceFingerprint:device.deviceIdentity.publicKeyFingerprint};
  let result;try{const command=windowsHostInvocation(device,config.devices?.[device.deviceId],selector);result=JSON.parse(execFileSync(command.file,command.args,{encoding:'utf8',timeout:840000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}catch{throw Error('Required '+device.deviceName+' native Windows verification failed/unavailable/unresolved; preserve the original Host intent and chat');}
  need(result.kind==='aglit-windows-public-release-proof-v1'&&JSON.stringify(result.selector)===JSON.stringify(selector)&&result.guest?.deviceId===selector.deviceId&&result.guest?.deviceFingerprint===selector.deviceFingerprint&&result.guest?.runtime&&result.artifact?.receipt&&JSON.stringify(parseReceipt(result.artifact.receipt))===JSON.stringify(receipt)&&result.host?.pid>1&&/^[a-f0-9]{64}$/.test(result.host.birthDigest),'Actual original Windows/public artifact proof differs');
  if(packageName==='desktop-app')need(result.guest.runtime.sourceCommit===built.source&&result.guest.runtime.version===built.version&&result.guest.runtime.fingerprint===result.artifact.buildFingerprint,'Actual Windows Desktop adoption differs');
  else need(result.host.sourceCommit===built.source&&result.host.version===built.version,'Actual Windows Host adoption differs');
  results.push(result);continue;
 }
 const connection=config.devices?.[device.deviceId];
 const hostBefore=packageName==='host-app'?await waitMacPhysicalHost(device,connection,publicBuild):undefined;
 const input={package:packageName,channel,source:built.source,version:built.version,receiptSha256,publicBuild,deviceId:device.deviceId,fingerprint:device.deviceIdentity.publicKeyFingerprint};
  const program='('+verifyManagedMac.toString()+')('+JSON.stringify(input)+').then(value=>process.stdout.write(JSON.stringify(value))).catch(()=>{process.stderr.write("Original release verification failed or is unresolved; inspect the private guest verification attempt");process.exitCode=1;})';
  let result;try{
   if(connection?.transport==='local'){
    need(device.deviceId==='6274c588cc041450'&&connection.guestDns===device.dns&&connection.physicalHost===(device.rolloutHostDns||device.dns),'Original local Agle binding required');result=await verifyManagedMac(input);
   }else result=JSON.parse(execFileSync('ssh',guestCommand(device,connection,program),{encoding:'utf8',timeout:1140000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));
  }catch{throw Error('Required '+device.deviceName+' verification failed/offline/unresolved; preserve original guest proof, session and terminal');}
  need(completeManagedMacProof(result)&&result.deviceId===device.deviceId&&result.receiptSha256===receiptSha256&&JSON.stringify(result.publicBuild)===JSON.stringify(publicBuild)&&/^[a-f0-9]{64}$/.test(result.computerInventorySha256),'Actual cohort proof differs');
  if(packageName==='desktop-app'){
   if(!('buildFingerprint' in publicBuild))throw Error('Actual public Desktop fingerprint required');
   need(result.runtime?.sourceCommit===built.source&&result.runtime?.version===built.version&&result.runtime?.buildFingerprint===publicBuild.buildFingerprint,'Actual Desktop adoption differs');results.push(result);
  }else{
   const hostAfter=readMacPhysicalHost(device,connection,publicBuild);
   need(JSON.stringify(hostBefore.identity)===JSON.stringify(hostAfter.identity),'Original physical Host changed during guest tool verification');
   need(result.runtime?.pid>1&&/^[a-f0-9]{40}$/.test(result.runtime.sourceCommit)&&/^[a-f0-9]{64}$/.test(result.runtime.buildFingerprint),'Separate original guest identity required');
   results.push({kind:'aglit-mac-host-public-release-proof-v1',host:hostBefore,hostReobservedAt:hostAfter.observedAt,guest:result});
  }
 }
 const output=path.join(root,'.deploy-state',packageName+'-'+channel+'-verification.json');fs.mkdirSync(path.dirname(output),{recursive:true});
 need(!fs.lstatSync(path.dirname(output)).isSymbolicLink(),'Original package evidence directory required');if(fs.existsSync(output))privateJson(output);
 const temporary=output+'.'+crypto.randomUUID(),fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
 try{fs.writeFileSync(fd,JSON.stringify({kind:'aglit-public-release-cohort-v1',package:packageName,channel,receipt,receiptSha256,completedAt:Date.now(),devices:results})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,output);console.log('Verified '+devices.map(d=>d.deviceName).join(', ')+': '+output);
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={managedMacSuite,managedMacChecks,completeManagedMacProof,selection,admitPublic,publicBuildIdentity,publicMacHostIdentity,macPhysicalHostCommand,readMacPhysicalHost,waitMacPhysicalHost,verificationConfigFile,guestCommand,windowsHostCommand,windowsHostInvocation,verifyManagedMac,main};
