import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {getMacDevelopmentSourceCapability} from './customer-mac-development-capability';
import {guestProgram} from './customer-guest-configuration';
import nativeCloneProgram from '../../../scripts/deploy/clone-controller-app.py';
import shellOverlayProgram from './customer-development-shell-overlay.py';
import type {OriginalDesktopSourceGuest} from './customer-desktop-source-receiver';
const {parseCustomerDesktopDevelopmentRuntime,descriptorName,archiveName}=require('../../host-setup-shared/src/contracts/customer-desktop-development-runtime.cjs');

type Staged={generationSha256:string;guestUid:number;entryPath:string;initialGenerationSha256:string};
type Handle=Readonly<{close():Promise<void>;coldClose():Promise<void>}>;
type RuntimeHandle=Handle&Readonly<{assertReady():Promise<void>}>;
const sessions=new Map<string,{binding:string;promise:Promise<RuntimeHandle>}>();
const stamp=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function heldResource(file:string,maximum:number){
 const s=fs.lstatSync(file,{bigint:true});
 if(!s.isFile()||s.isSymbolicLink()||![0n,BigInt(process.getuid!())].includes(s.uid)||s.nlink!==1n||(s.mode&0o022n)||s.size<1n||s.size>BigInt(maximum)||fs.realpathSync(file)!==file)throw Error('Sealed development runtime resource required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 const verify=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(s)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(s))throw Error('Development runtime resource changed')};
 try{verify();return{fd,size:Number(s.size),verify,close:()=>fs.closeSync(fd)}}catch(error){fs.closeSync(fd);throw error}
}
const program=String.raw`
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),net=require('node:net');
const uid=process.getuid(),home=process.env.HOME,sha=b=>crypto.createHash('sha256').update(b).digest('hex'),delay=ms=>new Promise(r=>setTimeout(r,ms));
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function directory(p,create=false){if(create&&!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(p)!==p)throw Error('Private original development directory required');}
function read(p,max=16384,privateMode=true){const s=fs.lstatSync(p),fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid||s.nlink!==1||(s.mode&(privateMode?0o077:0o022))||s.size<1||s.size>max||fs.realpathSync(p)!==p||stamp(s)!==stamp(fs.fstatSync(fd)))throw Error('Original development receipt required');const b=fs.readFileSync(fd);if(b.length!==s.size||stamp(s)!==stamp(fs.fstatSync(fd))||stamp(s)!==stamp(fs.lstatSync(p)))throw Error('Original development receipt changed');return b}finally{fs.closeSync(fd)}}
function exists(p){try{return fs.lstatSync(p)}catch(e){if(e.code==='ENOENT')return;throw e}}
const command=(p,args,max=65536)=>cp.execFileSync(p,args,{encoding:'utf8',timeout:30000,maxBuffer:max,stdio:['ignore','pipe','pipe']});
const ownerPath=path.join(home,'Library/Application Support/Aglit Customer Guest/profile/native-local-owner.json'),ownerBytes=read(ownerPath),owner=JSON.parse(ownerBytes);
const expected={kind:'customer-local-guest-owner-v1',installationId:data.installationId,hostBinding:data.hostBinding,vmId:data.vmId,enrollmentRevision:data.enrollmentRevision,guestUid:uid};
if(uid!==data.guestUid||Object.keys(owner).sort().join(',')!==Object.keys(expected).sort().join(',')||Object.keys(expected).some(k=>owner[k]!==expected[k])||!/^VirtualMac/.test(command('/usr/sbin/sysctl',['-n','hw.model'])))throw Error('Original enrolled guest required');
const root=path.join(home,'Library/Application Support/Aglit Customer Guest'),profile=path.join(root,'profile'),base=path.join(home,'Library/Application Support/Aglit Host Development'),workspace=path.join(base,'sources',data.vmId,'workspace'),runtime=path.join(base,'runtime',data.vmId,data.sourceSessionId);
directory(profile);directory(workspace);directory(runtime);
const sessionPath=path.join(runtime,'session.json'),sessionBytes=read(sessionPath),session=JSON.parse(sessionBytes);
if(session.kind!=='aglit-desktop-development-session-v1'||session.sourceSessionId!==data.sourceSessionId||session.initialGenerationSha256!==data.initialGenerationSha256||Object.keys(expected).some(k=>k!=='kind'&&session[k]!==expected[k]))throw Error('Original development session required');
const initial=path.join(workspace,'packages/desktop-app/dist-dev-electron/host-builds',data.generationSha256,'desktop-app/electron/runtime-supervisor.js');
const socketDirectory='/private/tmp/aglit-desktop-'+uid+'-'+sha(data.vmId+'\0'+data.sourceSessionId).slice(0,24),socket=path.join(socketDirectory,'control.sock');
function current(){if(!read(ownerPath).equals(ownerBytes)||!read(sessionPath).equals(sessionBytes))throw Error('Original guest owner changed')}
function inspectIdle(closedRuntime=false){
 try{return command('/usr/bin/python3',['-I','-S','-c',data.idleInspection,profile,...(closedRuntime?['closed-runtime']:[])])}
 catch(error){
  // Only authored terminal validation reasons cross this boundary. Never
  // expose execFile's command, embedded Python, private paths or traceback.
  const terminal=String(error.stderr??'').slice(-4096).trim().split('\n').at(-1);
  const reasons=[
   ['Guest viewers must drain before initial source activation','Guest viewers are still connected. Close your viewers and retry.','AGLIT_GUEST_VIEWERS_ACTIVE'],
   ['Guest sessions must drain before initial source activation','Finish active mini computer sessions and retry.','AGLIT_GUEST_SESSIONS_ACTIVE'],
   ['Guest provider work must finish before initial source activation','Wait for mini computer tasks to finish and retry.','AGLIT_GUEST_PROVIDER_WORK_ACTIVE'],
   ['Closed guest database exceeds inspection budget','The mini computer database is too large to verify safely. Existing work was preserved.','AGLIT_GUEST_IDLE_UNAVAILABLE'],
   ['Closed guest database snapshot unavailable','The closed mini computer database could not be verified. Existing work was preserved.','AGLIT_GUEST_IDLE_UNAVAILABLE'],
  ];
  const reason=reasons.find(([message])=>terminal==='RuntimeError: '+message);
  throw Object.assign(Error(reason?.[1]??'Mini computer idle state could not be verified. Existing work was preserved.'),
   {code:reason?.[2]??'AGLIT_GUEST_IDLE_UNAVAILABLE'});
 }
}
function assertActivationCapacity(additional=0){
 const low='Free at least 512 MiB in your mini computer before starting Desktop. The current runtime was preserved.';
 const staging='Free at least 512 MiB plus space for the signed development runtime in your mini computer before starting Desktop. The current runtime was preserved.';
 try{
  if(!Number.isSafeInteger(additional)||additional<0)throw Error();
  directory(profile);const before=fs.lstatSync(profile),capacity=fs.statfsSync(profile,{bigint:true}),after=fs.lstatSync(profile);
  if(before.dev!==after.dev||before.ino!==after.ino||before.uid!==after.uid||before.mode!==after.mode||capacity.bsize<=0n||capacity.bavail<0n)throw Error();
  current();if(capacity.bavail*capacity.bsize<512n*1024n**2n+BigInt(additional))throw Error(additional?staging:low);
 }catch(error){
  if(error instanceof Error&&[low,staging].includes(error.message))throw error;
  throw Error('Mini computer disk space could not be checked. The current runtime was preserved.');
 }
}
async function status(){
 const d=exists(socketDirectory);if(!d)return;
 directory(socketDirectory);const s=exists(socket);if(!s)return;
 if(!s.isSocket()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(socket)!==socket)throw Error('Uncertain existing development runtime preserved');
 const id=crypto.randomUUID();const reply=await new Promise((resolve,reject)=>{const c=net.createConnection(socket);let text='';c.setTimeout(5000,()=>c.destroy(Error('Existing runtime did not answer')));c.on('connect',()=>c.write(JSON.stringify({kind:'aglit-development-generation-control-v1',id,action:'status'})+'\n'));c.on('data',b=>{text+=b;if(text.length>4096)c.destroy(Error());else if(text.includes('\n')){c.end();try{resolve(JSON.parse(text.trim()))}catch(e){reject(e)}}});c.on('error',reject);c.on('end',()=>{if(!text.includes('\n'))reject(Error('Existing runtime response incomplete'))})});
 if(!reply||reply.kind!=='aglit-development-generation-result-v1'||reply.id!==id||reply.state!=='ready'||! /^[a-f0-9]{64}$/.test(reply.generationSha256))throw Error('Existing source runtime is not ready');current();return reply;
}
async function health(){const response=await fetch('http://127.0.0.1:8787/health',{redirect:'error',signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error('Local Public API forward is unavailable');const text=await response.text();if(text.length>16384)throw Error('Bounded Public API health required');}
const cache=path.join(workspace,'packages/desktop-app/.cache'),container=path.join(cache,'dev-electron-dist'),app=path.join(container,'Aglit AI (Dev).app'),exe=path.join(app,'Contents/MacOS/Electron');
const originalResources=path.join(root,'Aglit AI.app/Contents/Resources');
function verifyApp(){
 if(command('/usr/libexec/PlistBuddy',['-c','Print :CFBundleVersion',path.join(root,'Aglit AI.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist')]).trim()!==data.resource.electronVersion)throw Error('Original native dependency ABI differs from the development shell');
 const s=fs.lstatSync(app);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o022)||fs.realpathSync(app)!==app)throw Error('Original development shell required');
 command('/usr/bin/codesign',['--verify','--deep','-R','=identifier "ai.aglit-dev.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app]);
 if(sha(read(path.join(app,'Contents/Resources/app/dev-entry.cjs'),2*1024**2,false))!==data.resource.entrySha256)throw Error('Sealed development entry changed');
 for(const suffix of ['app.asar.unpacked/dist-electron','app.asar.unpacked/node_modules','python-venvs']){const p=path.join(app,'Contents/Resources',suffix),target=path.join(originalResources,suffix),s=fs.lstatSync(p);if(!s.isSymbolicLink()||s.uid!==uid||fs.readlinkSync(p)!==path.relative(path.dirname(p),target)||fs.realpathSync(p)!==target)throw Error('Original signed native resources required');}
 const info=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',path.join(app,'Contents/Info.plist')]));
 if(info.CFBundleIdentifier!=='ai.aglit-dev.desktop')throw Error('Original development bundle identity changed');
 if(info.NSAppleEventsUsageDescription===undefined)return false;
 if(info.NSAppleEventsUsageDescription!=='Aglit needs to control other apps for desktop automation workflows.')throw Error('Original development automation purpose changed');
 return true;
}
let cancelled=false;for(const sig of ['SIGTERM','SIGHUP'])process.once(sig,()=>{cancelled=true});
async function run(){
 current();const running=await status();
 const installed=!!exists(app),shellCurrent=installed?verifyApp():false;
 // After an ordinary guest OS boot there is no source owner or forward yet.
 // Only an already admitted current signed shell may reach the existing cold
 // activation guards without that forward; readiness still checks it below.
 if(data.action!=='shutdown'&&(running||!shellCurrent))await health();
 if(running&&data.action==='probe'&&!data.verifyShell){process.stdout.write(JSON.stringify({state:'ready',generationSha256:running.generationSha256}));return;}
 if(running&&shellCurrent&&data.action!=='shutdown'){process.stdout.write(JSON.stringify({state:'ready',generationSha256:running.generationSha256}));return;}
 // A new or migrated shell needs the archive and its expanded candidate at
 // once. Keep the runtime-write floor in addition to both admitted sizes.
 if(data.action!=='shutdown')assertActivationCapacity(shellCurrent?0:data.resource.bytes+data.resource.expandedBytes);
 if(data.action==='probe'){process.stdout.write(JSON.stringify({state:installed?(shellCurrent?'installed':'outdated'):'missing'}));return;}
 const label='ai.aglit.customer-guest.'+data.vmId,plist=path.join(root,'runtime.plist'),devLabel='ai.aglit.customer-development.'+data.vmId+'.'+data.sourceSessionId,devPlist=path.join(runtime,'development-runtime.plist');
 const inspectLabel=(name,allowExited=false)=>{const result=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+name],{encoding:'utf8',timeout:5000,maxBuffer:65536});if(result.error)throw result.error;if(result.status!==0){if(!/Could not find service|Could not find specified service/i.test(result.stderr))throw Error('Native service state is uncertain');return;}const match=/^\tpid = ([0-9]+)\s*$/m.exec(result.stdout);if(!match){if(allowExited&&/^\tstate = (?:not running|exited|spawn scheduled|waiting)\s*$/m.test(result.stdout))return 0;throw Error('Native service process identity is uncertain');}if(!Number.isSafeInteger(Number(match[1]))||Number(match[1])<2)throw Error('Native service process identity is uncertain');return Number(match[1]);};
 const alive=pid=>{try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}};
 const waitGone=async pid=>{const deadline=Date.now()+45000;while(alive(pid)){if(Date.now()>deadline)throw Error('Original runtime shutdown remains unconfirmed');await delay(200)}};
 const appProcesses=()=>command('/bin/ps',['-axo','comm=']).split('\n').some(p=>p.trim().startsWith(container+'/'));
 const waitContainerGone=async()=>{const deadline=Date.now()+45000;while(appProcesses()){if(Date.now()>deadline)throw Error('Development shell is still in use');await delay(200)}};
 const originalPlist=read(plist,65536),specification=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',plist]));
 if(specification.Label!==label||!Array.isArray(specification.ProgramArguments)||!specification.ProgramArguments[0]?.startsWith(path.join(root,'Aglit AI.app/Contents/MacOS')+'/')||fs.realpathSync(specification.ProgramArguments[0])!==specification.ProgramArguments[0])throw Error('Original guest supervisor required');
 const originalProcesses=()=>command('/bin/ps',['-axo','uid=,comm=']).split('\n').some(row=>{const match=/^\s*(\d+)\s+(.+)$/.exec(row);return match&&match[2]===specification.ProgramArguments[0]});
 const waitOriginalGone=async()=>{const deadline=Date.now()+45000;while(originalProcesses()){if(Date.now()>deadline)throw Error('Original supervisor shutdown remains unconfirmed');await delay(200)}};
 const inspectRuntimeIdle=()=>{
  const closed=()=>{
   const dev=inspectLabel(devLabel,true);if(inspectLabel(label,true)!==undefined||appProcesses()||originalProcesses())return false;
   if(dev===undefined)return true;if(dev!==0)return false;
   const bytes=read(devPlist,65536);admittedLauncher(bytes);
   const spec=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',devPlist])),loaded=command('/bin/launchctl',['print','gui/'+uid+'/'+devLabel]);
   const block=/^\targuments = \{\n([\s\S]*?)^\t\}/m.exec(loaded),args=block?.[1].trim().split('\n').map(line=>line.trim());
   if(!/^\tstate = (?:not running|exited)\s*$/m.test(loaded)||!loaded.split('\n').includes('\tpath = '+devPlist)||!loaded.split('\n').includes('\tprogram = '+exe)||JSON.stringify(args)!==JSON.stringify(spec.ProgramArguments)||!read(devPlist,65536).equals(bytes)||inspectLabel(devLabel,true)!==0)throw Error('Original inactive source launcher changed');
   return true;
  };
  current();const stopped=closed();inspectIdle(stopped);
  if(stopped&&!closed())throw Error('Original runtime changed during closed database inspection');
  current();
 };
 const xmlEscape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
 const launcherXml=entry=>'<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>'+xmlEscape(devLabel)+'</string><key>ProgramArguments</key><array>'+[exe,entry,'--aglit-desktop-development-session='+data.sourceSessionId].map(x=>'<string>'+xmlEscape(x)+'</string>').join('')+'</array><key>RunAtLoad</key><true/><key>KeepAlive</key><false/><key>StandardOutPath</key><string>'+xmlEscape(path.join(runtime,'desktop.out.log'))+'</string><key>StandardErrorPath</key><string>'+xmlEscape(path.join(runtime,'desktop.err.log'))+'</string></dict></plist>';
 const admittedLauncher=bytes=>{const value=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',devPlist])),entry=value.ProgramArguments?.[1];if(typeof entry!=='string'||!path.isAbsolute(entry)||!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}\/desktop-app\/electron\/runtime-supervisor\.js$/.test(path.relative(workspace,entry))||bytes.toString('utf8')!==launcherXml(entry))throw Error('Original development launcher required');};
 if(data.action==='shutdown'){
  if(!shellCurrent)throw Error('Original signed development runtime required before shutdown');
  const launcher=read(devPlist,65536);admittedLauncher(launcher);
  if(inspectLabel(label,true)!==undefined||originalProcesses())throw Error('Original production runtime must remain stopped');
  // Desktop retains a disconnected peer for 60 seconds to protect transient
  // ICE recovery. Wait through that existing grace plus bounded observation
  // time; never shorten its protection or discard a live viewer's pin.
  const viewerDeadline=Date.now()+70000;
  while(true){
   if(cancelled)throw Error('Source shutdown cancelled');
   try{inspectRuntimeIdle();break}
   catch(error){
    // The Host just navigated away from its viewer. Wait only for a normal
    // disconnect notification; never clear IDs or exempt another viewer.
    if(Date.now()>=viewerDeadline||error.code!=='AGLIT_GUEST_VIEWERS_ACTIVE')throw error;
    current();await delay(200);
   }
  }
  current();
  const pid=inspectLabel(devLabel,true);
  if(pid){if(command('/bin/ps',['-p',String(pid),'-o','uid=']).trim()!==String(uid)||command('/bin/ps',['-p',String(pid),'-o','comm=']).trim()!==exe||command('/bin/ps',['-p',String(pid),'-o','args=']).trim()!==JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',devPlist])).ProgramArguments.join(' '))throw Error('Original development supervisor process changed');
  if(inspectLabel(devLabel,true)!==pid||!read(devPlist,65536).equals(launcher))throw Error('Original development shutdown changed');
  process.kill(pid,'SIGTERM');await waitGone(pid);await waitContainerGone();current();}
  const stopped=inspectLabel(devLabel,true);
  if(stopped!==0&&stopped!==undefined||!read(devPlist,65536).equals(launcher)||inspectLabel(label,true)!==undefined||originalProcesses())throw Error('Original development shutdown remains unconfirmed');
  if(stopped===0)command('/bin/launchctl',['bootout','gui/'+uid+'/'+devLabel]);
  if(inspectLabel(devLabel,true)!==undefined||appProcesses())throw Error('Original development children remain active');
  inspectRuntimeIdle();current();
  // Per-generation Chromium caches are disposable only after both original
  // runtime containers and their task/viewer owners have positively closed.
  const cacheRoot=path.join(profile,'deploy/electron-profiles'),cacheLeaves=['Cache','Code Cache','GPUCache','DawnGraphiteCache','DawnWebGPUCache'];
  const cacheDirectory=p=>{const s=exists(p);return s?.isDirectory()&&!s.isSymbolicLink()&&s.uid===uid&&!(s.mode&0o022)&&fs.realpathSync(p)===p?s:undefined};
  const freeBytes=()=>{const s=fs.statfsSync(profile,{bigint:true});return String(s.bavail*s.bsize)};
  const cacheBefore=freeBytes();let cacheDirectoriesRemoved=0;
  const cacheRootHeld=cacheDirectory(cacheRoot);
  if(cacheRootHeld){
   const entries=fs.readdirSync(cacheRoot,{withFileTypes:true});
   if(entries.length<=128)for(const entry of entries){
    if(!entry.isDirectory()||!/^(?:dev|gen)-[a-z0-9]+(?:-recovery)?$/.test(entry.name))continue;
    const parent=path.join(cacheRoot,entry.name),held=cacheDirectory(parent);if(!held)continue;
    for(const leaf of cacheLeaves){
     const candidate=path.join(parent,leaf),selected=cacheDirectory(candidate);if(!selected)continue;
     current();const now=cacheDirectory(parent),rootNow=cacheDirectory(cacheRoot),again=cacheDirectory(candidate);
     if(!now||now.dev!==held.dev||now.ino!==held.ino||!rootNow||rootNow.dev!==cacheRootHeld.dev||rootNow.ino!==cacheRootHeld.ino||!again||again.dev!==selected.dev||again.ino!==selected.ino)throw Error('Original closed cache directory changed');
     if(inspectLabel(devLabel,true)!==undefined||inspectLabel(label,true)!==undefined||appProcesses()||originalProcesses())throw Error('Original runtime reopened during closed cache retirement');
     fs.rmSync(candidate,{recursive:true});cacheDirectoriesRemoved++;
    }
   }
  }
  inspectRuntimeIdle();current();
  fs.writeFileSync(path.join(runtime,'closed-electron-caches-'+crypto.randomUUID()+'.json'),JSON.stringify({kind:'aglit-closed-development-electron-caches-v1',sourceSessionId:data.sourceSessionId,cacheDirectoriesRemoved,beforeFreeBytes:cacheBefore,afterFreeBytes:freeBytes()}),{flag:'wx',mode:0o600});
  // The Host records issuance before sending the fixed confirmation. Losing
  // SSH after that point may only join this native VM, never replay shutdown.
  await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify({state:'prepared',sourceSessionId:data.sourceSessionId})+'\n',error=>error?reject(error):resolve()));
  await new Promise((resolve,reject)=>{let bytes=Buffer.alloc(0);const timer=setTimeout(()=>reject(Error('Original shutdown confirmation unavailable')),15000);process.stdin.on('data',chunk=>{bytes=Buffer.concat([bytes,chunk]);if(bytes.length>256){clearTimeout(timer);reject(Error('Bounded shutdown confirmation required'));return;}if(!bytes.includes(10))return;clearTimeout(timer);try{const value=JSON.parse(bytes.toString('utf8'));if(Object.keys(value).sort().join(',')!=='kind,sourceSessionId'||value.kind!=='aglit-development-shutdown-v1'||value.sourceSessionId!==data.sourceSessionId)throw Error('Original shutdown confirmation required');resolve()}catch(error){reject(error)}});process.stdin.once('end',()=>{clearTimeout(timer);reject(Error('Original shutdown confirmation ended'))});});
  current();inspectRuntimeIdle();
  command('/usr/bin/sudo',['-n','/sbin/shutdown','-h','now']);return;
 }
 let migrated;
 // Only this incoming directory is temporary. Existing apps and unknown cache
 // entries are preserved, including on verification or activation failure.
 for(const p of [cache,container])directory(p,true);
 if(!shellCurrent){
  const incoming=fs.mkdtempSync(path.join(container,'.incoming-'));fs.chmodSync(incoming,0o700);
  let retired,swapped=false,stoppedDevelopment=false,previousLauncher;
  try{
   const archive=path.join(incoming,'runtime.zip'),fd=fs.openSync(archive,'wx',0o600),digest=crypto.createHash('sha256');let total=0;
   try{for await(const b of process.stdin){total+=b.length;if(total>data.resource.bytes)throw Error('Development runtime transfer exceeded bound');fs.writeSync(fd,b);digest.update(b)}fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   if(total!==data.resource.bytes||digest.digest('hex')!==data.resource.sha256)throw Error('Development runtime transfer changed');
   command('/usr/bin/python3',['-I','-S','-c',data.zipInspection,archive,String(data.resource.expandedBytes)],4096);
   const expanded=path.join(incoming,'expanded');fs.mkdirSync(expanded,{mode:0o700});
   const candidate=path.join(expanded,'Aglit AI (Dev).app');
   if(installed){
    // The old sealed entry must match the current resource exactly. Only the
    // signed shell missing its automation purpose is a recognized migration.
    current();if(verifyApp()!==false)throw Error('Development shell migration selection changed');
    command('/usr/bin/python3',['-I','-S','-c',data.nativeCloneProgram.replace("if __name__ == '__main__':","if False:")+"\nprint(_aglit_native_clone_tree(Path(sys.argv[1]),Path(sys.argv[2])))",app,candidate],4096);
    command('/usr/bin/python3',['-I','-S','-c',data.shellOverlayProgram,archive,candidate],4096);
   }else command('/usr/bin/ditto',['-x','-k','--norsrc','--noextattr',archive,expanded]);
   if(fs.readdirSync(expanded).join(',')!=='Aglit AI (Dev).app')throw Error('One signed development shell required');
   command('/usr/bin/codesign',['--verify','--deep','-R','=identifier "ai.aglit-dev.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',candidate]);
   if(sha(read(path.join(candidate,'Contents/Resources/app/dev-entry.cjs'),2*1024**2,false))!==data.resource.entrySha256)throw Error('Development runtime entry changed');
   const purpose=command('/usr/libexec/PlistBuddy',['-c','Print :NSAppleEventsUsageDescription',path.join(candidate,'Contents/Info.plist')]).trim();
   if(purpose!=='Aglit needs to control other apps for desktop automation workflows.')throw Error('Development runtime automation purpose required');
   current();assertActivationCapacity();
   if(installed){
    inspectRuntimeIdle();current();
    const pid=inspectLabel(devLabel,true);let productionPid=inspectLabel(label,true);
    if(pid!==undefined&&productionPid===0){
     // An older Host resume may have re-registered the dormant production job
     // beside the live source owner. Unload only that exact original job before
     // stopping Dev, so its KeepAlive policy cannot race source activation.
     current();if(originalProcesses()||!read(plist,65536).equals(originalPlist)||inspectLabel(label,true)!==0)throw Error('Original supervisor state changed');
     command('/bin/launchctl',['bootout','gui/'+uid+'/'+label]);await waitOriginalGone();productionPid=undefined;
    }
    if(pid!==undefined&&productionPid!==undefined)throw Error('Original installed runtime remains active');
    if(pid!==undefined){
     previousLauncher=read(devPlist,65536);
     admittedLauncher(previousLauncher);
     if(pid){const observed=command('/bin/ps',['-p',String(pid),'-o','uid=,comm=']).trim(),match=/^(\d+)\s+(.+)$/.exec(observed);if(!match||Number(match[1])!==uid||match[2]!==exe)throw Error('Development supervisor PID changed');}
     current();if(!read(devPlist,65536).equals(previousLauncher))throw Error('Original development launcher changed');
     // KeepAlive is false in the exact launcher above. Signal its own normal
     // shutdown first and join async cleanup before unregistering the job;
     // bootout itself can impose a shorter OS termination deadline.
     if(pid){process.kill(pid,'SIGTERM');await waitGone(pid);await waitContainerGone();}
     current();if(!read(devPlist,65536).equals(previousLauncher)||inspectLabel(devLabel,true)!==0)throw Error('Original development shutdown changed');
     command('/bin/launchctl',['bootout','gui/'+uid+'/'+devLabel]);stoppedDevelopment=true;
    }
    await waitContainerGone();
    current();if(cancelled||verifyApp()!==false||inspectLabel(devLabel,true)!==undefined||inspectLabel(label,true)!==productionPid)throw Error('Development shell handoff changed');
    retired=path.join(container,'Aglit AI (Dev).retired-'+crypto.randomUUID()+'.app');fs.renameSync(app,retired);
   }else if(exists(app)||inspectLabel(devLabel,true)!==undefined||appProcesses())throw Error('Development shell destination became occupied');
   fs.renameSync(candidate,app);swapped=true;if(!verifyApp())throw Error('Development runtime automation purpose required');
   if(retired)migrated={retired,stoppedDevelopment,previousLauncher};
  }catch(error){
   // Retain both candidates; rollback only the exact inactive owner we stopped.
   if(retired){if(swapped)fs.renameSync(app,path.join(container,'Aglit AI (Dev).failed-'+crypto.randomUUID()+'.app'));if(!exists(app))fs.renameSync(retired,app);}
   if(stoppedDevelopment){current();if(appProcesses()||inspectLabel(devLabel,true)!==undefined||inspectLabel(label)!==undefined||!read(devPlist,65536).equals(previousLauncher)||verifyApp()!==false)throw Error('Development rollback ownership changed');command('/bin/launchctl',['bootstrap','gui/'+uid,devPlist]);}
   throw error;
  }finally{fs.rmSync(incoming,{recursive:true,force:true})}
 }else verifyApp();
 try{
 if(inspectLabel(devLabel,true))throw Error('Existing source owner preserved');
 if(appProcesses())throw Error('Existing development executable preserved');
 const oldPid=inspectLabel(label,true);
 if(oldPid){const observed=command('/bin/ps',['-p',String(oldPid),'-o','uid=,comm=']).trim(),match=/^(\d+)\s+(.+)$/.exec(observed);if(!match||Number(match[1])!==uid||match[2]!==specification.ProgramArguments[0])throw Error('Original supervisor PID changed');}
 inspectRuntimeIdle();current();
 assertActivationCapacity();
 const registered=inspectLabel(devLabel,true);
 if(registered!==undefined){
  const previous=read(devPlist,65536);admittedLauncher(previous);
  const specification=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',devPlist]));
  const loaded=command('/bin/launchctl',['print','gui/'+uid+'/'+devLabel]);
  const argumentsBlock=/^\targuments = \{\n([\s\S]*?)^\t\}/m.exec(loaded);
  const argumentsList=argumentsBlock?.[1].trim().split('\n').map(line=>line.trim());
  if(registered!==0||!/^\tstate = (?:not running|exited)\s*$/m.test(loaded)||
   !loaded.split('\n').includes('\tpath = '+devPlist)||!loaded.split('\n').includes('\tprogram = '+exe)||
   !loaded.split('\n').includes('\tstdout path = '+path.join(runtime,'desktop.out.log'))||
   !loaded.split('\n').includes('\tstderr path = '+path.join(runtime,'desktop.err.log'))||
   JSON.stringify(argumentsList)!==JSON.stringify(specification.ProgramArguments)||
   appProcesses()||!read(devPlist,65536).equals(previous)||inspectLabel(devLabel,true)!==0)throw Error('Original inactive source launcher changed');
  current();command('/bin/launchctl',['bootout','gui/'+uid+'/'+devLabel]);
  if(inspectLabel(devLabel,true)!==undefined)throw Error('Original inactive source launcher remains registered');
 }
 const xml=launcherXml(initial);
 if(exists(devPlist)){
  const previous=read(devPlist,65536);
  if(previous.toString('utf8')!==xml){
   // A failed initial activation may be retried with a newer admitted source.
   // Only the source entry changes, while this original launcher is stopped.
   const value=JSON.parse(command('/usr/bin/plutil',['-convert','json','-o','-',devPlist])),entry=value.ProgramArguments?.[1];
   if(typeof entry!=='string'||!path.isAbsolute(entry)||!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}\/desktop-app\/electron\/runtime-supervisor\.js$/.test(path.relative(workspace,entry))||previous.toString('utf8')!==launcherXml(entry)||inspectLabel(devLabel,true)||appProcesses())throw Error('Existing source launcher changed');
   const next=devPlist+'.incoming-'+crypto.randomUUID();fs.writeFileSync(next,xml,{flag:'wx',mode:0o600});
   try{current();if(!read(devPlist,65536).equals(previous))throw Error('Original source launcher changed');fs.renameSync(next,devPlist)}finally{if(exists(next))fs.unlinkSync(next)}
  }
 }else fs.writeFileSync(devPlist,xml,{flag:'wx',mode:0o600});
 for(const name of ['desktop.out.log','desktop.err.log']){const file=path.join(runtime,name);if(!exists(file))fs.writeFileSync(file,'',{flag:'wx',mode:0o600});const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid||s.nlink!==1||(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Private source runtime log required');}
 const errorLog=path.join(runtime,'desktop.err.log'),errorLogBefore=fs.lstatSync(errorLog),errorOffset=errorLogBefore.size;
 const startupPhases=['entry','native-platform','owner','source-session','generation-receipt','source-manifest','native-shell','original-resources','native-capability','source-environment','source-compile','source-loaded'];
 function startupFailure(){
  const s=fs.lstatSync(errorLog),fd=fs.openSync(errorLog,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
   const held=fs.fstatSync(fd);
   const sameLog=value=>value.isFile()&&value.dev===errorLogBefore.dev&&value.ino===errorLogBefore.ino&&value.uid===uid&&value.nlink===1&&!(value.mode&0o077)&&value.size>=errorOffset;
   if(!sameLog(s)||!sameLog(held)||fs.realpathSync(errorLog)!==errorLog)throw Error('Private source startup log changed');
   const length=Math.min(s.size-errorOffset,65536),bytes=Buffer.alloc(length);fs.readSync(fd,bytes,0,length,Math.max(errorOffset,s.size-length));
   if(!sameLog(fs.fstatSync(fd))||!sameLog(fs.lstatSync(errorLog)))throw Error('Private source startup log changed');
   for(const line of bytes.toString('utf8').split('\n').reverse()){
    let event;try{event=JSON.parse(line)}catch{continue}
    if(event?.kind!=='aglit-desktop-development-startup-failed-v1'||!startupPhases.includes(event.phase))continue;
    return Error('Desktop source startup failed during '+event.phase.replace(/-/g,' ')+'; inspect its private startup log');
   }
  }finally{fs.closeSync(fd)}
 }
 let stopped=false,launched=false;
 try{
  current();assertActivationCapacity();if(!read(plist,65536).equals(originalPlist))throw Error('Original supervisor plist changed');
  if(cancelled)throw Error('Source activation cancelled');
  if(oldPid!==undefined){command('/bin/launchctl',['bootout','gui/'+uid+'/'+label]);stopped=true;if(oldPid)await waitGone(oldPid);await waitOriginalGone()}
  current();assertActivationCapacity();if(cancelled)throw Error('Source activation cancelled');
  if(cancelled||appProcesses()||inspectLabel(devLabel,true)!==undefined||read(devPlist,65536).toString('utf8')!==xml)throw Error('Source launch ownership changed');
  command('/bin/launchctl',['bootstrap','gui/'+uid,devPlist]);launched=true;
  const launchedAt=Date.now(),deadline=launchedAt+120000;while(Date.now()<deadline){if(cancelled)throw Error('Source activation cancelled');const ready=await status();if(ready){await health();current();process.stdout.write(JSON.stringify({state:'ready',generationSha256:ready.generationSha256}));return;}const failure=startupFailure();if(failure)throw failure;if(Date.now()-launchedAt>5000&&!inspectLabel(devLabel,true))throw Error('Desktop source launcher exited before readiness; inspect its private startup log');await delay(500)}throw Error('Development source runtime did not become ready');
 }catch(error){
  if(launched){const pid=inspectLabel(devLabel,true);if(pid){process.kill(pid,'SIGTERM');await waitGone(pid);await waitContainerGone();}if(pid!==undefined){if(inspectLabel(devLabel,true)!==0)throw Error('Development shutdown ownership changed');command('/bin/launchctl',['bootout','gui/'+uid+'/'+devLabel]);}await waitContainerGone();}
  if(stopped){if(oldPid&&alive(oldPid))throw Error('Original shutdown uncertain; rollback deferred');current();if(!read(plist,65536).equals(originalPlist)||inspectLabel(label))throw Error('Original rollback ownership changed');command('/bin/launchctl',['bootstrap','gui/'+uid,plist]);}
  throw error;
 }
 }catch(error){
  if(migrated){
   current();
   if(appProcesses()||inspectLabel(devLabel,true)!==undefined||migrated.stoppedDevelopment&&inspectLabel(label)!==undefined||!verifyApp())throw Error('Development migration rollback remains unconfirmed');
   const rollbackLauncher=migrated.stoppedDevelopment?read(devPlist,65536):undefined;
   if(rollbackLauncher)admittedLauncher(rollbackLauncher);
   fs.renameSync(app,path.join(container,'Aglit AI (Dev).failed-'+crypto.randomUUID()+'.app'));fs.renameSync(migrated.retired,app);if(verifyApp()!==false)throw Error('Original development shell rollback changed');
   if(migrated.stoppedDevelopment){const next=devPlist+'.incoming-'+crypto.randomUUID();fs.writeFileSync(next,migrated.previousLauncher,{flag:'wx',mode:0o600});try{current();if(!read(devPlist,65536).equals(rollbackLauncher))throw Error('Development rollback launcher changed');fs.renameSync(next,devPlist)}finally{if(exists(next))fs.unlinkSync(next)}command('/bin/launchctl',['bootstrap','gui/'+uid,devPlist]);}
  }
  throw error;
 }
}
run().catch(error=>{const message=typeof error?.message==='string'&&/^[A-Za-z][A-Za-z0-9 ;.,()-]{0,240}$/.test(error.message)?error.message:'Original Desktop development runtime is unavailable; existing app and profile preserved';const code=['AGLIT_GUEST_VIEWERS_ACTIVE','AGLIT_GUEST_SESSIONS_ACTIVE','AGLIT_GUEST_PROVIDER_WORK_ACTIVE','AGLIT_GUEST_IDLE_UNAVAILABLE'].includes(error?.code)?error.code:undefined;process.stderr.write(JSON.stringify({kind:'aglit-desktop-development-runtime-failed-v1',message,...(code?{code}:{})})+'\n');process.exitCode=1});
`;
const zipInspection=String.raw`
import sys,zipfile,stat,posixpath,os
root='Aglit AI (Dev).app'
external={
 root+'/Contents/Resources/app.asar.unpacked/dist-electron':'../../../../../../../../../../Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron',
 root+'/Contents/Resources/app.asar.unpacked/node_modules':'../../../../../../../../../../Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules',
 root+'/Contents/Resources/python-venvs':'../../../../../../../../../Aglit Customer Guest/Aglit AI.app/Contents/Resources/python-venvs'}
# Derive the three canonical links exactly as the signing layout does.
home=os.path.expanduser('~')
workspace=home+'/Library/Application Support/Aglit Host Development/sources/aglit-00000000-0000-4000-8000-000000000000/workspace'
app=workspace+'/packages/desktop-app/.cache/dev-electron-dist/'+root
base=home+'/Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources'
for key in list(external):
 suffix=key.split('/Contents/Resources/',1)[1]
 external[key]=posixpath.relpath(base+'/'+suffix,posixpath.dirname(app+'/Contents/Resources/'+suffix))
with zipfile.ZipFile(sys.argv[1]) as z:
 rows=z.infolist()
 if not 1<=len(rows)<=4096 or sum(i.file_size for i in rows)!=int(sys.argv[2]): raise RuntimeError('Bounded signed shell archive required')
 names=set();folded=set();links={}
 for i in rows:
  name=i.filename.rstrip('/')
  if not name or name.split('/')[0]!=root or any(p in ['', '.', '..'] for p in name.split('/')) or '\\' in name or any(ord(c)<32 for c in name) or name in names or name.casefold() in folded or i.flag_bits&1: raise RuntimeError('Closed shell archive paths required')
  names.add(name);folded.add(name.casefold());mode=i.external_attr>>16
  if stat.S_ISLNK(mode):
   if not 0<i.file_size<=4096: raise RuntimeError('Bounded shell link required')
   target=z.read(i).decode('utf-8');resolved=posixpath.normpath(posixpath.join(posixpath.dirname(name),target))
   if target.startswith('/') or (not resolved.startswith(root+'/') and external.get(name)!=target): raise RuntimeError('Canonical signed shell links required')
   if name in external and external[name]!=target: raise RuntimeError('Original signed shell resource link changed')
   links[name]=target
  elif not i.is_dir() and stat.S_IFMT(mode) not in [0,stat.S_IFREG]: raise RuntimeError('Regular shell files required')
 if not set(external).issubset(links): raise RuntimeError('Original native resource links required')
 for name in names:
  parts=name.split('/')
  if any('/'.join(parts[:n]) in links for n in range(1,len(parts))): raise RuntimeError('Shell archive cannot write through a link')
 print('verified')
`;
const idleInspection=String.raw`
import os,sys,json,sqlite3,stat,re,tempfile
root=sys.argv[1];uid=os.getuid()
def directory(p):
 s=os.lstat(p)
 if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_mode&0o022 or os.path.realpath(p)!=p: raise RuntimeError('Original guest runtime required')
def regular(p):
 s=os.lstat(p)
 if not stat.S_ISREG(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_nlink!=1 or s.st_mode&0o022 or os.path.realpath(p)!=p: raise RuntimeError('Original guest database required')
 return s
directory(root);file=os.path.join(root,'storage-v2.sqlite');before=regular(file)
for suffix in ['-wal','-shm']:
 if os.path.lexists(file+suffix): regular(file+suffix)
closed=len(sys.argv)==3 and sys.argv[2]=='closed-runtime'
if len(sys.argv) not in [2,3] or len(sys.argv)==3 and not closed: raise RuntimeError('Original idle inspection mode required')
snapshot=None;source=None;copy_fd=None;db=None
identity=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def no_sidecars():
 if any(os.path.lexists(file+suffix) for suffix in ['-wal','-shm']): raise RuntimeError('Closed guest database snapshot unavailable')
try:
 uri='file:'+file+'?mode=ro'
 if closed:
  # The caller has positively joined both original runtime containers. Never
  # mark the original WAL database immutable or create its missing sidecars.
  if not 0<before.st_size<=256*1024**2: raise RuntimeError('Closed guest database exceeds inspection budget')
  if before.st_mode&0o077: raise RuntimeError('Closed guest database snapshot unavailable')
  no_sidecars();source=os.open(file,os.O_RDONLY|os.O_NOFOLLOW)
  if identity(os.fstat(source))!=identity(before): raise RuntimeError('Closed guest database snapshot unavailable')
  snapshot=tempfile.TemporaryDirectory(prefix='aglit-closed-guest-db-',dir=os.path.realpath(tempfile.gettempdir()))
  os.chmod(snapshot.name,0o700);directory(snapshot.name);copy=os.path.join(snapshot.name,'snapshot.sqlite')
  target=os.open(copy,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  try:
   remaining=before.st_size
   while remaining:
    chunk=os.read(source,min(1024**2,remaining))
    if not chunk: raise RuntimeError('Closed guest database snapshot unavailable')
    view=memoryview(chunk)
    while view:
     written=os.write(target,view)
     if written<=0: raise RuntimeError('Closed guest database snapshot unavailable')
     view=view[written:]
    remaining-=len(chunk)
   if os.read(source,1): raise RuntimeError('Closed guest database snapshot unavailable')
  finally: os.close(target)
  no_sidecars()
  if identity(os.fstat(source))!=identity(before) or identity(regular(file))!=identity(before): raise RuntimeError('Closed guest database snapshot unavailable')
  copy_before=regular(copy);copy_fd=os.open(copy,os.O_RDONLY|os.O_NOFOLLOW)
  if identity(os.fstat(copy_fd))!=identity(copy_before): raise RuntimeError('Closed guest database snapshot unavailable')
  uri='file:'+copy+'?mode=ro&immutable=1'
 db=sqlite3.connect(uri,uri=True,timeout=1)
 db.execute('BEGIN');row=db.execute('SELECT CASE WHEN length(CAST(value AS BLOB))<=4194304 THEN value ELSE NULL END FROM storage_entries WHERE namespace=? AND key=? AND deleted=0',('deploy','runtime-generations')).fetchone()
 if not row or not isinstance(row[0],str) or not 0<len(row[0].encode())<=4194304: raise RuntimeError('Original runtime state required')
 state=json.loads(row[0])
 if closed:
  no_sidecars()
  if identity(os.fstat(copy_fd))!=identity(copy_before) or identity(regular(copy))!=identity(copy_before): raise RuntimeError('Closed guest database snapshot unavailable')
  if identity(os.fstat(source))!=identity(before) or identity(regular(file))!=identity(before): raise RuntimeError('Closed guest database snapshot unavailable')
finally:
 try:
  if db is not None: db.close()
 finally:
  try:
   if source is not None: os.close(source)
  finally:
   try:
    if copy_fd is not None: os.close(copy_fd)
   finally:
    if snapshot is not None: snapshot.cleanup()
after=regular(file)
if (before.st_dev,before.st_ino,before.st_uid,before.st_mode)!=(after.st_dev,after.st_ino,after.st_uid,after.st_mode): raise RuntimeError('Guest database changed')
if not isinstance(state,dict) or any(k not in ['rollbackGenerationId','activeGenerationId','generations','lastPromotedGeneration','sessionPins','updatedAt','revision'] for k in state) or state.get('sessionPins')!={}: raise RuntimeError('Guest sessions must drain before initial source activation')
generations=state.get('generations')
if not isinstance(generations,dict) or len(generations)>128: raise RuntimeError('Bounded original runtime state required')
for key,g in generations.items():
 if not isinstance(g,dict) or g.get('id')!=key: raise RuntimeError('Original runtime generation required')
 peers=g.get('connectedWebRtcPeerSessionIds',[])
 if not isinstance(peers,list) or len(peers)>1024 or any(not isinstance(peer,str) or not 1<=len(peer)<=128 for peer in peers): raise RuntimeError('Original runtime peer state required')
 if peers: raise RuntimeError('Guest viewers must drain before initial source activation')
import subprocess
boot_raw=subprocess.check_output(['/usr/sbin/sysctl','-n','kern.boottime'],text=True,timeout=5).strip()
boot_match=re.fullmatch(r'\{ sec = ([1-9][0-9]*), usec = ([0-9]{1,6}) \} .+',boot_raw)
if not boot_match or int(boot_match[2])>=1000000: raise RuntimeError('Original guest boot identity unavailable')
boot_ns=int(boot_match[1])*1000000000+int(boot_match[2])*1000
boot_ms=boot_ns/1000000
override=subprocess.run(['/bin/launchctl','getenv','AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR'],capture_output=True,timeout=5)
if override.returncode not in [0,1] or override.stdout.strip() or os.environ.get('AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR'): raise RuntimeError('Original invocation registry required')
jobs=os.path.join(root,'runtime/active-provider-invocations')
if os.path.lexists(jobs):
 directory(os.path.dirname(jobs));directory(jobs)
 identity=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_mtime_ns,s.st_ctime_ns)
 before=identity(os.lstat(jobs))
 history=[]
 def require_native_closure(pid):
  if type(pid) is not int or not 1<pid<2147483648: raise RuntimeError('Original invocation process required')
  # Canonical provider retirement also checks the detached process group. A
  # missing leader alone does not prove that its native children have exited.
  for target in (pid,-pid):
   try: os.kill(target,0)
   except ProcessLookupError: continue
   except OSError: raise RuntimeError('Original invocation process closure unavailable')
   raise RuntimeError('Guest provider work must finish before initial source activation')
 fields={'streamId','employeeId','sessionId','taskId','sessionPath','startTime','pid','ownerProcessPid','status','provider','model','codexSessionId','grokSessionId','lastActivity','prewarm','hiddenUntilUserMessage','awaitingUserMessage','pausedByUser','finalized','hasPendingApproval','releasedAt','releaseReason'}
 with os.scandir(jobs) as entries:
  for index,entry in enumerate(entries):
   if index>=128: raise RuntimeError('Bounded original invocation registry required')
   # The provider launch contract leaves its directory after releasing claims.
   # Its original, positively empty directory carries no remaining launch.
   if entry.name=='launch-claims':
    directory(entry.path);claim=identity(os.lstat(entry.path))
    with os.scandir(entry.path) as claims:
     if next(claims,None) is not None: raise RuntimeError('Guest provider work must finish before initial source activation')
    if identity(os.lstat(entry.path))!=claim: raise RuntimeError('Original invocation registry changed')
    continue
   if not entry.name.endswith('.json'): raise RuntimeError('Original invocation registry required')
   observed=regular(entry.path)
   if stat.S_IMODE(observed.st_mode)!=0o600 or not 0<observed.st_size<=16384: raise RuntimeError('Original invocation record required')
   fd=os.open(entry.path,os.O_RDONLY|os.O_NOFOLLOW)
   try:
    if identity(os.fstat(fd))!=identity(observed): raise RuntimeError('Original invocation record changed')
    source=os.read(fd,16385)
    if len(source)!=observed.st_size or identity(os.fstat(fd))!=identity(observed) or identity(os.lstat(entry.path))!=identity(observed): raise RuntimeError('Original invocation record changed')
    record=json.loads(source)
   finally: os.close(fd)
   # Match the canonical supervisor's released/stopped/ended history contract,
   # retaining unknown or held work. History is observed, never removed here.
   if not isinstance(record,dict) or set(record)-fields or record.get('status') not in ('released','stopped','ended'): raise RuntimeError('Guest provider work must finish before initial source activation')
   if record.get('pausedByUser') is not False or record.get('hasPendingApproval') is not False or type(record.get('finalized')) is not bool or any(record.get(key) is not None and record.get(key) is not False for key in ('prewarm','hiddenUntilUserMessage','awaitingUserMessage')): raise RuntimeError('Guest provider work must finish before initial source activation')
   for key in ('streamId','employeeId','sessionId'):
    if not isinstance(record.get(key),str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',record[key]): raise RuntimeError('Original invocation session required')
   if entry.name!=record['streamId']+'.json' or record.get('sessionPath')!=os.path.join(root,'agents',record['employeeId'],'sessions',record['sessionId']): raise RuntimeError('Original invocation session required')
   directory(record['sessionPath'])
   for key in ('pid','ownerProcessPid'):
    if type(record.get(key)) is not int or not 1<record[key]<2147483648: raise RuntimeError('Original invocation process required')
   # Released history from a previous kernel boot cannot own native work in
   # this boot. Its numeric PID may now belong to an unrelated OS process.
   previous_boot=0<observed.st_ctime_ns<boot_ns and 0<observed.st_mtime_ns<boot_ns and all(type(record.get(key)) is int and 0<record[key]<boot_ms for key in ('startTime','lastActivity'))
   if not previous_boot:
    require_native_closure(record['pid'])
    require_native_closure(record['ownerProcessPid'])
   history.append((entry.path,identity(observed),record['pid'],record['ownerProcessPid'],previous_boot))
 for file,observed,pid,owner_pid,previous_boot in history:
  if not previous_boot:
   require_native_closure(pid)
   require_native_closure(owner_pid)
  if identity(regular(file))!=observed: raise RuntimeError('Original invocation record changed')
 if identity(os.lstat(jobs))!=before: raise RuntimeError('Original invocation registry changed')
print('idle')
`;

/** A sealed native resource is staged once. Ordinary edits use the existing UDS. */
export async function ensureCustomerDesktopDevelopmentRuntime(staged:Staged,guest:OriginalDesktopSourceGuest,signal:AbortSignal):Promise<Handle>{
 signal.throwIfAborted();await guest.assertLive();
 const capability=getMacDevelopmentSourceCapability(),e=guest.enrollment;
 if(!capability||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(guest.sourceSessionId)||!/^admin@(10\.|192\.168\.)[0-9.]+$/.test(guest.destination)||!Number.isSafeInteger(staged.guestUid)||staged.guestUid<1||![staged.generationSha256,staged.initialGenerationSha256].every(value=>/^[a-f0-9]{64}$/.test(value)))throw Error('Signed original guest source runtime required');
 const expected=path.posix.join('/Users',e.options.sshUser,'Library/Application Support/Aglit Host Development/sources',e.options.vmId,'workspace/packages/desktop-app/dist-dev-electron/host-builds',staged.generationSha256,'desktop-app/electron/main.js');
 if(staged.entryPath!==expected)throw Error('Original staged source entry required');
 const binding=JSON.stringify({session:guest.sourceSessionId,owner:e.owner,revision:e.revision,options:e.options,ssh:guest.sshArgs,destination:guest.destination,guestUid:staged.guestUid,initial:staged.initialGenerationSha256}),key=e.options.vmId+'\0'+guest.sourceSessionId;
 const previous=sessions.get(key);if(previous){if(previous.binding!==binding)throw Error('Original source runtime binding changed');const handle=await previous.promise;await handle.assertReady();return handle;}
 const record={binding,promise:undefined as unknown as Promise<RuntimeHandle>};
 const forget=()=>{if(sessions.get(key)===record)sessions.delete(key)};
 record.promise=start(staged,guest,signal,capability,forget);sessions.set(key,record);
 try{return await record.promise}catch(error){forget();throw error;}
}
async function start(staged:Staged,guest:OriginalDesktopSourceGuest,signal:AbortSignal,capability:NonNullable<ReturnType<typeof getMacDevelopmentSourceCapability>>,forget:()=>void):Promise<RuntimeHandle>{
 const cancellation=new AbortController(),combined=AbortSignal.any([signal,cancellation.signal]);
 const assertCurrent=async()=>{combined.throwIfAborted();if(getMacDevelopmentSourceCapability()!==capability)throw Error('Signed source capability changed');await guest.assertLive();};
 const processes=new Set<ReturnType<typeof spawn>>();let tunnel:ReturnType<typeof spawn>|undefined,tunnelClosed=false,closePromise:Promise<void>|undefined;
 const stop=async(child:ReturnType<typeof spawn>)=>{if(child.exitCode!==null||child.signalCode!==null)return;const ended=new Promise<void>(resolve=>child.once('close',()=>resolve()));child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),2000);try{await ended}finally{clearTimeout(timer)}};
 const close=()=>{if(closePromise)return closePromise;closePromise=(async()=>{forget();signal.removeEventListener('abort',onAbort);cancellation.abort();await Promise.all([...processes].map(stop));})();return closePromise;};
 const onAbort=()=>{void close().catch(()=>{});};
 const descriptor=heldResource(path.join(process.resourcesPath,descriptorName),16384);let resource:any;
 try{
  resource=parseCustomerDesktopDevelopmentRuntime(JSON.parse(fs.readFileSync(descriptor.fd,'utf8')));
  const bundle=path.resolve(process.resourcesPath,'../..');
  if(!bundle.endsWith('.app')||path.dirname(process.execPath)!==path.join(bundle,'Contents/MacOS'))throw Error('Original signed development Host required');
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier \"ai.aglit.mobile\" and anchor apple generic and certificate leaf[subject.OU] = \"JXF6MR68Q8\" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',bundle],{stdio:'ignore',timeout:30000});
  descriptor.verify();
 }finally{descriptor.close();}
 const b={installationId:guest.enrollment.owner.installationId,hostBinding:guest.enrollment.owner.hostBinding,vmId:guest.enrollment.options.vmId,enrollmentRevision:guest.enrollment.revision,guestUid:staged.guestUid,sourceSessionId:guest.sourceSessionId,generationSha256:staged.generationSha256,initialGenerationSha256:staged.initialGenerationSha256,resource,zipInspection,idleInspection,nativeCloneProgram,shellOverlayProgram};
 async function rpc(action:'probe'|'ensure'|'shutdown',archive?:ReturnType<typeof heldResource>,verifyShell=false,onShutdownIssued?:()=>void){
  // A lost reverse tunnel does not revoke the captured native VM. Shutdown
  // still requires the original controller capability and live enrollment.
  const rpcSignal=action==='shutdown'?signal:combined;
  if(action==='shutdown'){rpcSignal.throwIfAborted();if(getMacDevelopmentSourceCapability()!==capability)throw Error('Signed source capability changed');await guest.assertLive()}else await assertCurrent();
  const source='const data='+JSON.stringify({...b,action,verifyShell})+';\n'+program;
  const child=spawn('/usr/bin/ssh',[...guest.sshArgs,guest.destination,guestProgram(source)],{stdio:['pipe','pipe','pipe']});processes.add(child);
  let out=Buffer.alloc(0),diagnostic='',failed=false,shutdownIssued=false,kill:ReturnType<typeof setTimeout>|undefined;
  const abort=()=>{failed=true;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),2000);};
  const timer=setTimeout(abort,300000);rpcSignal.addEventListener('abort',abort,{once:true});
  child.stdout!.on('data',chunk=>{if(out.length+chunk.length>4096){abort();return;}out=Buffer.concat([out,chunk]);
   if(action==='shutdown'&&!shutdownIssued&&out.includes(10)){try{const value=JSON.parse(out.toString('utf8'));if(Object.keys(value).sort().join(',')!=='sourceSessionId,state'||value.state!=='prepared'||value.sourceSessionId!==guest.sourceSessionId||!onShutdownIssued)throw Error();onShutdownIssued();shutdownIssued=true;child.stdin!.end(JSON.stringify({kind:'aglit-development-shutdown-v1',sourceSessionId:guest.sourceSessionId})+'\n');}catch{abort();}}
  });child.stderr!.on('data',chunk=>{if(diagnostic.length+chunk.length<=4096)diagnostic+=chunk.toString('utf8')});child.stdin!.on('error',()=>{});
  const ended=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
  try{
   let transfer:Promise<unknown>;
   if(archive){
    // pipeline owns its reader descriptor. Its error/abort cleanup must never
    // close the separate descriptor retaining native-resource admission.
    const fd=fs.openSync(path.join(process.resourcesPath,archiveName),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    let reader:ReturnType<typeof fs.createReadStream>;
    try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(fs.fstatSync(archive.fd,{bigint:true})))throw Error('Original runtime transfer identity changed');reader=fs.createReadStream('',{fd,autoClose:true,start:0,end:archive.size-1});}
    catch(error){fs.closeSync(fd);throw error;}
    transfer=pipeline(reader,child.stdin!,{signal:combined});
   }else transfer=Promise.resolve(action==='shutdown'?undefined:child.stdin!.end());
   const settled=await Promise.allSettled([ended,transfer]);if(action==='shutdown'&&shutdownIssued)return{state:'stopping'};if(failed||settled[0].status!=='fulfilled'||settled[0].value!==0||settled[1].status!=='fulfilled'){let message='Original guest development startup failed; inspect its source runtime log',code:string|undefined;try{const value=JSON.parse(diagnostic.trim());if(value.kind==='aglit-desktop-development-runtime-failed-v1'&&typeof value.message==='string'&&/^[A-Za-z][A-Za-z0-9 ;.,()-]{0,240}$/.test(value.message)){message=value.message;if(['AGLIT_GUEST_VIEWERS_ACTIVE','AGLIT_GUEST_SESSIONS_ACTIVE','AGLIT_GUEST_PROVIDER_WORK_ACTIVE','AGLIT_GUEST_IDLE_UNAVAILABLE'].includes(value.code))code=value.code}}catch{}throw Object.assign(Error(message),code?{code}:{})}archive?.verify();if(action!=='shutdown')await assertCurrent();return JSON.parse(out.toString('utf8'));}
  finally{clearTimeout(timer);if(kill)clearTimeout(kill);rpcSignal.removeEventListener('abort',abort);if(child.exitCode===null&&child.signalCode===null)await stop(child);processes.delete(child);}
 }
 signal.addEventListener('abort',onAbort,{once:true});
 try{
  await assertCurrent();
  tunnel=spawn('/usr/bin/ssh',[...guest.sshArgs,'-N','-T','-o','ExitOnForwardFailure=yes','-R','127.0.0.1:8787:127.0.0.1:8787','-R','127.0.0.1:5174:127.0.0.1:5174',guest.destination],{stdio:['ignore','ignore','pipe']});processes.add(tunnel);tunnel.stderr!.resume();tunnel.on('error',()=>{tunnelClosed=true});tunnel.once('close',()=>{tunnelClosed=true;void close().catch(()=>{})});
  let observed:any;const deadline=Date.now()+15000;
  while(Date.now()<deadline){if(tunnelClosed)throw Error('Original local source forwards are unavailable');try{observed=await rpc('probe',undefined,true);break}catch(error){combined.throwIfAborted();if(Date.now()+500>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,500));}}
  if(!observed||tunnelClosed)throw Error('Original local Public API forward did not become healthy');
  if(observed.state!=='ready'){
   let archive:ReturnType<typeof heldResource>|undefined;
   try{
    if(observed.state==='missing'||observed.state==='outdated'){
     archive=heldResource(path.join(process.resourcesPath,archiveName),512*1024**2);
     if(archive.size!==resource.bytes)throw Error('Sealed source runtime size changed');
     const digest=createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0;while(offset<archive.size){const n=fs.readSync(archive.fd,buffer,0,Math.min(buffer.length,archive.size-offset),offset);if(!n)throw Error('Source runtime archive incomplete');digest.update(buffer.subarray(0,n));offset+=n;}archive.verify();if(digest.digest('hex')!==resource.sha256)throw Error('Sealed source runtime hash changed');
    }else if(observed.state!=='installed')throw Error('Original development runtime state unavailable');
    observed=await rpc('ensure',archive);
   }finally{archive?.close();}
  }
  if(observed.state!=='ready'||! /^[a-f0-9]{64}$/.test(observed.generationSha256)||tunnelClosed)throw Error('Original source runtime readiness unavailable');
  await assertCurrent();let coldClosed=false;return Object.freeze({async assertReady(){if(tunnelClosed)throw Error('Original source forwards closed');const status=await rpc('probe');if(status.state!=='ready'||tunnelClosed)throw Error('Original source runtime is not ready');},async coldClose(){if(coldClosed)return;await guest.coldClose(async issued=>{const result=await rpc('shutdown',undefined,false,issued);if(result.state!=='stopping')throw Error('Original guest shutdown request was not confirmed')});coldClosed=true;},async close(){signal.removeEventListener('abort',onAbort);await close();}});
 }catch(error){signal.removeEventListener('abort',onAbort);await close();throw error;}
}
