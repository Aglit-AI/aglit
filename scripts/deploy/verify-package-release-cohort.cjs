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
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,'/usr/bin/python3 -I -B -c '+quote(source)+' '+quote(data)];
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
  const code="import ipaddress,shutil,subprocess,sys\ntart=shutil.which('tart')\nif not tart: raise SystemExit('Registered Tart executable unavailable')\nr=subprocess.run([tart,'ip',sys.argv[1]],capture_output=True,text=True,timeout=8,check=True)\na=ipaddress.ip_address(r.stdout.strip())\nif a.version!=4 or not a.is_private: raise SystemExit('Registered guest address unavailable')\nraise SystemExit(subprocess.run(['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',sys.argv[2]+'@'+str(a),'/bin/sh -lc '+sys.argv[3]],timeout=900).returncode)";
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
// SSH carries a closed public selector only, never a token or tool command.
function windowsHostCommand(device,connection,selector){
 need(connection&&connection.transport==='windows-host'&&connection.physicalHost===(device.rolloutHostDns||device.dns)&&/^[A-Za-z0-9][A-Za-z0-9.-]{0,253}$/.test(connection.physicalHost)&&typeof connection.physicalHostSshUser==='string'&&/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(connection.physicalHostSshUser),'Existing original Windows physical-host SSH binding required');
 const encoded=Buffer.from(JSON.stringify(selector)).toString('base64url');
 const source=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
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
`.replace('__SELECTOR__',encoded);
 return ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4',connection.physicalHostSshUser+'@'+connection.physicalHost,'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(source,'utf16le').toString('base64')];
}
// Runs only inside the original managed Mac. Private SDK credentials never leave it.
async function verifyManagedMac(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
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
 async function request(route,body,base=origin){
  custody();const response=await fetch(new URL(route,base),{method:body===undefined?'GET':'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(30000),redirect:'error'});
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
 deadline=Date.now()+90000;
 const directory=path.join(ipc,'public-release-verification');
 try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privatePath(directory,true);
 const file=path.join(directory,hash(JSON.stringify([input.package,input.channel,input.receiptSha256,input.deviceId,generation.generationId]))+'.json');
 if(fs.existsSync(file)){
  const previous=JSON.parse(read(file));need(previous.state==='completed'&&previous.receiptSha256===input.receiptSha256&&JSON.stringify(previous.publicBuild)===JSON.stringify(input.publicBuild)&&JSON.stringify(previous.runtime)===JSON.stringify(generation),'Original verification is unresolved; inspect its real session/executions, do not replay');
  return previous;
 }
 const attempt={kind:'aglit-public-release-tools-v1',attemptId:crypto.randomUUID(),state:'attention',package:input.package,channel:input.channel,receiptSha256:input.receiptSha256,publicBuild:input.publicBuild,deviceId:input.deviceId,deviceFingerprint:fingerprint,runtime:generation,startedAt:Date.now(),agentId:null,sessionId:null,taskId:null,executions:[]};
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 function save(){privatePath(file);const temp=file+'.'+crypto.randomUUID();const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,JSON.stringify(attempt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);}
 const unpack=value=>{const r=value?.result??value;let result=r?._meta?.result??r?.structuredContent;try{result??=JSON.parse(r?.content?.find(c=>c.type==='text')?.text);}catch{}return{raw:r,result};};
 async function tool(name,args){
  need(Date.now()<deadline,'Verification window expired; inspect original attempt');
  const id=crypto.randomUUID(),arguments_={...args,x_aglit_ai_tool_reason:'Checking release tools',x_aglit_ai_risk_score:0};
  const body={jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:arguments_},_meta:{sessionId:attempt.sessionId,conversationSessionId:attempt.sessionId,requestedToolExecutionId:id,useDesktopApprovals:true}};
  const execution={id,tool:name,action:args.action,requestSha256:hash(JSON.stringify(body)),attemptedAt:Date.now(),state:'attention'};attempt.executions.push(execution);save();
  await request('/agents/'+encodeURIComponent(attempt.agentId)+'/tools/execute',body);
  // HTTP may acknowledge a deferred execution. Inspect only this exact real
  // canonical record until completion; never resend the mutation or trust 200.
  for(let probe=0;probe<30;probe++){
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
    if(m.isExecuting===false&&record.response){execution.state='completed';execution.proofSha256=hash(bytes);execution.completedAt=Date.now();save();return unpack(record.response);}
   }
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw Error('Exactly one completed real tool execution required; inspect '+id);
 }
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
 need(inventories.length===1,'Actual native inventory JSON required; API documentation is not inventory');attempt.computerInventorySha256=inventories[0];save();
 const computerClosed=await tool('p1_codex_computer',{action:'close'});need(computerClosed.result?.success===true,'Owned native computer runtime closure unconfirmed');
 const terminalSchema=await tool('p1_system',{action:'view_action_input_schema',tool_name:'p1_terminal',tool_action:'open'});
 need(terminalSchema.raw?.content?.some(c=>c.type==='text'&&typeof c.text==='string'&&c.text.length>20),'Actual native terminal action schema unavailable');
 const windowId='aglit-release-'+attempt.attemptId,marker='AGLIT_RELEASE_'+input.source+'_'+input.version;
 const opened=await tool('p1_terminal',{action:'open',windowId,name:'Public release verification',command:"printf '%s\\n' '"+marker+"'; aglit_status=$?; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\""});
 need(opened.result?.commandSubmitted===true&&opened.result.windowId===windowId,'Owned native terminal was not opened');
 let verified=false;
 for(let i=0;i<5;i++){
  const view=await tool('p1_terminal',{action:'view',windowId}),r=view.result,output=(typeof r?.output==='string'?r.output:typeof r?.stdout==='string'?r.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  if(r?.windowId===windowId&&r.processStatus==='idle'&&r.isProcessRunning===false&&output.split('\n').includes(marker)&&/^COMMAND_EXIT_STATUS=0$/m.test(output)){verified=true;break;}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 need(verified,'Real native terminal output/exit status unconfirmed; preserve owned terminal');
 const closed=await tool('p1_terminal',{action:'close',windowId});need(closed.raw?._meta?.sessionClosed===true&&closed.raw?._meta?.windowId===windowId,'Owned native terminal closure unconfirmed');
 await live();attempt.state='completed';attempt.completedAt=Date.now();save();return attempt;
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
  let result;try{result=JSON.parse(execFileSync('ssh',windowsHostCommand(device,config.devices?.[device.deviceId],selector),{encoding:'utf8',timeout:840000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));}catch{throw Error('Required '+device.deviceName+' native Windows verification failed/unavailable/unresolved; preserve the original Host intent and chat');}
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
   }else result=JSON.parse(execFileSync('ssh',guestCommand(device,connection,program),{encoding:'utf8',timeout:960000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}));
  }catch{throw Error('Required '+device.deviceName+' verification failed/offline/unresolved; preserve original guest proof, session and terminal');}
  need(result.state==='completed'&&result.deviceId===device.deviceId&&result.receiptSha256===receiptSha256&&JSON.stringify(result.publicBuild)===JSON.stringify(publicBuild)&&/^[a-f0-9]{64}$/.test(result.computerInventorySha256),'Actual cohort proof differs');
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
module.exports={selection,admitPublic,publicBuildIdentity,publicMacHostIdentity,macPhysicalHostCommand,readMacPhysicalHost,waitMacPhysicalHost,verificationConfigFile,guestCommand,windowsHostCommand,verifyManagedMac,main};
