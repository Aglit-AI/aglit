#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const source=path.resolve(__dirname,'../..');
const {readDevelopmentInputs}=require('./development-source-inputs.cjs');
const {parseArgs}=require('node:util');
const {values}=parseArgs({options:{root:{type:'string'},'reload-native':{type:'boolean',default:false}}});
if(!values.root||!path.isAbsolute(values.root)||fs.realpathSync(values.root)!==values.root)throw Error('Canonical existing source root required');
const root=values.root,receipt=JSON.parse(fs.readFileSync(path.join(root,'installation.json'),'utf8'));
const env={...process.env,NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:source,AGLIT_DEV_COMPUTER_USE_ROOT:root};
require('../../packages/desktop-app/shared/computer-use-development.cjs').readComputerUseDevelopment(env);
if(receipt.sourceRoot!==source)throw Error('Original source checkout required');
const {control}=require('../../packages/cli/src/control.cjs');
const config=path.join(root,'profile/ipc/sdk-ipc.json');
const log=value=>console.log('[source-watch] '+new Date().toISOString()+' '+value);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let pending=true,running=false,closing=false,timer,launcher;
let servingInputs=null,buildingInputs=null;
try {
 const entry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
 servingInputs=readDevelopmentInputs(path.resolve(path.dirname(entry),'../../source-inputs.json'));
} catch { /* Older generations acquire their graph on the next successful compilation. */ }
const changedDuringBuild=new Set();
function isBuildControl(file){
 const relative=path.relative(source,file).split(path.sep).join('/');
 return relative.startsWith('packages/desktop-app/scripts/') || relative.startsWith('packages/desktop-app/shared/') ||
  relative.startsWith('packages/types/schema/');
}
function affectsGeneration(file){return !servingInputs || servingInputs.has(path.normalize(file)) ||
 (buildingInputs&&buildingInputs.has(path.normalize(file))) || isBuildControl(file);}

function command(args,buildEnv){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:source,env:buildEnv,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Source compilation failed ('+code+')')));});}
async function current(starting=false){try{const state=await control(config,'update-status');if(state.supported!==true||!Number.isSafeInteger(state.pid)||typeof state.busy!=='boolean')throw Error('Invalid source update status');return state;}catch(error){const expected=[receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' ');const live=execFileSync('/bin/ps',['-axo','args='],{encoding:'utf8'}).split('\n').some(row=>row.trim()===expected);if(live&&!starting)throw Error('Source control unavailable; existing process preserved');return null;}}
// Each native process has its own authenticated socket; the shared descriptor can
// point at a newer process that failed to acquire the API listener.
async function nativeControl(endpoint,action){
 const net=require('node:net'),crypto=require('node:crypto');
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
    else {if(reply.id!==id||reply.ok!==true)return finish(Error('Native update command rejected'));finish(null,reply.result);}
   }
  });
 });
}
function originalPids(){const expected=[receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' ');return execFileSync('/bin/ps',['-axo','pid=,args='],{encoding:'utf8'}).split('\n').flatMap(row=>{const match=/^\s*(\d+)\s+(.+)$/.exec(row);return match&&match[2]===expected?[Number(match[1])]:[];});}
async function retire(){
 for(const pid of originalPids()){
  const prefix='sdk-'+pid.toString(36)+'-',dir=path.dirname(config);
  const matches=fs.readdirSync(dir).filter(name=>name.startsWith(prefix)&&name.endsWith('.sock'));
  let endpoint;
  if(matches.length===1)endpoint=path.join(dir,matches[0]);
  else if(matches.length===0){
   // Older source runtimes expose one fixed socket. Authenticate it normally,
   // then require update-status to identify this exact original PID below.
   const descriptor=JSON.parse(fs.readFileSync(config,'utf8')),legacy=path.join(dir,'sdk.sock');
   if(descriptor.endpoint!==legacy)throw Error('Original process has no verified native control socket; preserving it');
   endpoint=legacy;
  }else throw Error('Original process has no unique native control socket; preserving it');
  for(;;){if(closing)throw Error('Watcher closing');const state=await nativeControl(endpoint,'update-status');
   if(state.supported!==true||state.pid!==pid||typeof state.busy!=='boolean')throw Error('Original source process changed');
   if(state.busy){log('Waiting for executing work before reload');await wait(2000);continue;}
   const result=await nativeControl(endpoint,'update-prepare');if(result.pid!==pid)throw Error('Source process changed');
   if(!result.quitting){await wait(1000);continue;}
   const deadline=Date.now()+60000;for(;;){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}if(Date.now()>deadline)throw Error('Normal shutdown pending; preserving original process');await wait(250);}break;
  }
 }
 return originalPids().length > 0;
}
async function rebuild(){if(running||closing)return;running=true;pending=false;
 try{const directory=path.join(root,'watched-generations',randomUUID());
  log('Compiling current checkout; running app remains available');
  const inputFile=path.join(directory,'source-inputs.json');
  const buildEnv={...env,AGLIT_DEV_SOURCE_INPUTS_FILE:inputFile,AGLIT_ELECTRON_DIST_DIR:directory,AGLIT_SKIP_ELECTRON_TYPE_CHECK:'1'};
  for(const script of ['build-electron-main.js','build-mcp-stdio-server.js','sync-runtime-scripts.js'])await command([path.join(source,'packages/desktop-app/scripts',script)],buildEnv);
  buildingInputs=readDevelopmentInputs(inputFile);
  const previousEntry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
  const runtime=path.join(directory,'runtime');fs.mkdirSync(runtime,{recursive:true});fs.copyFileSync(path.resolve(path.dirname(previousEntry),'../../runtime/node'),path.join(runtime,'node'),fs.constants.COPYFILE_FICLONE);
  if(closing)return;
  const launchEnv={...env,AGLIT_DEV_RUNTIME_ROOT_BASE:path.join(directory,'runtime-emulation'),VITE_DEV_SERVER_URL:process.env.VITE_DEV_SERVER_URL||'http://127.0.0.1:58884/remote-access/',VITE_DESKTOP_APP_PORT:process.env.VITE_DESKTOP_APP_PORT||'58884',AGLIT_DEV_CAPTURE_STARTUP:'1'};
  const args=[path.join(source,'scripts/dev/run-computer-use.cjs'),'--root',root,'--entry',path.join(directory,'desktop-app/electron/main.js'),'--executable',receipt.executable,'--port',String(receipt.ports[0])];
  await command([...args,'--prepare-only'],launchEnv);const relaunched=await retire();
  if(!relaunched)launcher=spawn(process.execPath,args,{cwd:source,env:launchEnv,stdio:'inherit'});
  if(!relaunched)launcher.on('error',e=>log('Launch failed: '+e.message));
  const deadline=Date.now()+90000;let ready=false;
  while(Date.now()<deadline&&!closing){const state=await current(true);if(state){const owners=execFileSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+receipt.ports[0],'-sTCP:LISTEN','-t'],{encoding:'utf8'}).trim().split(/\s+/).map(Number);if(owners.length!==1||owners[0]!==state.pid){await wait(1000);continue;}const descriptor=JSON.parse(fs.readFileSync(config,'utf8'));const response=await fetch(descriptor.httpBaseUrl+'/system/security/remote-sessions',{headers:{'x-aglit-sdk-authorization':descriptor.token},signal:AbortSignal.timeout(5000)});if(!response.ok){await wait(1000);continue;}ready=true;log('Running watched generation PID '+state.pid+' from '+directory);break;}await wait(1000);}
  if(!ready)throw Error('Replacement readiness pending; inspect source startup logs');
  servingInputs=buildingInputs;
 }catch(e){log(e.message);}finally{for(const file of changedDuringBuild)if(affectsGeneration(file))pending=true;changedDuringBuild.clear();buildingInputs=null;running=false;if(pending&&!closing)timer=setTimeout(rebuild,1000);}
}
// Renderer changes remain on Vite Fast Refresh; server/native changes compile before normal reload.
const roots=['packages/desktop-app/api/src','packages/desktop-app/electron','packages/desktop-app/shared','packages/desktop-app/scripts','packages/runtime-api','packages/crypto/src','packages/types/src','packages/types/schema','packages/public-api-client/src','packages/sdk/src','packages/host-setup-shared/src'];
const watcher=require('chokidar').watch(roots.map(p=>path.join(source,p)),{ignoreInitial:true,ignored:p=>/(?:^|[/\\])(?:node_modules|dist|generated|\.git)(?:[/\\]|$)/.test(p)});
watcher.on('all',(event,file)=>{if(!['add','change','unlink'].includes(event))return;if(running){changedDuringBuild.add(file);return;}if(!affectsGeneration(file)){log('Unused source; keeping running app: '+path.relative(source,file));return;}if(!values['reload-native']){log('Explicit native reload required; running app preserved: '+path.relative(source,file));return;}log(event+' '+path.relative(source,file));pending=true;clearTimeout(timer);timer=setTimeout(rebuild,1000);});
watcher.on('error',e=>log('Watch error: '+e.message));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{closing=true;clearTimeout(timer);await watcher.close();log('Watcher stopped; running app preserved');});
log('Watching canonical source '+source);
if(values['reload-native'])void rebuild();
else log('Automatic generation replacement disabled. Registered source-API paths own HMR; use --reload-native only for an explicit native restart.');
