#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const source=path.resolve(__dirname,'../..');
const {parseArgs}=require('node:util');
const {values}=parseArgs({options:{root:{type:'string'}}});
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
function command(args,buildEnv){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{cwd:source,env:buildEnv,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Source compilation failed ('+code+')')));});}
async function current(starting=false){try{const state=await control(config,'update-status');if(state.supported!==true||!Number.isSafeInteger(state.pid)||typeof state.busy!=='boolean')throw Error('Invalid source update status');return state;}catch(error){const expected=[receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' ');const live=execFileSync('/bin/ps',['-axo','args='],{encoding:'utf8'}).split('\n').some(row=>row.trim()===expected);if(live&&!starting)throw Error('Source control unavailable; existing process preserved');return null;}}
async function retire(){
 for(;;){if(closing)throw Error('Watcher closing');const state=await current();if(!state)return;
  const command=execFileSync('/bin/ps',['-ww','-p',String(state.pid),'-o','args='],{encoding:'utf8'}).trim();
  if(command!==[receipt.executable,path.join(root,'source-app'),'--computer-use'].join(' '))throw Error('Original source process changed; preserving it');
  if(state.busy){log('Waiting for executing work before reload');await wait(2000);continue;}
  const result=await control(config,'update-prepare');if(result.pid!==state.pid)throw Error('Source process changed');
  if(!result.quitting){await wait(1000);continue;}
  const deadline=Date.now()+60000;for(;;){try{process.kill(state.pid,0);}catch(e){if(e.code==='ESRCH')return;throw e;}if(Date.now()>deadline)throw Error('Normal shutdown pending; preserving original process');await wait(250);}
 }
}
async function rebuild(){if(running||closing)return;running=true;pending=false;
 try{const directory=path.join(root,'watched-generations',randomUUID());
  log('Compiling current checkout; running app remains available');
  const buildEnv={...env,AGLIT_ELECTRON_DIST_DIR:directory,AGLIT_SKIP_ELECTRON_TYPE_CHECK:'1'};
  for(const script of ['build-electron-main.js','build-mcp-stdio-server.js','sync-runtime-scripts.js'])await command([path.join(source,'packages/desktop-app/scripts',script)],buildEnv);
  const previousEntry=JSON.parse(fs.readFileSync(path.join(root,'source-app/package.json'),'utf8')).main;
  const runtime=path.join(directory,'runtime');fs.mkdirSync(runtime,{recursive:true});fs.copyFileSync(path.resolve(path.dirname(previousEntry),'../../runtime/node'),path.join(runtime,'node'),fs.constants.COPYFILE_FICLONE);
  if(closing)return;
  const launchEnv={...env,VITE_DEV_SERVER_URL:process.env.VITE_DEV_SERVER_URL||'http://127.0.0.1:58884',VITE_DESKTOP_APP_PORT:process.env.VITE_DESKTOP_APP_PORT||'58884',AGLIT_DEV_CAPTURE_STARTUP:'1'};
  const args=[path.join(source,'scripts/dev/run-computer-use.cjs'),'--root',root,'--entry',path.join(directory,'desktop-app/electron/main.js'),'--executable',receipt.executable,'--port',String(receipt.ports[0])];
  await command([...args,'--prepare-only'],launchEnv);await retire();
  launcher=spawn(process.execPath,args,{cwd:source,env:launchEnv,stdio:'inherit'});
  launcher.on('error',e=>log('Launch failed: '+e.message));
  const deadline=Date.now()+90000;let ready=false;
  while(Date.now()<deadline&&!closing){const state=await current(true);if(state){ready=true;log('Running watched generation PID '+state.pid+' from '+directory);break;}await wait(1000);}
  if(!ready)throw Error('Replacement readiness pending; inspect source startup logs');
 }catch(e){log(e.message);}finally{running=false;if(pending&&!closing)timer=setTimeout(rebuild,1000);}
}
// Renderer changes remain on Vite Fast Refresh; server/native changes compile before normal reload.
const roots=['packages/desktop-app/api/src','packages/desktop-app/electron','packages/desktop-app/shared','packages/desktop-app/scripts','packages/runtime-api','packages/crypto/src','packages/types/src','packages/types/schema','packages/public-api-client/src','packages/sdk/src','packages/host-setup-shared/src'];
const watcher=require('chokidar').watch(roots.map(p=>path.join(source,p)),{ignoreInitial:true,ignored:p=>/(?:^|[/\\])(?:node_modules|dist|generated|\.git)(?:[/\\]|$)/.test(p)});
watcher.on('all',(event,file)=>{if(!['add','change','unlink'].includes(event))return;log(event+' '+path.relative(source,file));pending=true;clearTimeout(timer);if(!running)timer=setTimeout(rebuild,1000);});
watcher.on('error',e=>log('Watch error: '+e.message));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{closing=true;clearTimeout(timer);await watcher.close();log('Watcher stopped; running app preserved');});
log('Watching canonical source '+source);void rebuild();
