#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process'),{randomUUID,createHash}=require('node:crypto');
const {parseArgs}=require('node:util');
const windows=process.platform==='win32';
function powershell(script, extra={}, timeout=15000) {
 return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script],{encoding:'utf8',windowsHide:true,timeout,env:{...process.env,...extra}}).trim()||'[]');
}
// One fresh OS snapshot per ownership check. Never cache it across mutations.
function nativeMetadata(){
 const value=powershell("$aglitWatchPorts=@($env:AGLIT_WATCH_PORTS.Split(',')|ForEach-Object {[int]$_});$aglitWatchNative=@(Get-CimInstance Win32_Process|Where-Object {$_.ExecutablePath -eq $env:AGLIT_WATCH_EXECUTABLE}|Select-Object ProcessId,ExecutablePath,CommandLine);$aglitWatchListeners=@(Get-NetTCPConnection -State Listen -LocalPort $aglitWatchPorts -ErrorAction SilentlyContinue|Select-Object LocalPort,OwningProcess);[ordered]@{native=$aglitWatchNative;listeners=$aglitWatchListeners}|ConvertTo-Json -Compress -Depth 3",
  {AGLIT_WATCH_EXECUTABLE:receipt.executable,AGLIT_WATCH_PORTS:receipt.ports.join(',')});
 if(!value||Object.keys(value).sort().join(',')!=='listeners,native'||!Array.isArray(value.native)||!Array.isArray(value.listeners)||
    value.native.some(row=>!Number.isSafeInteger(row.ProcessId)||row.ProcessId<1)||
    value.listeners.some(row=>!receipt.ports.includes(row.LocalPort)||!Number.isSafeInteger(row.OwningProcess)||row.OwningProcess<1))
  throw Error('Complete native ownership metadata required; existing processes preserved');
 return value;
}
function listenerPids(port=receipt.ports[0],metadata){
 if(windows){if(metadata)return [...new Set(metadata.listeners.filter(row=>row.LocalPort===port).map(row=>row.OwningProcess))];return [...new Set(powershell("ConvertTo-Json -Compress -InputObject @(Get-NetTCPConnection -State Listen -LocalPort $env:AGLIT_WATCH_PORT -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess)",{AGLIT_WATCH_PORT:String(port)}))];}
 try{return [...new Set(execFileSync(process.platform==='darwin'?'/usr/sbin/lsof':'lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000}).trim().split(/\s+/).filter(Boolean).map(Number))];}catch(error){if(error.status===1)return [];throw error;}
}
const {values}=parseArgs({options:{root:{type:'string'},'reload-native':{type:'boolean',default:false},'inspect-profile':{type:'boolean',default:false},once:{type:'boolean',default:false}}});
if(values.once&&!values['reload-native'])throw Error('--once requires an explicit --reload-native');
if(!values.root||!path.isAbsolute(values.root)||fs.realpathSync(values.root)!==values.root)throw Error('Canonical existing source root required');
// Upgrade installed followers whose LaunchAgent still names the shared web console.
if (!values.once && !values['inspect-profile'] &&
    /^https:\/\/console\.dev\.aglit\.ai(?:\/|$)/i.test(process.env.VITE_DEV_SERVER_URL || '')) {
 process.env.AGLIT_DEV_COMPUTER_USE_ROOT = values.root;
 void require('./dev-computer-use.cjs').run({ follower: true });
 return;
}
const nativeSelection=require('./computer-use-native-selection.cjs');
const root=values.root,receipt=nativeSelection.withNativeSelection(root,()=>nativeSelection.readSelection(root).receipt);
// Inspection may run a reviewed copy outside the projection, but only the
// receipt's original source can supply dependencies. It never compiles/reloads.
const source=values['inspect-profile']?receipt.sourceRoot:path.resolve(__dirname,'../..');
const env={...process.env,NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:source,AGLIT_DEV_COMPUTER_USE_ROOT:root};
require(path.join(source,'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment(env);
if(receipt.sourceRoot!==source)throw Error('Original source checkout required');
const {control}=require(path.join(source,'packages/cli/src/control.cjs'));
const config=path.join(root,'profile/ipc/sdk-ipc.json');
// Persist only the observer's existing events, never native child output.
const watchLogHeader='aglit-source-watch-events-v1\n',watchLogLimit=4*1024*1024;
let watchLogFd,watchLogIdentity,watchLogFailed=false;
function appendWatchLog(line){
 const file=path.join(root,'source-watch-events.log');
 const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
 const privateFile=s=>s.isFile()&&s.nlink===1&&(windows||(s.uid===process.getuid()&&!(s.mode&0o077)));
 const directory=fs.lstatSync(root);
 if(!directory.isDirectory()||directory.isSymbolicLink()||fs.realpathSync(root)!==root||!windows&&(directory.uid!==process.getuid()||directory.mode&0o077))throw Error('Private watcher root required');
 if(watchLogFd===undefined){
  let created=false;
  try{watchLogFd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR,0o600);created=true;}
  catch(error){if(error.code!=='EEXIST')throw error;const s=fs.lstatSync(file);if(s.isSymbolicLink()||!privateFile(s)||fs.realpathSync(file)!==file)throw Error('Private watcher log required');watchLogFd=fs.openSync(file,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0));}
  const s=fs.fstatSync(watchLogFd),entry=fs.lstatSync(file);
  if(!privateFile(s)||entry.isSymbolicLink()||!same(s,entry)||fs.realpathSync(file)!==file)throw Error('Watcher log identity differs');
  if(created)fs.writeSync(watchLogFd,watchLogHeader,0);
  if(windows)powershell("$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$trusted=@($sid,'S-1-5-18','S-1-5-32-544');foreach($item in @($env:AGLIT_WATCH_LOG_ROOT,$env:AGLIT_WATCH_LOG_FILE)){$acl=[IO.File]::GetAccessControl($item);if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Watcher log owner differs'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and ([int64]$rule.FileSystemRights -band 852310)){throw 'Watcher log permissions differ'}}};'true'",{AGLIT_WATCH_LOG_ROOT:root,AGLIT_WATCH_LOG_FILE:file},2000);
  if(!created){const header=Buffer.alloc(Buffer.byteLength(watchLogHeader));fs.readSync(watchLogFd,header,0,header.length,0);if(header.toString()!==watchLogHeader)throw Error('Watcher log format differs');}
  watchLogIdentity=s;
 }
 const s=fs.fstatSync(watchLogFd),entry=fs.lstatSync(file);
 if(!privateFile(s)||entry.isSymbolicLink()||!same(s,entry)||!same(s,watchLogIdentity)||fs.realpathSync(file)!==file)throw Error('Watcher log changed');
 const text=Buffer.from(line.replace(/[\r\n\x00-\x1f\x7f]/g,' '));
 let end=Math.min(text.length,4095);
 if(end<text.length)while(end>0&&(text[end]&0xc0)===0x80)end--;
 const event=Buffer.concat([text.subarray(0,end),Buffer.from('\n')]);
 let offset=s.size;
 if(s.size+event.length>watchLogLimit){const header=watchLogHeader+'[source-watch] Earlier events discarded at private log size limit\n';fs.ftruncateSync(watchLogFd,0);fs.writeSync(watchLogFd,header,0);offset=Buffer.byteLength(header);}
 fs.writeSync(watchLogFd,event,0,event.length,offset);
}
// Read by the project page (Dev build status). One small private file per profile.
const writeStatus=fields=>{try{const file=path.join(root,'source-watch-status.json');fs.writeFileSync(file+'.tmp',JSON.stringify({...fields,source,watcher_pid:process.pid,at:new Date().toISOString()}),{mode:0o600});fs.renameSync(file+'.tmp',file);}catch{/* Status is best effort; the event log remains. */}};
const log=value=>{
 const line='[source-watch] '+new Date().toISOString()+' '+value;
 console.log(line);
 if(watchLogFailed)return;
 try{appendWatchLog(line);}catch{watchLogFailed=true;if(watchLogFd!==undefined){try{fs.closeSync(watchLogFd);}catch{}watchLogFd=undefined;}console.warn('[source-watch] Private event log unavailable; console logging continues');}
};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
if(values['inspect-profile']){
 void (async()=>{const {state,metadata}=await replacementAdmission(true);const originals=originalPids(metadata),listeners=listenerPids(undefined,metadata);
  console.log(JSON.stringify({source,profile:receipt.profile,pid:state?.pid,busy:state?.busy,originalPids:originals,listenerPids:listeners,ready:Boolean(state&&originals.includes(state.pid)&&listeners.length===1&&listeners[0]===state.pid)}));
 })().catch(error=>{console.error(error.message);process.exitCode=1;});
}else startWatcher();
function startWatcher(){
const {readDevelopmentInputs}=require(path.join(source,'scripts/dev/development-source-inputs.cjs'));
const {developmentSourceRevisionFile,publishDevelopmentSourceRevision}=require('./publish-development-source-revision.cjs');
const gitDirectory=path.join(source,'.git');
const ownsGitCheckout=fs.lstatSync(gitDirectory,{throwIfNoEntry:false})?.isDirectory()===true;
const sourceRevisionPath=path.join(source,developmentSourceRevisionFile);
let pending=true,running=false,closing=false,timer,launcher;
let lastVerifiedWindowMode=null;
// Local Dev always follows source changes: each change builds a candidate
// generation beside the running app and replaces it through the guarded
// native update path. --once bounds a single explicit update.
const followNativeChanges = !values.once;
let nativeReloadRequested = values['reload-native'] || followNativeChanges;
let servingInputs=null,buildingInputs=null,adoptedHashes=null;
// When another agent's uncommitted work breaks the working-tree build, the
// long-running watcher builds the branch's committed tree instead
// (committed-source-snapshot.cjs). Its graph is tracked under checkout paths so
// later working-tree edits still trigger a normal rebuild.
const committedSource=path.join(root,'committed-source');
const toCheckoutPath=file=>file.startsWith(committedSource+path.sep)?path.join(source,path.relative(committedSource,file)):file;
const toCheckoutInputs=inputs=>inputs&&new Set([...inputs].map(toCheckoutPath));
const toCheckoutHashes=hashes=>Object.fromEntries(Object.entries(hashes).map(([file,hash])=>[toCheckoutPath(file),hash]));
function committedSourceOf(directory){try{return JSON.parse(fs.readFileSync(path.join(directory,'committed-source.json'),'utf8')).commit;}catch{return null;}}
const pendingFiles=new Set();
const ownedGenerations=[];
function reclaim(directory){
 const base=path.join(root,'watched-generations');
 if(path.dirname(directory)!==base||!ownedGenerations.includes(directory)||fs.lstatSync(directory).isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Owned inactive generation required');
 if(process.platform==='darwin')require('./computer-use-generation-slots.cjs').retire(root,directory,source);
 else {
  if(require('./computer-use-generation-slots.cjs').controllerSelected(root,directory))throw Error('Selected Pipeline controller generation preserved');
  fs.rmSync(directory,{recursive:true});
 }
 ownedGenerations.splice(ownedGenerations.indexOf(directory),1);
}
try {
 const entry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
 servingInputs=toCheckoutInputs(readDevelopmentInputs(path.resolve(path.dirname(entry),'../../source-inputs.json')));
} catch { /* Older generations acquire their graph on the next successful compilation. */ }
// A profile has one watcher owner. A recovery lock serializes stale-owner
// cleanup; an existing/live PID is always preserved, including PID reuse.
const lock=path.join(root,'source-watch.json'),recovery=lock+'.recovery';
const ownership={pid:process.pid,id:randomUUID(),source,followsNative:followNativeChanges};
function alive(pid){try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}
function claim(file){
 const temporary=file+'.'+ownership.id;
 fs.writeFileSync(temporary,JSON.stringify(ownership),{flag:'wx',mode:0o600});
 try{fs.linkSync(temporary,file);return true;}catch(error){if(error.code==='EEXIST')return false;throw error;}
 finally{fs.unlinkSync(temporary);}
}
function acquire(){
 if(claim(lock))return true;
 try{if(!claim(recovery))throw Object.assign(Error('Recovery owned'),{code:'EEXIST'});}
 catch(error){
  if(error.code!=='EEXIST')throw error;
  let stale;try{stale=JSON.parse(fs.readFileSync(recovery,'utf8'));}catch{return false;}
  if(!Number.isSafeInteger(stale.pid)||stale.pid<=0||alive(stale.pid))return false;
  if(JSON.parse(fs.readFileSync(recovery,'utf8')).id!==stale.id)return false;
  fs.unlinkSync(recovery);
  return acquire();
 }
 try{
  let owner;try{owner=JSON.parse(fs.readFileSync(lock,'utf8'));}catch(error){if(error.code==='ENOENT')return acquire();return false;}
  if(!Number.isSafeInteger(owner.pid)||owner.pid<=0||alive(owner.pid))return false;
  fs.unlinkSync(lock);
  return claim(lock);
 }finally{if(JSON.parse(fs.readFileSync(recovery,'utf8')).id===ownership.id)fs.unlinkSync(recovery);}
}
if(!acquire()){log('Existing source watcher preserved');process.exit(0);}
process.on('exit',()=>{try{if(JSON.parse(fs.readFileSync(lock,'utf8')).id===ownership.id)fs.unlinkSync(lock);}catch{}});
function fileHash(file){
 try{return createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function unchanged(file){return adoptedHashes && Object.hasOwn(adoptedHashes,file) && adoptedHashes[file]===fileHash(file);}
function controlInputKey(file){const normalized=path.normalize(file);return windows?normalized.toLowerCase():normalized;}
function isExtraControlNoisePath(file){
 if(typeof file!=='string'||!file.length||file.length>32768||file.includes('\0')||!path.isAbsolute(file))return false;
 const relative=path.relative(source,file);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))return false;
 const name=path.basename(file);
 return /^\.sync-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(name)||
  /\.(?:test|spec|fixture)\.[cm]?[jt]sx?$/i.test(name);
}
function inputHashes(inputs,base=source){
 const files=new Set(inputs),directInputKeys=new Set([...files].map(controlInputKey));
 const scan=directory=>{for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  if(['node_modules','dist','.git'].includes(entry.name))continue;
  const file=path.join(directory,entry.name);
  if(entry.isDirectory())scan(file);else if(entry.isFile()&&(!isExtraControlNoisePath(file)||directInputKeys.has(controlInputKey(file))))files.add(file);
 }};
 // Compiler scripts and schemas are control inputs, although esbuild does not
 // list its own configuration in the application import graph.
 for(const relative of ['packages/desktop-app/scripts','packages/desktop-app/shared','packages/desktop-app/api/src','packages/pipeline-app/src','packages/pipeline-app/scripts','packages/types/schema'])scan(path.join(base,relative));
 if(!ownsGitCheckout)files.add(path.join(base,developmentSourceRevisionFile));
 files.add(__filename);files.add(path.join(base,'scripts/dev/computer-use-generation-slots.cjs'));files.add(path.join(base,'scripts/dev/run-computer-use.cjs'));files.add(path.join(base,'scripts/dev/native-source-module-loader.cjs'));files.add(path.join(base,'scripts/dev/shared-stack-prerequisites.cjs'));
 return Object.fromEntries([...files].sort().map(file=>[file,fileHash(file)]));
}
function currentSourceMatches(state){
 if(!servingInputs)return false;
 if (process.env.AGLIT_DEV_REQUIRE_LOCAL_RENDERER === '1' &&
     state?.sourceRendererOrigin !== new URL(process.env.VITE_DEV_SERVER_URL).origin) return false;
 try{const entry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
  if(state?.sourceEntry!==entry)return false;
  const saved=JSON.parse(fs.readFileSync(path.resolve(path.dirname(entry),'../../source-input-hashes.json'),'utf8'));
  const actual=inputHashes(servingInputs),keys=Object.keys(actual);
  // A confirmed route HMR is just as current as the native build's initial
  // bytes. Global/unregistered changes have no such proof and need restart.
  return keys.length===Object.keys(saved).length&&keys.every(file=>
   saved[file]===actual[file]||state.sourceApi?.version===1&&state.sourceApi.applied?.[file]===actual[file]);
 }catch{return false;}
}
const changedDuringBuild=new Set();
function isBuildControl(file){
 const relative=path.relative(source,file).split(path.sep).join('/');
 // Registered API handlers get the first chance to confirm hot adoption in
 // rebuild(). Global API/shared controller changes must never remain stale just
 // because source-mode bundling deliberately externalizes their modules.
 return ['scripts/dev/watch-computer-use.cjs','scripts/dev/run-computer-use.cjs','scripts/dev/native-source-module-loader.cjs','scripts/dev/shared-stack-prerequisites.cjs'].includes(relative) || relative.startsWith('packages/desktop-app/scripts/') || relative.startsWith('packages/desktop-app/shared/') ||
  relative.startsWith('packages/desktop-app/api/src/') || relative.startsWith('packages/pipeline-app/src/') || relative.startsWith('packages/pipeline-app/scripts/') || relative.startsWith('packages/types/schema/');
}
// True while the last working-tree compile failed (Dev serves the committed
// fallback or nothing new). Any watched edit may be the fix, including shared
// package prerequisites outside the native graph, so each one retries it.
let workingTreeFailed=false;
// Shared packages compiled by prepareSharedStack() before the native build.
// They only matter here while the working tree fails; otherwise renderer edits
// stay on Vite Fast Refresh without a native rebuild or a log line.
const prerequisiteRoots=['packages/shared-ui/src','packages/runtime-ui/src/management','packages/runtime-ui/scripts','scripts/sync','packages/host-app/schema'];
const isPrerequisiteOnly=file=>{const relative=path.relative(source,file).split(path.sep).join('/');return prerequisiteRoots.some(root=>relative===root||relative.startsWith(root+'/'));};
// The app requires @aglit-ai/runtime-api from its compiled dist at runtime, outside
// the native bundle graph, and each rebuild recompiles that dist. Without this, edits
// to runtime-api src were logged as unused and the running app kept stale code until
// an unrelated change forced a rebuild.
const runtimeLoadedPackage=file=>{
 const relative=path.relative(source,file).split(path.sep).join('/');
 return /^packages\/runtime-api\/(?:src|provider)\//.test(relative) &&
  /\.(?:ts|tsx|mts|cts|js|cjs|mjs)$/.test(relative) && !/\.(?:test|spec)\.[^/]+$/.test(relative);
};
function affectsGeneration(file){
 if(workingTreeFailed)return true;
 if(!ownsGitCheckout&&path.normalize(file)===sourceRevisionPath)return true;
 if(!servingInputs&&!buildingInputs)return true;
 const normalized=path.normalize(file);
 if(servingInputs?.has(normalized)||buildingInputs?.has(normalized))return true;
 if(runtimeLoadedPackage(normalized))return true;
 if(isExtraControlNoisePath(normalized)){
  // Preserve a Windows case alias of an actual graph input as well.
  const key=controlInputKey(normalized);
  return windows&&[servingInputs,buildingInputs].some(inputs=>inputs&&[...inputs].some(input=>controlInputKey(input)===key));
 }
 return isBuildControl(file);
}

// Build output is forwarded unchanged; its tail is kept so the project page
// can show why a build failed (compileErrorDetail).
function command(args,buildEnv,cwd=source){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd,env:buildEnv,stdio:['ignore','pipe','pipe'],windowsHide:true});let tail='';
 for(const [from,to] of [[child.stdout,process.stdout],[child.stderr,process.stderr]])from.on('data',chunk=>{to.write(chunk);tail=(tail+chunk).slice(-32768);});
 child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Object.assign(Error('Source compilation failed ('+code+')'),{code:'AGLIT_SOURCE_COMPILE_FAILED',detail:compileErrorDetail(tail)})));});}
function compileErrorDetail(output){
 const lines=String(output).replace(/\x1b\[[0-9;]*m/g,'').split('\n').map(line=>line.trimEnd()).filter(line=>/error TS\d+|\[ERROR\]|\berror:|Error: |ERR_[A-Z_]+|Cannot find module/i.test(line));
 return [...new Set(lines)].slice(0,12).join('\n').slice(0,4000)||undefined;
}
// Each native process has its own authenticated socket; the shared descriptor can
// point at a newer process that failed to acquire the API listener.
async function nativeControl(endpoint,action){
 const net=require('node:net'),crypto=require('node:crypto');
 if(windows){
  // Windows named pipes are authenticated by the same private native SDK client.
  // Never select a guessed pipe or retire a PID from a different descriptor.
  if(JSON.parse(fs.readFileSync(config,'utf8')).endpoint!==endpoint)throw Error('Native pipe descriptor changed');
  return control(config,action);
 }
 const stat=fs.lstatSync(endpoint);if(!stat.isSocket()||stat.uid!==process.getuid())throw Error('Native socket owner differs');
 const token=JSON.parse(fs.readFileSync(config,'utf8')).token;
 return new Promise((resolve,reject)=>{const socket=net.createConnection(endpoint),id=crypto.randomUUID();let buffer='',authenticated=false,settled=false;
  const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timeout);socket.destroy();error?reject(error):resolve(value);};
  const timeout=setTimeout(()=>finish(Error('Native update command timed out')),10000);
  socket.once('error',e=>finish(e));socket.once('close',()=>{if(!settled)finish(Error('Native update acknowledgement missing'));});
  socket.once('connect',()=>socket.write(JSON.stringify({type:'handshake',token})+'\n'));
  socket.on('data',chunk=>{buffer+=chunk;if(buffer.length>262144)return finish(Error('Native response too large'));let n;
   while((n=buffer.indexOf('\n'))>=0){let reply;try{reply=JSON.parse(buffer.slice(0,n));}catch{return finish(Error('Invalid native response'));}buffer=buffer.slice(n+1);
    if(!authenticated){if(reply.type!=='handshake'||reply.ok!==true||reply.version!==1)return finish(Error('Native authentication rejected'));authenticated=true;socket.write(JSON.stringify({id,request:{method:'POST',path:'/computer-use/control',body:{action}}})+'\n');}
    else {
     if(reply.id!==id)return finish(Error('Native update '+action+' response identity differs'));
     if(reply.ok!==true){
      const detail=typeof reply.error==='string'?reply.error.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,240):'';
      return finish(Error('Native update '+action+' rejected'+(detail?': '+detail:'')));
     }
     finish(null,reply.result);
    }
   }
  });
 });
}
async function retire(expected, beforePrepare){
 const admitted=await replacementAdmission();
 if(admitted?.pid!==expected?.pid||admitted?.sourceEntry!==expected?.sourceEntry)
  throw Error('Serving generation changed before native retirement');
 for(const pid of admitted?[admitted.pid]:[]){
  const prefix='sdk-'+pid.toString(36)+'-',dir=path.dirname(config);
  const matches=fs.readdirSync(dir).filter(name=>name.startsWith(prefix)&&name.endsWith('.sock'));
  let endpoint;
  if(windows){
   if(originalPids().length!==1)throw Error('Multiple source processes require original-owner reconciliation');
   endpoint=JSON.parse(fs.readFileSync(config,'utf8')).endpoint;
  }else if(matches.length===1)endpoint=path.join(dir,matches[0]);
  else if(matches.length===0){
   // Older source runtimes expose one fixed socket. Authenticate it normally,
   // then require update-status to identify this exact original PID below.
   const descriptor=JSON.parse(fs.readFileSync(config,'utf8')),legacy=path.join(dir,'sdk.sock');
   if(descriptor.endpoint!==legacy)throw Error('Original process has no verified native control socket; preserving it');
   endpoint=legacy;
  }else throw Error('Original process has no unique native control socket; preserving it');
  // Only the authenticated native owner can confirm that replacement is safe.
  // An unavailable controller leaves ownership unknown, so preserve the app
  // until update-prepare confirms shutdown.
  let deferredSince=0,deferredReason='',deferredLoggedAt=0;
  for(;;){if(closing)throw Error('Watcher closing');const state=await nativeControl(endpoint,'update-status');
   if(state.supported!==true||state.pid!==pid||state.sourceEntry!==expected.sourceEntry||typeof state.busy!=='boolean')throw Error('Original source process changed');
   // Preparation retires idle resident providers before checking for executing work.
   await beforePrepare(pid);
   const result=await nativeControl(endpoint,'update-prepare');if(result.pid!==pid)throw Error('Source process changed');
   if(!result.quitting&&result.activation==='next-launch')throw Object.assign(Error('Native update prepared for next launch; running app preserved'),{code:'AGLIT_NATIVE_UPDATE_DEFERRED'});
   if(!result.quitting){
    const summary=typeof result.busyReason==='string'&&result.busyReason.trim()?result.busyReason:'native update preparation has not confirmed shutdown';
    const detail=typeof result.busyDetail==='string'?result.busyDetail.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,1000):'';
    const reason=detail?summary+': '+detail:summary;
    deferredSince||=Date.now();
    // One line per reason, then one a minute: this loop used to write a line every 2 s.
    if(reason!==deferredReason||Date.now()-deferredLoggedAt>=60000){log('Native reload deferred: '+reason);deferredReason=reason;deferredLoggedAt=Date.now();}
    // 'building' keeps the project page's reader working; the message says why it waits.
    writeStatus({state:'building',deferred_since:new Date(deferredSince).toISOString(),message:'Built; waiting for the running Dev app: '+reason});
    await wait(2000);continue;}
   // update-prepare confirmed no active work and agreed to quit. If its own
   // shutdown path then hangs or throws (an old build's bug), waiting forever
   // pins every future update to that old build. Send SIGTERM once after the
   // grace period, then fail loudly instead of retrying silently.
   const deadline=Date.now()+60000;let terminatedAt=0;for(;;){if(closing)throw Error('Watcher closing');try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
    if(!terminatedAt&&Date.now()>deadline){log('Original process '+pid+' confirmed quit but did not exit in 60s; sending SIGTERM');try{process.kill(pid,'SIGTERM');}catch(e){if(e.code!=='ESRCH')throw e;}terminatedAt=Date.now();}
    if(terminatedAt&&Date.now()-terminatedAt>30000){writeStatus({state:'error',message:'Running Dev app (pid '+pid+') agreed to quit but did not exit after SIGTERM; update blocked'});throw Error('Original process '+pid+' did not exit after SIGTERM; update blocked');}
    await wait(250);}break;
  }
 }
 const survivingOriginals=originalPids().filter(alive);
 log('Replacement launch decision: live originals='+survivingOriginals.length+'; '+(survivingOriginals.length?'awaiting verified source readiness':'starting owned candidate'));
 return survivingOriginals.length > 0;
}
let retryDelay=1000,failedCommittedSource=null;
const sourceDebounceMs=5000;
let manualRebuildPending=false;
// A busy shared checkout can invalidate a long build on every pass. Keep
// coalescing edits during the cooldown, but never delay manual or cold starts.
let retryAfter=0,retryOwner;
function scheduleRebuild(delay=sourceDebounceMs){
 clearTimeout(timer);
 const remaining=retryAfter-performance.now();
 if(remaining>0&&retryOwner&&alive(retryOwner))delay=Math.max(delay,remaining);
 timer=setTimeout(rebuild,manualRebuildPending?0:delay);
}
const candidateReadinessMs=90000;
// Dev runs on this checkout's installed packages. A lockfile change (a newer bundled
// Claude Code or Codex, a new workspace link) reaches Dev only after an install, so
// install whenever the lockfile differs from the one last installed here.
const dependencyStamp=path.join(source,'node_modules','.aglit-dev-lockfile.sha256');
async function syncWorkspaceDependencies(){
 if(values['inspect-profile'])return;
 const lockfile=path.join(source,'pnpm-lock.yaml');
 if(!fs.existsSync(lockfile)||!fs.existsSync(path.join(source,'node_modules')))return;
 const hash=createHash('sha256').update(fs.readFileSync(lockfile)).digest('hex');
 let installed='';
 try{installed=fs.readFileSync(dependencyStamp,'utf8').trim();}catch{}
 if(installed===hash)return;
 const {nativePackageManager}=require('../deploy/native-package-manager.cjs'),pm=nativePackageManager('pnpm');
 const args=[...pm.args,'install','--frozen-lockfile','--prefer-offline'];
 log('Lockfile changed since the last install; installing workspace packages');
 writeStatus({state:'building',message:'Installing workspace packages from the lockfile'});
 const started=Date.now();
 const result=await new Promise(resolve=>{
  const child=spawn(pm.executable,args,{cwd:source,env:process.env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  let tail='';const keep=chunk=>{tail=(tail+chunk).slice(-4000);};
  child.stdout.on('data',keep);child.stderr.on('data',keep);
  child.on('error',error=>resolve({code:null,tail:String(error.message)}));
  child.on('close',code=>resolve({code,tail}));
 });
 if(result.code!==0){
  // Keep building with the packages already installed; the next build retries.
  log('Workspace package install failed (exit '+result.code+'); building with the installed packages: '+result.tail.trim().split('\n').slice(-6).join(' | '));
  return;
 }
 fs.writeFileSync(dependencyStamp,hash+'\n');
 log('Installed workspace packages from the lockfile in '+Math.round((Date.now()-started)/1000)+' s');
}
const launchEnvFor=directory=>({...env,AGLIT_DEV_RUNTIME_ROOT_BASE:path.join(directory,'runtime-emulation'),VITE_DEV_SERVER_URL:process.env.VITE_DEV_SERVER_URL||'http://127.0.0.1:58884/remote-access/',VITE_DESKTOP_APP_PORT:process.env.VITE_DESKTOP_APP_PORT||'58884',AGLIT_DEV_CAPTURE_STARTUP:'1'});
const launchArgsFor=entry=>[path.join(source,'scripts/dev/run-computer-use.cjs'),'--root',root,'--entry',entry,'--executable',receipt.executable,'--port',String(receipt.ports[0])];
const selectedSourceEntry=()=>JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
async function launchOwned(args,launchEnv){
 // A bounded update must not leave its native app attached to a harness's
 // console/pipes: ending that console can otherwise terminate the app too.
 const output=values.once?fs.openSync(path.join(root,'source-native.log'),'a',0o600):undefined;
 const deadline=performance.now()+10000;
 let waitingForLauncher=false;
 try{
  while(!closing){
   try{launcher=nativeSelection.withNativeSelection(root,()=>{
    nativeSelection.assertReceipt(root,receipt);
    if(!windows)nativeSelection.assertNoLaunch(root);
    return spawn(process.execPath,args,{cwd:source,env:launchEnv,stdio:values.once?['ignore',output,output]:'inherit',detached:values.once,windowsHide:true});
   });break;}catch(error){
    if(error.code!=='AGLIT_NATIVE_LAUNCH_BUSY'||performance.now()>=deadline)throw error;
    if(!waitingForLauncher){waitingForLauncher=true;log('Waiting for previous Dev launcher to release native admission');}
    await wait(Math.min(250,Math.max(0,deadline-performance.now())));
   }
  }
  if(closing)return;
 }
 finally{if(output!==undefined)fs.closeSync(output);}
 const ownedLauncher=launcher;
 launcher.on('exit',()=>{
  // Only this observer's exact child may request recovery. During a normal
  // generation replacement the in-progress rebuild already owns admission.
  if(closing||values.once||running||launcher!==ownedLauncher)return;
  pending=true;nativeReloadRequested=true;clearTimeout(timer);
  log('Owned native launcher exited; checking original source before recovery');
  scheduleRebuild();
 });
 launcher.on('error',e=>log('Launch failed: '+e.message));
 if(values.once)launcher.unref();
}
async function remoteSessionsReady({httpBaseUrl,token}){
 try{
  const base=new URL(httpBaseUrl);
  if(base.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(base.hostname)||typeof token!=='string'||!token)return false;
  const response=await fetch(new URL('/system/security/remote-sessions',base),{headers:{'x-aglit-sdk-authorization':token},redirect:'error',signal:AbortSignal.timeout(5000)});
  const ready=response.ok;
  await response.body?.cancel();
  return ready;
 }catch{return false;}
}
// Returns the serving PID once the exact native owner of entry answers, or null.
async function awaitServing(entry,directory,requestedWindowMode){
 const deadline=Date.now()+candidateReadinessMs;let windowRestoredDuringStartup=false;
 while(Date.now()<deadline&&!closing){const {state,metadata}=await inspectCurrent(true);if(state){const owners=listenerPids(undefined,metadata);if(state.sourceEntry!==entry||owners.length!==1||owners[0]!==state.pid){await wait(1000);continue;}
  // Show the already-requested window as soon as its exact native owner can
  // answer. Waiting for renderer readiness first throttles its hidden load.
  if(requestedWindowMode==='headed'&&!windowRestoredDuringStartup){
   const restored=await control(config,'window',{mode:'headed'});
   if(restored.mode!=='headed'||restored.windowVisible!==true)throw Error('Replacement window visibility pending');
   windowRestoredDuringStartup=true;log('Restored headed window during native startup');
  }
  const descriptor=JSON.parse(fs.readFileSync(config,'utf8'));
  if(!await remoteSessionsReady(descriptor)){await wait(1000);continue;}
  log('Running watched generation PID '+state.pid+' from '+directory);
  return state.pid;}await wait(1000);}
 return null;
}
// An owned candidate launch stays recorded until it serves. A candidate that
// never becomes ready (for example its source threw during load) must not stay
// selected: it holds a generation slot and leaves a native process whose
// control never answers, so every later admission refuses. The record lets this
// watcher, or a restarted one, stop exactly that launch and restore the
// generation it replaced.
const candidateFile=path.join(root,'source-candidate-launch.json');
function readCandidateLaunch(){
 try{const value=JSON.parse(fs.readFileSync(candidateFile,'utf8'));
  return value?.kind==='aglit-source-candidate-launch-v1'&&value.source===source&&typeof value.entry==='string'&&Number.isSafeInteger(value.launchedAt)?value:null;
 }catch{return null;}
}
function writeCandidateLaunch(record){fs.writeFileSync(candidateFile+'.tmp',JSON.stringify({kind:'aglit-source-candidate-launch-v1',source,...record}),{mode:0o600});fs.renameSync(candidateFile+'.tmp',candidateFile);}
function clearCandidateLaunch(){fs.rmSync(candidateFile,{force:true});}
function processStartedAt(pid){
 let elapsed;try{elapsed=execFileSync('/bin/ps',['-p',String(pid),'-o','etime='],{encoding:'utf8',timeout:5000}).trim();}catch(error){if(error.status===1)return null;throw error;}
 const match=/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(elapsed);if(!match)throw Error('Source process start time unavailable; existing process preserved');
 const [,days,hours,minutes,seconds]=match.map(value=>Number(value||0));
 return Date.now()-(((days*24+hours)*60+minutes)*60+seconds)*1000;
}
async function recoverNeverReadyCandidate(){
 if(windows)return false;
 const record=readCandidateLaunch();if(!record)return false;
 if(selectedSourceEntry()!==record.entry){clearCandidateLaunch();return false;}
 if(Date.now()<record.launchedAt+candidateReadinessMs)return false;
 // A candidate whose own control answers is serving, however slowly.
 try{const state=await control(config,'update-status');if(state?.supported===true&&state.sourceEntry===record.entry&&originalPids().includes(state.pid)){clearCandidateLaunch();return false;}}catch{}
 const pids=originalPids();
 for(const pid of pids){const started=processStartedAt(pid);if(started!==null&&started<record.launchedAt-5000)throw Error('Source process predates the recorded candidate launch; existing process preserved');}
 for(const port of receipt.ports)if(listenerPids(port).some(pid=>!pids.includes(pid)))throw Error('Unknown source listener owner; existing processes preserved');
 const restore=typeof record.previousEntry==='string'&&record.previousEntry!==record.entry&&fs.existsSync(record.previousEntry)?record.previousEntry:null;
 log('Candidate '+path.relative(root,record.entry)+' never became ready; stopping it'+(restore?' and restoring '+path.relative(root,restore):''));
 const stop=async(signal,ms)=>{for(const pid of pids.filter(alive))try{process.kill(pid,signal);}catch(error){if(error.code!=='ESRCH')throw error;}
  const until=Date.now()+ms;while(pids.some(alive)&&Date.now()<until)await wait(250);};
 await stop('SIGTERM',20000);
 if(pids.some(alive))await stop('SIGKILL',10000);
 if(pids.some(alive))throw Error('Never-ready candidate did not exit; selection preserved');
 if(record.commit)failedCommittedSource=record.commit;
 if(restore){
  const directory=path.resolve(path.dirname(restore),'../..');
  await command([...launchArgsFor(restore),'--prepare-only'],launchEnvFor(directory));
  clearCandidateLaunch();
  log('Restored selection to previous generation; relaunching it');
  await launchOwned(launchArgsFor(restore),launchEnvFor(directory));
  const pid=await awaitServing(restore,directory,lastVerifiedWindowMode);
  if(!pid)throw Error('Restored generation readiness pending; inspect source startup logs');
  servingInputs=null;adoptedHashes=null;
  try{servingInputs=toCheckoutInputs(readDevelopmentInputs(path.join(directory,'source-inputs.json')));}catch{}
  const commit=committedSourceOf(directory);
  writeStatus({state:'serving',serving:commit?'committed':'working-tree',commit:commit??undefined,app_pid:pid,message:'Candidate never became ready; previous generation restored'});
 }else clearCandidateLaunch();
 return true;
}
async function rebuild(){
 if(running||closing)return;
 running=true;pending=false;manualRebuildPending=false;
 retryAfter=0;retryOwner=undefined;
 let directory,prepared=false,servingGeneration;
 try{
  if(closing)return;
  const queued=new Set(pendingFiles);pendingFiles.clear();
  // Compare only a confirmed serving generation, never a prepared candidate.
  // While the working tree fails, matching the serving (committed) bytes is
  // no reason to skip: a revert to the committed content can be the fix.
  if(queued.size && !workingTreeFailed && [...queued].every(unchanged)){
   log('Source bytes unchanged; keeping running app');return;
  }
  if(queued.size){
   const state=await current(true);
   if(state?.sourceApi?.version===1 && [...queued].every(file=>
     Object.hasOwn(state.sourceApi.applied,file) && state.sourceApi.applied[file]===fileHash(file))){
    log('Native API handlers adopted source; preserving chats, approvals and connections');return;
   }
  }
  if(await recoverNeverReadyCandidate())
   throw Object.assign(Error('Never-ready candidate stopped; waiting for a source change'),{code:'AGLIT_CANDIDATE_NEVER_READY'});
  servingGeneration=await replacementAdmission();
  // A failed preparation can leave an unused candidate selected while the
  // original app still serves. Restore selection through this watcher's normal
  // launcher before reclaiming that candidate; never retire a native reference.
  if(process.platform==='darwin' && servingGeneration?.sourceEntry){
   const selectedEntry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
   const generations=require('./computer-use-generation-slots.cjs');
   const abandoned=generations.slots(root).find(slot=>selectedEntry===path.join(slot,'desktop-app/electron/main.js'));
   if(abandoned && selectedEntry!==servingGeneration.sourceEntry){
    generations.nativeClosed(abandoned);
    const currentServing=await replacementAdmission();
    if(currentServing?.pid!==servingGeneration.pid || currentServing.sourceEntry!==servingGeneration.sourceEntry)
     throw Error('Serving generation changed before selection recovery');
    await command([path.join(source,'scripts/dev/run-computer-use.cjs'),'--root',root,
     '--entry',servingGeneration.sourceEntry,'--executable',receipt.executable,
     '--port',String(receipt.ports[0]),'--prepare-only'],env);
    log('Restored selection to original serving generation; unused candidate can be reclaimed');
   }
  }
  directory=process.platform==='darwin'
   ? require('./computer-use-generation-slots.cjs').allocate(root,source,{pid:servingGeneration?.pid??null,sourceEntry:servingGeneration?.sourceEntry??null})
   : path.join(root,'watched-generations',randomUUID());
  if(!ownedGenerations.includes(directory))ownedGenerations.push(directory);
  log('Compiling current checkout; running app remains available');
  writeStatus({state:'building'});
  await syncWorkspaceDependencies();
  const inputFile=path.join(directory,'source-inputs.json');
  const buildEnv={...env,AGLIT_DEV_SOURCE_API:'1',AGLIT_DEV_SOURCE_INPUTS_FILE:inputFile,AGLIT_ELECTRON_DIST_DIR:directory,AGLIT_SKIP_ELECTRON_TYPE_CHECK:'1'};
  const compile=async base=>{
   await command(['-e',"require('./scripts/dev/shared-stack-prerequisites.cjs').prepareSharedStack({publicApi:false,web:false})"],buildEnv,base);
   // These generators finished before native compilation reads its inputs.
   changedDuringBuild.clear();
   for(const script of ['build-electron-main.js','build-mcp-stdio-server.js','sync-runtime-scripts.js'])await command([path.join(base,'packages/desktop-app/scripts',script)],buildEnv,base);
  };
  let buildBase=source,fallbackCommit=null,workingTreeDetail,servingPid;
  try{await compile(source);workingTreeFailed=false;}
  catch(error){
   if(values.once||closing||error.code!=='AGLIT_SOURCE_COMPILE_FAILED')throw error;
   workingTreeFailed=true;workingTreeDetail=error.detail;
   if(servingGeneration){
    const commit=servingGeneration.sourceEntry&&committedSourceOf(path.resolve(path.dirname(servingGeneration.sourceEntry),'../..'));
    const message='Working-tree build failed; running generation preserved until a source change';
    writeStatus({state:'serving',serving:commit?'committed':'working-tree',commit:commit??undefined,app_pid:servingGeneration.pid,message,detail:error.detail});
    throw Object.assign(Error(message),{code:'AGLIT_WORKING_TREE_BUILD_REJECTED'});
   }
   // A follower folder (push-dev-source.cjs) already is committed source and has no
   // Git to take a snapshot from: wait for the next pushed commit instead of retrying.
   if(!fs.existsSync(path.join(source,'.git')))
    throw Object.assign(Error('Source compilation failed; this folder follows commits, so there is no committed fallback. Waiting for a source change'),{code:'AGLIT_COMMITTED_SOURCE_CURRENT',detail:error.detail});
   // Cold start can still use committed source. The working-tree build is
   // retried on the next change.
   const commit=execFileSync('/usr/bin/git',['-C',source,'rev-parse','--verify','HEAD^{commit}'],{encoding:'utf8'}).trim();
   fs.rmSync(inputFile,{force:true});
   if(commit===failedCommittedSource)
    throw Object.assign(Error('Working-tree build failed; committed source '+commit.slice(0,10)+' also fails to build; waiting for a source change'),{code:'AGLIT_COMMITTED_SOURCE_CURRENT',detail:error.detail,commit});
   const message='Working-tree build failed; preparing committed source '+commit.slice(0,10)+' while the existing app serves';
   log(message);
   writeStatus({state:'building',message,detail:workingTreeDetail});
   const {prepareCommittedSource}=require('./committed-source-snapshot.cjs');
   const {snapshot}=prepareCommittedSource({source,root,commit});
   log('Compiling committed source '+commit.slice(0,10));
   buildBase=snapshot;fallbackCommit=commit;
   try{await compile(buildBase);}
   catch(error){
    if(error.code!=='AGLIT_SOURCE_COMPILE_FAILED')throw error;
    failedCommittedSource=commit;
    throw Object.assign(Error('Committed source '+commit.slice(0,10)+' also fails to build; running app preserved until a source change'),{code:'AGLIT_COMMITTED_SOURCE_CURRENT',detail:error.detail??workingTreeDetail,commit});
   }
   fs.writeFileSync(path.join(directory,'committed-source.json'),JSON.stringify({commit:fallbackCommit}),{mode:0o600});
  }
  if(!fallbackCommit)fs.rmSync(path.join(directory,'committed-source.json'),{force:true});
  buildingInputs=readDevelopmentInputs(inputFile);
  const compiledHashes=inputHashes(buildingInputs,buildBase);
  fs.writeFileSync(path.join(directory,'source-input-hashes.json'),JSON.stringify(compiledHashes));
  const assertCandidateCurrent=()=>{
   const actual=inputHashes(buildingInputs,buildBase);
   // Working-tree edits during a committed-source build do not change that
   // candidate; they are queued for a working-tree rebuild afterwards.
   if((!fallbackCommit&&[...changedDuringBuild].some(affectsGeneration)) ||
     Object.keys(actual).length!==Object.keys(compiledHashes).length ||
     Object.keys(compiledHashes).some(file=>actual[file]!==compiledHashes[file]))
   {
    const changed=new Set([...changedDuringBuild].filter(affectsGeneration));
    for(const file of new Set([...Object.keys(actual),...Object.keys(compiledHashes)]))if(actual[file]!==compiledHashes[file])changed.add(file);
    throw Object.assign(Error('Source changed during compilation or preparation: '+[...changed].slice(0,8).map(file=>path.relative(source,file)).join(', ')+'; retrying a coherent generation'),{code:'AGLIT_SOURCE_CANDIDATE_STALE'});
   }
  };
  assertCandidateCurrent();
  const startupDependency='@aglit-ai/runtime-api/node/conversations/session-config-utils';
  try{
   require.resolve(startupDependency,{paths:[source,path.join(source,'packages/desktop-app')]});
  }catch(error){
   throw new Error('Dev reload preflight could not resolve '+startupDependency+' from '+source+
    '; repair workspace dependencies with the supported pnpm install before retrying. Existing app was not replaced.',{cause:error});
  }
  const previousEntry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
  const runtime=path.join(directory,'runtime'),nodeName=windows?'node.exe':'node';fs.mkdirSync(runtime,{recursive:true});fs.copyFileSync(path.resolve(path.dirname(previousEntry),'../../runtime/'+nodeName),path.join(runtime,nodeName),fs.constants.COPYFILE_FICLONE);
  if(closing)return;
  const candidateEntry=path.join(directory,'desktop-app/electron/main.js');
  const launchEnv=launchEnvFor(directory),args=launchArgsFor(candidateEntry);
  const originalNative=await replacementAdmission();
  const originalWindow=originalNative?await control(config,'status'):null;
  if(originalWindow&&(originalWindow.pid!==originalNative.pid||!['headed','headless'].includes(originalWindow.mode)))throw Error('Original native window state changed');
  if(originalWindow)lastVerifiedWindowMode=originalWindow.mode;
  let requestedWindowMode=originalWindow?.mode||lastVerifiedWindowMode;
  assertCandidateCurrent();
  nativeSelection.withNativeSelection(root,()=>nativeSelection.assertReceipt(root,receipt));
  prepared=true;await command([...args,'--prepare-only'],launchEnv);
  assertCandidateCurrent();const relaunched=await retire(originalNative,async pid=>{
   if(pid!==originalNative?.pid)throw Error('Serving generation changed before native retirement');
   // Preparation and active work can outlast a later Show/Hide request.
   // Capture the exact retiring owner's latest intent immediately before quit.
   const latestWindow=await control(config,'status');
   if(latestWindow.pid!==pid||!['headed','headless'].includes(latestWindow.mode))throw Error('Original native window state changed');
   requestedWindowMode=latestWindow.mode;lastVerifiedWindowMode=latestWindow.mode;
   assertCandidateCurrent();
  });
  if(!relaunched)await replacementAdmission();
  if(closing)return;
  if(!relaunched){
   writeCandidateLaunch({entry:candidateEntry,previousEntry,launchedAt:Date.now(),commit:fallbackCommit});
   await launchOwned(args,launchEnv);
  }
  servingPid=await awaitServing(candidateEntry,directory,requestedWindowMode);
  if(!servingPid){
   if(!closing&&await recoverNeverReadyCandidate())
    throw Object.assign(Error((fallbackCommit?'Committed source '+fallbackCommit.slice(0,10):'Working-tree candidate')+' never became ready; previous generation restored until a source change'),{code:'AGLIT_CANDIDATE_NEVER_READY',detail:workingTreeDetail});
   throw Error('Replacement readiness pending; inspect source startup logs');
  }
  clearCandidateLaunch();
  nativeReloadRequested=followNativeChanges;pending=false;
  writeStatus({state:'serving',serving:fallbackCommit?'committed':'working-tree',commit:fallbackCommit??undefined,app_pid:servingPid,...(fallbackCommit?{detail:workingTreeDetail}:{})});
  log((fallbackCommit ? 'Serving committed source '+fallbackCommit.slice(0,10)+' until the working tree builds; ' : '')+
   (followNativeChanges ? 'Native update complete; guarded source watching continues' : 'Native update complete; running app preserved'));
  retryDelay=1000;
  servingInputs=toCheckoutInputs(buildingInputs);
  adoptedHashes=toCheckoutHashes(JSON.parse(fs.readFileSync(path.join(directory,'source-input-hashes.json'),'utf8')));
  // Only this watcher's retired payloads are reclaimed, after exact native PID
  // and listener readiness. Keep one preceding successful candidate for review.
  while(ownedGenerations.length>2){
   try{reclaim(ownedGenerations[0]);}
   catch(error){log('Retired generation cleanup deferred; running app preserved: '+error.message);break;}
  }
 }catch(e){log(e.message);
  if(!['AGLIT_NATIVE_UPDATE_DEFERRED','AGLIT_CANDIDATE_NEVER_READY','AGLIT_WORKING_TREE_BUILD_REJECTED','AGLIT_SOURCE_CANDIDATE_STALE'].includes(e.code))writeStatus({state:'failed',commit:e.commit,message:e.message,detail:e.detail});
  // Nothing new to serve: stay armed for the next source change, no retry loop.
  if(['AGLIT_NATIVE_UPDATE_DEFERRED','AGLIT_COMMITTED_SOURCE_CURRENT','AGLIT_CANDIDATE_NEVER_READY','AGLIT_WORKING_TREE_BUILD_REJECTED'].includes(e.code)){nativeReloadRequested=followNativeChanges;pending=false;}
  else if(e.code==='AGLIT_SOURCE_CANDIDATE_STALE'){
   pending=true;retryDelay=sourceDebounceMs;
   const os=require('node:os');
   if(!values.once&&servingGeneration?.pid&&os.loadavg()[0]>10*os.availableParallelism()){
    retryOwner=servingGeneration.pid;
    retryAfter=performance.now()+120000;
    log('Host overloaded; coalescing source edits for two minutes while the previous app serves');
   }
  }
  else if(!values.once&&!closing){pending=true;retryDelay=Math.min(60000,Math.max(5000,retryDelay*2));log('Retrying source update in '+retryDelay+'ms');}
  // A compiler failure before preparation cannot have selected this payload.
  try{const selected=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
   if(!prepared&&directory&&fs.existsSync(directory)&&!path.resolve(selected).startsWith(directory+path.sep))reclaim(directory);
  }catch(error){log('Candidate retained: '+error.message);}
 }finally{
  const hadChanges=changedDuringBuild.size>0;
  if(manualRebuildPending)nativeReloadRequested=true;
  for(const file of changedDuringBuild)if(nativeReloadRequested&&affectsGeneration(file)){pending=true;pendingFiles.add(file);}
  changedDuringBuild.clear();buildingInputs=null;running=false;
  if(values.once){if(nativeReloadRequested)process.exitCode=1;await stopObserving();}
  else if((pending||manualRebuildPending)&&!closing)scheduleRebuild(hadChanges?Math.max(retryDelay,sourceDebounceMs):retryDelay);
 }
}
// Renderer changes remain on Vite Fast Refresh; server/native changes compile before normal reload.
const roots=[...prerequisiteRoots,'packages/pipeline-app/src','scripts/dev','packages/desktop-app/api','packages/desktop-app/electron','packages/desktop-app/shared','packages/desktop-app/scripts','packages/runtime-api','packages/edition-spi','ee/packages/team-desktop/src','packages/crypto/src','packages/types/src','packages/types/schema','packages/public-api-client/src','packages/sdk/src','packages/host-setup-shared/src'];
const chokidar=require('chokidar');
const watchedPaths=roots.map(p=>path.join(source,p));
if(!ownsGitCheckout)watchedPaths.push(sourceRevisionPath);
const watcher=chokidar.watch(watchedPaths,{ignoreInitial:true,ignored:p=>/(?:^|[/\\])(?:node_modules|dist|generated|\.git)(?:[/\\]|$)/.test(p)});
const publishSourceRevision=()=>{
 try{publishDevelopmentSourceRevision(source);}
 catch(error){log('Unable to share Dev source revision: '+error.message);}
};
const gitWatcher=ownsGitCheckout&&!values.once
 ? chokidar.watch(['HEAD','refs/heads','packed-refs'].map(p=>path.join(gitDirectory,p)),{ignoreInitial:true,ignored:p=>p.endsWith('.lock')})
 : undefined;
gitWatcher?.on('all',publishSourceRevision);
gitWatcher?.on('error',error=>log('Source revision watcher error: '+error.message));
if(ownsGitCheckout)publishSourceRevision();
function sourceChanged(event,file){
 if(!['add','change','unlink','commit'].includes(event))return;
 if(running){changedDuringBuild.add(file);return;}
 if(!affectsGeneration(file)){
  if(event!=='commit'&&!isPrerequisiteOnly(file))log('Unused source; keeping running app: '+path.relative(source,file));
  return;
 }
 if(!workingTreeFailed&&unchanged(file))return;
 if(!nativeReloadRequested){log('Explicit native reload required; running app preserved: '+path.relative(source,file));return;}
 log(event+' '+path.relative(source,file));
 pendingFiles.add(file);pending=true;scheduleRebuild();
}
watcher.on('all',sourceChanged);
// A macOS FSEvents daemon restart can leave both subscriptions open but silent.
// Track HEAD independently of the shared marker, which other writers may advance.
// Compare only committed paths and keep the normal HMR and native approval gates.
let revisionTimer;
if(ownsGitCheckout&&followNativeChanges){
 const git=args=>execFileSync('git',args,{cwd:source,encoding:'utf8',timeout:5000,
  maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe']});
 let checked;
 function reconcile(){
  if(closing||running)return;
  try{
   const head=git(['rev-parse','--verify','HEAD^{commit}']).trim();
   if(head===checked)return;
   if(checked){
    const files=git(['diff','--no-ext-diff','--no-renames','--name-only','-z',checked,head,'--',...roots]);
    for(const relative of files.split('\0'))if(relative)sourceChanged('commit',path.join(source,relative));
    publishDevelopmentSourceRevision(source);
    log('Checked committed source '+head.slice(0,10));
   }
   checked=head;
  }catch(error){log('Commit check failed; retrying: '+error.message);}
 }
 reconcile();
 revisionTimer=setInterval(reconcile,30000);
}
watcher.on('error',e=>log('Watch error: '+e.message));
async function stopObserving(){closing=true;clearInterval(revisionTimer);clearTimeout(timer);await Promise.all([watcher.close(),gitWatcher?.close()]);launcher?.unref();log('Watcher stopped; running app preserved');}
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,stopObserving);
// The project page's "Rebuild Dev" asks for a fresh attempt of both trees.
if(!values.once)process.on('SIGUSR2',()=>{if(closing)return;failedCommittedSource=null;nativeReloadRequested=true;pending=true;manualRebuildPending=true;log('Rebuild requested');if(!running)scheduleRebuild();});
log('Watching canonical source '+source);
watcher.once('ready',()=>{
if(nativeReloadRequested){void (async()=>{const state=await current(true);if(state&&currentSourceMatches(state)){pending=false;nativeReloadRequested=followNativeChanges;adoptedHashes=inputHashes(servingInputs);log('Current native source already adopted');if(values.once)await stopObserving();}else await rebuild();})().catch(async error=>{log(error.message);if(values.once){process.exitCode=1;await stopObserving();}});}
});

}
async function inspectCurrent(starting=false){
 let state,controlFailed=false;
 try{state=await control(config,'update-status');if(state.supported!==true||!Number.isSafeInteger(state.pid)||typeof state.busy!=='boolean')throw Error('Invalid source update status');}
 catch{controlFailed=true;}
 // Query after the asynchronous control reply, so this check has fresh facts.
 const metadata=windows?nativeMetadata():undefined,originals=originalPids(metadata);
 if(!controlFailed&&(originals.length!==1||originals[0]!==state.pid))controlFailed=true;
 if(!controlFailed)return {state,metadata};
 const occupied=receipt.ports.flatMap(port=>listenerPids(port,metadata));
 if(occupied.some(pid=>!originals.includes(pid)))throw Error('Unknown source listener owner; existing processes preserved');
 if(originals.length&&!starting)throw Error('Source control unavailable; existing process preserved');
 return {state:null,metadata};
}
async function current(starting=false){return (await inspectCurrent(starting)).state;}
function originalPids(metadata){
 const expected=[receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' ');
 if(windows){
  const rows=metadata?metadata.native:powershell("ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:AGLIT_WATCH_EXECUTABLE } | Select-Object ProcessId,ExecutablePath,CommandLine)",{AGLIT_WATCH_EXECUTABLE:receipt.executable});
  return rows.filter(row=>typeof row.ExecutablePath==='string'&&path.resolve(row.ExecutablePath).toLowerCase()===receipt.executable.toLowerCase()&&
   typeof row.CommandLine==='string'&&row.CommandLine.replace(/"/g,'').trim().toLowerCase()===expected.toLowerCase()).map(row=>Number(row.ProcessId));
 }
 return execFileSync('/bin/ps',['-ww','-axo','pid=,args='],{encoding:'utf8'}).split('\n').flatMap(row=>{const match=/^\s*(\d+)\s+(.+)$/.exec(row);return match&&match[2]===expected?[Number(match[1])]:[];});
}

async function replacementAdmission(withMetadata=false){
 const inspected=await inspectCurrent(),{state,metadata}=inspected;
 for(const port of receipt.ports){
  const listeners=listenerPids(port,metadata);
  if(listeners.some(pid=>pid!==state?.pid))throw Error('Unknown source listener owner; existing processes preserved');
 }
 return withMetadata?inspected:state;
}
