#!/usr/bin/env node
'use strict';
// The existing launchd service owns the watcher as well as the original profile.
// A second independent launcher races KeepAlive and can split API/socket owners.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'../..');
const profileRoot=path.join(os.homedir(),'.aglit-ai/pipeline/pdev/Aglit Computer Use');
const pipeline=path.join(os.homedir(),'.aglit-ai/pipelines/mobile-dev-cache-20261101');
const persistentEnvironment=path.join(profileRoot,'runtime-environment.json');
const environmentFile=fs.existsSync(persistentEnvironment)
 ? persistentEnvironment : path.join(pipeline,'security-replay-env.json');
const stat=fs.lstatSync(environmentFile);
if(!stat.isFile()||stat.uid!==process.getuid()||stat.mode&0o077||stat.nlink!==1)
 throw Error('Private Dev runtime environment file required');
const environment=JSON.parse(fs.readFileSync(environmentFile,'utf8'));
environment.AGLIT_SKIP_LOCAL_WINDOW='1';
// Native replacement is always on for local Dev; an old profile value no longer
// turns it off.
delete environment.AGLIT_DEV_RELOAD_NATIVE;delete process.env.AGLIT_DEV_RELOAD_NATIVE;
const { privateDevOrigins } = require('./private-dev-origins.cjs');
const { loadPrivateDevAccountConfig } = require('./private-dev-account-config.cjs');
const originEnvironment = { ...environment, ...process.env };
const account = loadPrivateDevAccountConfig({ publicOnly: true });
// Keep the desktop OAuth client and callback on the same origin as the Worker.
const origins = privateDevOrigins({
  ...originEnvironment,
  AGLIT_PRIVATE_DEV_DOMAIN_ROOT:
    originEnvironment.AGLIT_PRIVATE_DEV_DOMAIN_ROOT || 'dev.aglit.ai',
});
Object.assign(environment, {
  PUBLIC_API_URL: origins.appOrigin,
  AGLIT_PUBLIC_API_URL: origins.appOrigin,
  AGLIT_PUBLIC_API_BASE_URL: origins.appOrigin,
  AGLIT_DEV_PUBLIC_API_BASE_URL: origins.appOrigin,
  AGLIT_REMOTE_DOMAIN: origins.domainRoot,
  AGLIT_REMOTE_APP_HOST: origins.appHost,
});
if (origins.domainRoot === 'dev.aglit.ai' && account) {
  Object.assign(environment, account, {
    AGLIT_GOOGLE_OAUTH_REDIRECT_URI: origins.appOrigin + '/oauth/callback',
  });
}
// launchd has a minimal PATH. Retain the selected Node shim's directory too:
// its package manager can live beside the shim rather than the resolved binary.
const invokedNodeDirectory=path.isAbsolute(process.argv0)?path.dirname(process.argv0):'';
environment.PATH=[invokedNodeDirectory,path.dirname(fs.realpathSync(process.execPath)),path.join(root,'node_modules','.bin'),environment.PATH||process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin'].filter(Boolean).join(path.delimiter);
Object.assign(process.env,environment);
if(process.env.AGLIT_DEV_LAUNCH_PREPARED_ONCE === '1') {
 const {execFileSync,spawn}=require('node:child_process');
 const nativeSelection=require('./computer-use-native-selection.cjs');
 const receipt=nativeSelection.withNativeSelection(profileRoot,()=>nativeSelection.readSelection(profileRoot).receipt);
 const entry=JSON.parse(fs.readFileSync(path.join(profileRoot,'source-app/package.json'),'utf8')).main;
 const relative=typeof entry==='string'?path.relative(path.join(profileRoot,'watched-generations'),entry).split(path.sep):[];
 if(receipt.sourceRoot!==root || relative.length!==4 || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(relative[0]) || relative.slice(1).join('/')!=='desktop-app/electron/main.js' || fs.realpathSync(entry)!==entry) throw Error('Original prepared source required');
 if(process.env.AGLIT_DEV_RELOAD_NATIVE_ONCE==='1')throw Error('Conflicting native recovery requests');
 try {
  const owner=JSON.parse(fs.readFileSync(path.join(profileRoot,'source-watch.json'),'utf8'));
  if(!Number.isSafeInteger(owner.pid)||owner.pid<=1)throw Error('Uncertain source observer preserved');
  try{process.kill(owner.pid,0);throw Error('Existing source observer preserved');}catch(error){if(error.code!=='ESRCH')throw error;}
 }catch(error){if(error.code!=='ENOENT')throw error;}
 for(const port of receipt.ports){
  try { if(execFileSync('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8'}).trim()) throw Error('Existing native listener preserved'); }
  catch(error){if(error.status!==1)throw error;}
 }
 const expected=[receipt.executable,path.join(profileRoot,'source-app'),'--computer-use'].join(' ');
 if(execFileSync('/bin/ps',['-ww','-axo','args='],{encoding:'utf8'}).split('\n').some(row=>row.trim()===expected))throw Error('Existing native process preserved');
 const output=fs.openSync(path.join(profileRoot,'source-native.log'),'a',0o600);
 try {
  const child=nativeSelection.withNativeSelection(profileRoot,()=>{nativeSelection.assertReceipt(profileRoot,receipt);return spawn(process.execPath,[path.join(__dirname,'run-computer-use.cjs'),'--root',profileRoot,'--entry',entry,'--executable',receipt.executable,'--port',String(receipt.ports[0])],{cwd:root,env:{...process.env,AGLIT_DEV_RUNTIME_ROOT_BASE:path.resolve(path.dirname(entry),'../..','runtime-emulation'),AGLIT_DEV_AUTO_WATCH:'0'},stdio:['ignore',output,output],detached:true});});
  child.once('error',error=>{console.error(error.message);process.exitCode=1;});child.unref();
 } finally {fs.closeSync(output);}
 console.log('[dev] Prepared original profile launch requested');
 // Keep this supervisor occurrence alive until its detached launcher has
 // selected and started the native owner. Otherwise KeepAlive can start the
 // normal observer during preparation and reject the child's selection.
 void (async()=>{
  const {control}=require('../../packages/cli/src/control.cjs');
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
   let state;try{state=await control(path.join(profileRoot,'profile/ipc/sdk-ipc.json'),'update-status');}catch{}
   if(state?.supported===true&&state.sourceEntry===entry&&Number.isSafeInteger(state.pid)){
    console.log('[dev] Prepared original profile ready PID '+state.pid);return;
   }
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  throw Error('Prepared original profile readiness pending; inspect source startup logs');
 })().catch(error=>{console.error(error.message);process.exitCode=1;});
} else {
process.argv=[process.execPath,path.join(__dirname,'watch-computer-use.cjs'),'--root',profileRoot];
// Registered handlers adopt HMR first. Remaining source changes build a
// candidate beside the running app and replace it through the shared
// checkpoint/restart/resume path, just like installed Computer Use updates.
const reloadOnce = process.env.AGLIT_DEV_RELOAD_NATIVE_ONCE === '1';
process.argv.push('--reload-native');
if(reloadOnce) process.argv.push('--once');
if(!reloadOnce) watchRuntimeHealth();
require('./watch-computer-use.cjs');
}

// The long-running watcher restarts an original app whose health reports it
// cannot recover by itself (for example storage that stopped replacing crashed
// workers). Only sustained 503s count: refused connections during a normal
// reload do not. reload-private-dev-runtime.sh unloads this LaunchAgent, so it
// runs detached, and a cooldown file keeps a failing restart from looping.
function watchRuntimeHealth() {
 const url = process.env.AGLIT_DEV_RUNTIME_HEALTH_URL || 'http://127.0.0.1:58818/health';
 const cooldownFile = path.join(os.homedir(), '.aglit-ai/development/private-dev-runtime-autorestart.json');
 const intervalMs = 60_000, threshold = 5, cooldownMs = 30 * 60_000;
 let unhealthy = 0;
 const check = async () => {
  let status = 0;
  try {
   status = await new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? require('node:https') : require('node:http');
    const request = transport.get(target, {signal: AbortSignal.timeout(10_000)}, response => {
     resolve(response.statusCode);
     response.destroy();
    });
    request.once('error', reject);
   });
  } catch {}
  unhealthy = status === 503 ? unhealthy + 1 : 0;
  if (unhealthy < threshold) return;
  let last = 0;
  try { last = JSON.parse(fs.readFileSync(cooldownFile, 'utf8')).at || 0; } catch {}
  if (Date.now() - last < cooldownMs) return;
  fs.mkdirSync(path.dirname(cooldownFile), {recursive: true});
  fs.writeFileSync(cooldownFile, JSON.stringify({at: Date.now(), reason: 'health 503 x' + unhealthy}) + '\n', {mode: 0o600});
  console.error('[dev] Original app health stayed 503 for ' + unhealthy + ' checks; restarting it');
  unhealthy = 0;
  const {spawn} = require('node:child_process');
  spawn('/bin/bash', [path.join(__dirname, 'reload-private-dev-runtime.sh'), '--restart'],
   {cwd: root, detached: true, stdio: 'ignore'}).unref();
 };
 setInterval(() => { void check(); }, intervalMs).unref();
}
