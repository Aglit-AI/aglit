#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');
const sourceRoot = path.resolve(__dirname, '../..');
const {values} = parseArgs({options:{root:{type:'string'},entry:{type:'string'},executable:{type:'string'},port:{type:'string'},helper:{type:'string'},'prepare-only':{type:'boolean'},'relocate-source-from':{type:'string'}}});
if (!values.root || !values.entry || !values.executable) throw Error('Use --root ABSOLUTE_ISOLATED_ROOT --entry ABSOLUTE_SOURCE_MAIN --executable ABSOLUTE_ELECTRON [--port 57317] [--prepare-only]');
if (process.env.AGLIT_LOCAL_GUEST==='1') throw Error('Source Computer Use requires an original development host');
for (const name of ['root','entry','executable']) if (!path.isAbsolute(values[name])) throw Error('Absolute source paths required');
const port = Number(values.port || 57317);
if (!Number.isSafeInteger(port) || port<1024 || port>65531) throw Error('Invalid base port');
const root=values.root,profile=path.join(root,'profile'),entry=fs.realpathSync(values.entry),executable=fs.realpathSync(values.executable);
if(path.basename(root)!=='Aglit Computer Use')throw Error('Use an isolated directory ending in Aglit Computer Use');
const base = process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):process.platform==='win32'?process.env.APPDATA||path.join(os.homedir(),'AppData/Roaming'):path.join(os.homedir(),'.config');
const {assertIsolatedDevUserDataPath}=require('../../packages/desktop-app/shared/user-data-isolation');
for(const name of ['Aglit Computer Use','Aglit AI'])assertIsolatedDevUserDataPath(root,path.join(base,name));
if(fs.realpathSync(path.dirname(root))!==path.dirname(root) || fs.existsSync(root)&&fs.realpathSync(root)!==root)throw Error('Canonical source parent required');
fs.mkdirSync(profile,{recursive:true,mode:0o700});fs.chmodSync(root,0o700);
const receipt={kind:'aglit-computer-use-development-v1',root,profile,sourceRoot,executable,ports:Array.from({length:5},(_,i)=>port+i),sha256:crypto.createHash('sha256').update(fs.readFileSync(executable)).digest('hex')};
const file=path.join(root,'installation.json');
const nativeSelection=require('./computer-use-native-selection.cjs');
nativeSelection.withNativeSelection(root,()=>{
if(values['relocate-source-from']&&(!values['prepare-only']||!fs.existsSync(file)))throw Error('Explicit source relocation requires an existing receipt and --prepare-only after native shutdown');
if(fs.existsSync(file)){const previous=JSON.parse(fs.readFileSync(file,'utf8'));if(JSON.stringify(previous)!==JSON.stringify(receipt)){
 if(!values['relocate-source-from'])throw Error('Development receipt differs; use explicit source relocation with the original profile');
 require('./relocate-computer-use-source.cjs').relocateSource({file,previous,receipt,from:values['relocate-source-from']});
}}
else fs.writeFileSync(file,JSON.stringify(receipt),{flag:'wx',mode:0o600});
});
const selectionOwner=require('./computer-use-source-owner.cjs').holdSourceSelectionOwner(root,sourceRoot);
const publicOrigin=require('../../packages/desktop-app/shared/computer-use-development.cjs').resolveComputerUseDevelopmentPublicOrigin();
const tailscaleOrigin=require('../../packages/desktop-app/shared/computer-use-development.cjs').resolveComputerUseDevelopmentTailscaleOrigin();
const env={...process.env,AGLIT_REMOTE_ACCESS_ENABLED:process.env.AGLIT_REMOTE_ACCESS_ENABLED || '1',...(tailscaleOrigin?{AGLIT_DEV_TAILSCALE_ORIGIN:tailscaleOrigin}:{}),AGLIT_PUBLIC_API_URL:publicOrigin,AGLIT_PUBLIC_API_BASE_URL:publicOrigin,AGLIT_LOCAL_PUBLIC_API_ORIGIN:publicOrigin,AGLIT_REMOTE_TUNNELS_ENABLED:process.env.AGLIT_DEV_REMOTE_TUNNELS_ENABLED || '0',AGLIT_TUNNEL_PROVIDER:process.env.AGLIT_DEV_TUNNEL_PROVIDER || 'disabled',AGLIT_REMOTE_APP_HOST:new URL(publicOrigin).host,AGLIT_REMOTE_DOMAIN:process.env.AGLIT_DEV_REMOTE_DOMAIN || new URL(publicOrigin).hostname.replace(/^console\./,''),NODE_PATH:[path.join(sourceRoot,'node_modules'),path.join(sourceRoot,'packages','desktop-app','node_modules'),process.env.NODE_PATH].filter(Boolean).join(path.delimiter),NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:sourceRoot,AGLIT_DEV_COMPUTER_USE_ROOT:root,AGLIT_DEV_USER_DATA_PATH:profile,AGLIT_DEV_ELECTRON_USER_DATA_PATH:profile,AGLIT_DEV_USE_PACKAGED_USER_DATA:'0'};
// Trust the same private Dev Worker as the web launcher. Import only its public
// identity; the Worker's private signing key never enters the Desktop process.
const publicApi=(env.AGLIT_PUBLIC_API_URL||env.PUBLIC_API_URL||'').replace(/\/$/,'');
if(['https://dev.aglit.ai','https://dev.aglit.ai/api','http://127.0.0.1:58887','http://127.0.0.1:58887/api'].includes(publicApi)){
  const vars=path.join(os.homedir(),'.aglit-ai/development/private-dev-api/.dev.vars');
  const entries=[...fs.readFileSync(vars,'utf8').matchAll(/^AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY\s*=\s*(.+)$/gm)];
  if(entries.length!==1)throw Error('Existing private Dev Worker public identity required');
  const key=JSON.parse(entries[0][1]);
  if(typeof key!=='string'||!key||crypto.createPublicKey({key:Buffer.from(key,'base64'),format:'der',type:'spki'}).asymmetricKeyType!=='rsa')
    throw Error('Private Dev Worker identity must be an RSA public SPKI key');
  env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY=key;
  env.AGLIT_REMOTE_DOMAIN??='dev.aglit.ai';
  env.AGLIT_REMOTE_APP_HOST??='dev.aglit.ai';
}
const developmentConfiguration = require('../../packages/desktop-app/shared/computer-use-development.cjs');
developmentConfiguration.readComputerUseDevelopment(env);
Object.assign(env, developmentConfiguration.resolveComputerUseDevelopmentNativeEnvironment(env));
const dist = path.resolve(path.dirname(entry), '../..');
if (path.join(dist,'desktop-app','electron','main.js') !== entry) throw Error('Use the canonical compiled Electron main entry');
// Use the same provider dependency closure and runtime resolver as launch-electron.
process.env.AGLIT_ELECTRON_DIST_DIR = dist;
const runtimeBase = process.env.AGLIT_DEV_RUNTIME_ROOT_BASE || path.join(root,'runtime-emulation');
const runtime = require('../../packages/desktop-app/scripts/prepare-dev-runtime-emulation').prepareDevRuntimeEmulationRoot({baseDir:runtimeBase});
env.AGLIT_ELECTRON_DIST_DIR = dist;
env.AGLIT_DEV_RUNTIME_ROOT_BASE = runtimeBase;
env.AGLIT_RUNTIME_ROOT = runtime.runtimeRoot;
env.AGLIT_AI_PATH = runtime.resourcesRoot;

if (values.helper) env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE = values.helper;
if(env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE){
 const helper = env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE;
 // The final native-helper preparation below verifies the signature and pin.
 // Do it once, immediately before selecting this candidate.
 env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE=helper;
 // Reuse the input helper paired with this installed native generation.
 // Preparing the JS runtime alone does not provision native input binaries.
 const inputHelper=path.join(path.dirname(path.dirname(helper)),'app.asar.unpacked','dist-electron','desktop-app','bin','screen-capture-helper.app','Contents','MacOS','screen-capture-helper');
 if(!env.AGLIT_SCK_HELPER_PATH&&fs.existsSync(inputHelper))env.AGLIT_SCK_HELPER_PATH=inputHelper;


}
require('./computer-use-native-helpers.cjs').prepareNativeHelpers({env, sourceRoot, dist});
selectionOwner.assertCurrent();
const app=path.join(root,'source-app');
nativeSelection.withNativeSelection(root,()=>{
 nativeSelection.assertReceipt(root,receipt);selectionOwner.assertCurrent();
 fs.mkdirSync(app,{recursive:true,mode:0o700});if(fs.realpathSync(app)!==app)throw Error('Canonical source app required');fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({name:'aglit-computer-use-source',version:'5.0.0-local.1',main:entry}),{mode:0o600});
});
process.stdout.write(JSON.stringify({root,profile,ports:receipt.ports,entry,runtimeRoot:runtime.runtimeRoot,resourcesRoot:runtime.resourcesRoot,cliEnvironment:{NODE_ENV:'development',AGLIT_DEV_SOURCE_ROOT:sourceRoot,AGLIT_DEV_COMPUTER_USE_ROOT:root}},null,2)+'\n');
if(!values['prepare-only']) void (async()=>{
 // Build from this checkout so a fresh Dev install can accept paired streams.
 // A missing toolchain must not prevent unrelated account recovery.
 if (['darwin','win32'].includes(process.platform)) {
  try {
   require('../../packages/desktop-app/scripts/build-wireguard.cjs').buildWireGuard(process.platform,process.arch);
  } catch {
   console.warn('[dev] WireGuard helper build failed. Check Go and rebuild before using paired SSH or project streams.');
  }
 }
 const privateTransport = await require('./computer-use-private-transport.cjs').ensurePrivateDevelopmentTransport({receipt, origin:tailscaleOrigin, env});
 if(privateTransport)console.log('[dev] Private remote-access route verified: '+privateTransport.origin);
 if(process.platform==='win32'&&!env.AGLIT_WINDOWS_INPUT_HELPER_PATH){
  // Source JS preparation does not install the native Windows input worker.
  // Keep the viewer on its acknowledged native path rather than PowerShell.
  require('node:child_process').execFileSync(process.execPath,[path.join(sourceRoot,'packages/desktop-app/scripts/build-windows-input-helper.js'),'--dev','--required'],{cwd:sourceRoot,env,stdio:'inherit',windowsHide:true,timeout:120000});
  env.AGLIT_WINDOWS_INPUT_HELPER_PATH=path.join(sourceRoot,'packages/desktop-app/native/windows-input-helper/bin/Debug/net8.0/win-x64/publish/WindowsInputHelper.exe');
  if(!fs.existsSync(env.AGLIT_WINDOWS_INPUT_HELPER_PATH))throw Error('Source Windows input helper build did not produce its native worker');
 }
 // Launch Services keeps macOS privacy grants attached to Electron, rather
 // than attributing a source app launched over SSH to Node/sshd.
 const publicEnvironment=['PATH','NODE_PATH','NODE_ENV','AGLIT_DEV_SOURCE_ROOT','AGLIT_DEV_COMPUTER_USE_ROOT',
  'AGLIT_DEV_USER_DATA_PATH','AGLIT_DEV_ELECTRON_USER_DATA_PATH','AGLIT_DEV_USE_PACKAGED_USER_DATA',
  'AGLIT_ELECTRON_DIST_DIR','AGLIT_DEV_RUNTIME_ROOT_BASE','AGLIT_RUNTIME_ROOT','AGLIT_AI_PATH',
  'AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE','AGLIT_SCK_HELPER_PATH','AGLIT_WINDOWS_INPUT_HELPER_PATH','AGLIT_PUBLIC_API_URL',
  'AGLIT_PUBLIC_API_BASE_URL','AGLIT_LOCAL_PUBLIC_API_ORIGIN','AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN',
  'AGLIT_DEV_TAILSCALE_ORIGIN','AGLIT_REMOTE_ACCESS_ENABLED','AGLIT_REMOTE_TUNNELS_ENABLED','AGLIT_TUNNEL_PROVIDER','AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY','AGLIT_REMOTE_DOMAIN',
  'AGLIT_REMOTE_APP_HOST','VITE_DEV_SERVER_URL','VITE_DESKTOP_APP_PORT','AGLIT_VENV_DEST_PATH',
  'GOOGLE_LOGIN_CLIENT_ID','GOOGLE_LOGIN_IOS_CLIENT_ID','GOOGLE_CLIENT_ID','GOOGLE_IOS_CLIENT_ID','AGLIT_GOOGLE_OAUTH_REDIRECT_URI',
  'AGLIT_LOG_FILE_LEVEL','AGLIT_LOG_CONSOLE_LEVEL','AGLIT_ACCOUNT_ALLOW_LOOPBACK_HTTP','MODEL_PROXY_PORT','AGLIT_MANAGED_CREATE_LOCAL_WINDOW'];
 const guiArgs=['-n','-W','-a',path.resolve(executable,'../../..')];
 // Launch Services otherwise gives the app /dev/null for stdout and stderr, which
 // discards errors only printed to the console (for example the Pipelines
 // controller's restore failure). Capture by default; rotate one generation
 // before launch so the files stay bounded. AGLIT_DEV_CAPTURE_STARTUP=0 opts out.
 if(env.AGLIT_DEV_CAPTURE_STARTUP!=='0'){
  const logs=path.join(profile,'logs');fs.mkdirSync(logs,{recursive:true,mode:0o700});
  for(const name of ['source-stdout.log','source-stderr.log']){
   const file=path.join(logs,name);
   try{if(fs.statSync(file).size>20*1024*1024)fs.renameSync(file,file+'.1');}catch{/* No previous log. */}
  }
  guiArgs.push('--stdout',path.join(logs,'source-stdout.log'),'--stderr',path.join(logs,'source-stderr.log'));
 }
 for(const key of publicEnvironment)if(env[key]!==undefined)guiArgs.push('--env',`${key}=${env[key]}`);
 guiArgs.push('--args',app,'--computer-use');
 const child=nativeSelection.admitNativeLaunch(root,receipt,()=>process.platform==='darwin'
  ? spawn('/usr/bin/open',guiArgs,{cwd:sourceRoot,env,stdio:'inherit'})
  : spawn(executable,[app,'--computer-use'],{cwd:sourceRoot,env,stdio:'inherit'}));
 // Normal source launches observe edits; native replacement is an explicit request.
 // Preserve an existing observer, including the supervisor's bounded update owner.
 // Its profile lock prevents duplicate watchers.
 if(env.AGLIT_DEV_AUTO_WATCH!=='0'){
  void (async()=>{
   const {control}=require('../../packages/cli/src/control.cjs');
   const config=path.join(profile,'ipc/sdk-ipc.json');
   const deadline=Date.now()+90000;
   while(Date.now()<deadline){
    let state;try{state=await control(config,'update-status');}catch{}
    if(state?.supported===true&&state.sourceEntry===entry&&Number.isSafeInteger(state.pid)&&
       (process.platform==='darwin'||state.pid===child.pid)){
     const lock=path.join(root,'source-watch.json');
     try{const owner=JSON.parse(fs.readFileSync(lock,'utf8'));
      if(owner.source===sourceRoot&&Number.isSafeInteger(owner.pid)&&owner.pid>0){
       process.kill(owner.pid,0);
       console.log('[dev] Existing source watcher preserved');return;
      }
     }catch{}
     const output=fs.openSync(path.join(root,'source-watch.log'),'a',0o600);
     try{
      const watcher=spawn(process.execPath,[path.join(sourceRoot,'scripts/dev/watch-computer-use.cjs'),
       '--root',root],{cwd:sourceRoot,env,stdio:['ignore',output,output],
       detached:true,windowsHide:true});
      watcher.once('error',error=>console.error('[dev] Source watcher unavailable: '+error.message));
      watcher.unref();
     }finally{fs.closeSync(output);}
     console.log('[dev] Automatic guarded source watching enabled');return;
    }
    if(child.exitCode!==null)return;
    await new Promise(resolve=>setTimeout(resolve,1000));
   }
   console.error('[dev] Source watcher waiting for original runtime readiness; inspect source startup logs.');
  })().catch(error=>console.error('[dev] Source watcher unavailable: '+error.message));
 }
 let stopping=false;
 const stop=async()=>{
  if(stopping)return;stopping=true;
  try{
   const {control}=require('../../packages/cli/src/control.cjs');
   const config=path.join(profile,'ipc/sdk-ipc.json');
   const original=await control(config,'status');
   if(!original.running||!Number.isSafeInteger(original.pid)||original.pid<=1)throw Error('Original source PID required');
   if(process.platform!=='darwin'&&original.pid!==child.pid)throw Error('Original source child changed');
   if(process.platform==='darwin'){
    const {execFileSync}=require('node:child_process');
    const command=execFileSync('/bin/ps',['-ww','-p',String(original.pid),'-o','args='],{encoding:'utf8',timeout:5000});
    if(command.trim()!==[executable,app,'--computer-use'].join(' '))throw Error('Source process changed');
   }
   let waitingReason;
   for(;;){
    const ready=await control(config,'update-status');
    if(ready.pid!==original.pid)throw Error('Source process changed');
    // Native preparation checkpoints chats and owns pipeline retirement holds.
    // A caller-side busy check can prevent that recovery path from ever running.
    const result=await control(config,'update-prepare');
    if(result.pid!==original.pid)throw Error('Source process changed');
    if(result.quitting)break;
    if(result.activation==='next-launch')throw Error('Native checkpointed restart unavailable; update prepared for next launch');
    const reason=typeof result.busyReason==='string'?result.busyReason:'native retirement readiness';
    if(reason!==waitingReason){console.error('[dev] Source shutdown waiting for '+reason+'.');waitingReason=reason;}
    await new Promise(resolve=>setTimeout(resolve,2000));
   }
  }catch{console.error('Could not confirm normal source shutdown; existing work was preserved.');stopping=false;}
 };
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>void stop());
 process.on('message',message=>{if(message&&Object.keys(message).join(',')==='kind'&&message.kind==='aglit-development-stop-v1')void stop();});
 child.on('error',error=>{process.stderr.write(error.message+'\n');process.exitCode=1});
 child.on('exit',code=>{process.exitCode=code??1;if(process.connected)process.disconnect()});
})().catch(error=>{console.error(error.message);process.exitCode=1;});
