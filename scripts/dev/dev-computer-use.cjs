#!/usr/bin/env node
'use strict';

// Reuse the canonical Computer Use source launcher and its private receipt.
// This entry never enrolls a device, copies authentication, or creates a VM.
const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const {spawn, execFileSync} = require('node:child_process');
const sourceRoot = path.resolve(__dirname, '../..');
const {control} = require('../../packages/cli/src/control.cjs');
const children = new Set();
let stopping = false;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const connected = port => new Promise(resolve => {
  const socket = net.connect({host:'127.0.0.1',port});
  const done = value => { socket.destroy(); resolve(value); };
  socket.setTimeout(500); socket.once('connect',()=>done(true));
  socket.once('error',()=>done(false)); socket.once('timeout',()=>done(false));
});
async function stop(signal = 'SIGTERM') {
  if (stopping) return; stopping = true;
  // Only children launched by this invocation are stopped. Borrowed services
  // and a previously running authenticated source app remain untouched.
  // Stop this invocation's watcher before retiring its native child, so a
  // source event cannot start a replacement during shutdown.
  for (const child of children) if (child.backendWatcher && child.exitCode === null) child.kill(signal);
  const native=[...children].find(child=>child.nativeSource && child.exitCode===null);
  if(native){
    native.send({kind:'aglit-development-stop-v1'},()=>{});
    await new Promise(resolve=>native.once('close',resolve));
  }
  for (const child of children) if (child.exitCode === null) child.kill(signal);
}
function start(args, cwd, env, nativeSource = false, backendWatcher = false) {
  const child = spawn(process.execPath,args,{cwd,env,stdio:nativeSource?['inherit','inherit','inherit','ipc']:'inherit',windowsHide:true});
  child.nativeSource=nativeSource;
  child.backendWatcher=backendWatcher;
  children.add(child);
  child.once('error',error=>{ console.error(error.message); process.exitCode=1; void stop(); });
  child.once('close',code=>{
    children.delete(child);
    const replacementOwned = nativeSource && code === 0 &&
      [...children].some(owner=>owner.backendWatcher && owner.exitCode === null);
    // A native generation exits normally during an owned reload. A duplicate
    // watcher also exits successfully after finding the original profile owner.
    if(!stopping && !replacementOwned && !(backendWatcher && code === 0)){
      process.exitCode=code??1;void stop();
    }
    if(!children.size&&process.connected)process.disconnect();
  });
  return child;
}
function startBackendWatcher(root, rendererPort) {
  const env={...process.env, VITE_DEV_SERVER_URL:`http://127.0.0.1:${rendererPort}`,
    VITE_DESKTOP_APP_PORT:String(rendererPort), AGLIT_LOCAL_DESKTOP_VITE_PORT:String(rendererPort)};
  const args = [path.join(__dirname,'watch-computer-use.cjs'),'--root',root,'--reload-native'];
  start(args,sourceRoot,env,false,true);
  console.log('[dev] Synced-source watching enabled; executing work is preserved before guarded reload.');
}

async function main({ follower = false } = {}) {
  const root = process.env.AGLIT_DEV_COMPUTER_USE_ROOT;
  if (!root || !path.isAbsolute(root)) throw Error('Configure AGLIT_DEV_COMPUTER_USE_ROOT with the existing isolated source profile');
  process.env.NODE_ENV = 'development';
  process.env.AGLIT_DEV_SOURCE_ROOT = sourceRoot;
  const receipt = require('../../packages/desktop-app/shared/computer-use-development.cjs').readComputerUseDevelopment();
  const publicOrigin = require('../../packages/desktop-app/shared/computer-use-development.cjs').resolveComputerUseDevelopmentPublicOrigin();
  // A fresh synced source has no generated management browser compiler.
  // Prepare it through its existing typed build before Vite resolves settings.
  const pipelineCompiler = path.join(sourceRoot,'packages/runtime-ui/dist/management/pipeline-config.js');
  if (!fs.existsSync(pipelineCompiler)) {
    execFileSync(process.execPath,[path.join(sourceRoot,'packages/runtime-ui/scripts/build-management.cjs')],
      {cwd:sourceRoot,env:process.env,stdio:'inherit',windowsHide:true});
    if (!fs.existsSync(pipelineCompiler)) throw Error('Management build did not produce the Pipeline browser compiler');
  }
  Object.assign(process.env, require('../../packages/desktop-app/shared/computer-use-development.cjs').resolveComputerUseDevelopmentNativeEnvironment());
  const config = path.join(receipt.profile,'ipc/sdk-ipc.json');
  const rendererPort = Number(process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT || process.env.VITE_DESKTOP_APP_PORT || (follower ? 58884 : 5174));
  if (!Number.isSafeInteger(rendererPort) || rendererPort<1024 || rendererPort>65535 || receipt.ports.includes(rendererPort))
    throw Error('Choose a distinct valid development renderer port');
  const api = `http://127.0.0.1:${receipt.ports[0]}`;
  const remote = require('../../packages/desktop-app/scripts/dev-user-data.js').resolveDevRemoteAccessOrigin(process.env);
  const renderer = `http://127.0.0.1:${rendererPort}`;
  let status;
  if (fs.existsSync(config)) {
    try { status=await control(config,'status'); }
    catch(error) { if(!['ENOENT','ECONNREFUSED'].includes(error.code))throw error; }
  }
  if (status?.running && new URL(status.consoleUrl).origin !== publicOrigin)
    throw Error('Existing source app uses a different Public API environment; its profile and services were preserved');
  const rendererListening = await connected(rendererPort);
  if (rendererListening) {
    const response = await fetch(renderer+'/@vite/client',{signal:AbortSignal.timeout(5000)});
    // The original Vite service may outlive a stopped native generation. Its
    // configured API and remote origins still have to match this receipt.
    if (response.status!==200 || response.headers.get('x-aglit-dev-api-origin')!==api ||
        response.headers.get('x-aglit-dev-remote-origin')!==remote)
      throw Error('Renderer port belongs to an unverified or differently configured session; existing services were preserved');
  }
  if (!follower && status?.running && rendererListening) {
    await control(config,'window',{mode:'headed'});
    console.log(`[dev] Reusing existing source app (${status.pid}), ${renderer}. Login: ${status.email || 'not signed in'}.`);
    await reportSetup(config);
    startBackendWatcher(root,rendererPort);
    return;
  }
  if (!status?.running && (await Promise.all(receipt.ports.map(connected))).some(Boolean))
    throw Error('A source runtime port is occupied; existing services were preserved');
  const env={...process.env, AGLIT_SOURCE_HOST_UI:'0', AGLIT_DEV_WITH_PUBLIC_API:'0', AGLIT_DEV_WITH_WEB:'0',
    AGLIT_PUBLIC_API_URL:publicOrigin, AGLIT_PUBLIC_API_BASE_URL:publicOrigin, AGLIT_LOCAL_PUBLIC_API_ORIGIN:publicOrigin,
    SERVER_PORT:String(receipt.ports[0]), REMOTE_ACCESS_SERVER_PORT:String(receipt.ports[1]),
    AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN:remote, AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT:String(receipt.ports[1]),
    VITE_APP_HOST:publicOrigin, VITE_PUBLIC_CHAT_BASE_URL:publicOrigin, VITE_PUBLIC_API_BASE_URL:publicOrigin + "/api",
    VITE_API_BASE_URL:api, VITE_DESKTOP_APP_PORT:String(rendererPort), AGLIT_LOCAL_DESKTOP_VITE_PORT:String(rendererPort),
    VITE_DEV_SERVER_URL:renderer, AGLIT_DEV_USER_DATA_PATH:receipt.profile, AGLIT_DEV_ELECTRON_USER_DATA_PATH:receipt.profile,
    AGLIT_DEV_USE_PACKAGED_USER_DATA:'0'};
  if (!rendererListening) {
    const vite=path.join(path.dirname(require.resolve('vite/package.json')),'bin/vite.js');
    start([vite,'--config','vite.config.ts','--host','127.0.0.1','--port',String(rendererPort),'--strictPort'],
      path.join(sourceRoot,'packages/desktop-app'),{...env,MIMALLOC_PURGE_DELAY:env.MIMALLOC_PURGE_DELAY??'0'});
    const deadline=Date.now()+60000;
    while(!stopping && Date.now()<deadline) {
      try { const r=await fetch(renderer+'/@vite/client',{signal:AbortSignal.timeout(1000)});
        if(r.status===200 && r.headers.get('x-aglit-dev-api-origin')===api && r.headers.get('x-aglit-dev-remote-origin')===remote)break;
      }catch{}
      await delay(500);
    }
    if(stopping) return;
    const r=await fetch(renderer+'/@vite/client',{signal:AbortSignal.timeout(1000)});
    if(r.status!==200 || r.headers.get('x-aglit-dev-api-origin')!==api || r.headers.get('x-aglit-dev-remote-origin')!==remote)
      throw Error('The owned source renderer did not become ready');
  }
  if (follower) {
    // The watcher prepares the first generation and owns later native replacements.
    process.env.AGLIT_DEV_REQUIRE_LOCAL_RENDERER = '1';
    startBackendWatcher(root, rendererPort);
    return;
  }
  if (!status?.running) {
    const sourceApp = path.join(root, 'source-app');
    const entry = JSON.parse(fs.readFileSync(path.join(sourceApp, 'package.json'), 'utf8')).main;
    if (!path.isAbsolute(entry || '') || !fs.existsSync(entry))
      throw Error('The selected source generation is unavailable; prepare it with scripts/dev/run-computer-use.cjs --prepare-only');
    const args=[path.join(__dirname,'run-computer-use.cjs'),'--root',root,'--entry',entry,'--executable',receipt.executable,
      '--port',String(receipt.ports[0])];
    if(process.env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE)args.push('--helper',process.env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE);
    start(args,sourceRoot,env,true);
    const deadline=Date.now()+60000;
    while(!stopping && Date.now()<deadline) {
      try { status=await control(config,'status');if(status.running)break; }catch{}
      await delay(500);
    }
    if(!status?.running)throw Error('The owned source runtime did not become ready');
  }
  await control(config,'window',{mode:'headed'});
  console.log(`[dev] Source app ready at ${renderer}; login ${status.email || 'through the normal app sign-in'}.`);
  await reportSetup(config);
  startBackendWatcher(root,rendererPort);
}
async function reportSetup(config) {
  try {
    const state = await control(config, 'status');
    const verified = await require('../../packages/cli/src/setup-readiness.cjs').verifySetup(
      (action, fields) => control(config, action, fields), {anywhereAccess: Boolean(state.email)});
    console.log('[dev] Persisted setup verified (' + verified.setup.scope + '); viewer and file-sync acceptance still require a real client.');
  } catch (error) {
    console.error('[dev] App is running; setup is incomplete: ' + error.message);
  }
}
for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,()=>void stop(signal));
process.on('message',message=>{if(message&&Object.keys(message).join(',')==='kind'&&message.kind==='aglit-development-stop-v1')void stop();});
function run(options) {
  return main(options).catch(error=>{console.error('[dev] '+error.message);process.exitCode=1;void stop();});
}
module.exports = { run };
if (require.main === module) void run({ follower: process.argv.includes('--follower') });
