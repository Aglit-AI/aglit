#!/usr/bin/env node
'use strict';

// Start the actual development Host. VM creation, enrollment, lifecycle and
// guest provisioning remain inside that app, including on an empty machine.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'../../..');
function options(args,env=process.env){
 const value={app:env.AGLIT_MAC_STORE_DEVELOPMENT_APP||path.join(os.homedir(),'Applications/Aglit Host Local Dev.app'),profileId:env.AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID||undefined,compileOnly:false,desktopSourceRoot:env.AGLIT_MAC_STORE_DESKTOP_SOURCE_ROOT||root};
 const seen=new Set();
 for(let i=0;i<args.length;i++){
  const flag=args[i];if(seen.has(flag))throw Error('Duplicate Host development option');seen.add(flag);
  if(flag==='--compile-only')value.compileOnly=true;
  else if(flag==='--cli-setup')value.cliSetup=true;
  else if(flag==='--app'&&args[i+1])value.app=args[++i];
  else if(flag==='--profile-id'&&args[i+1])value.profileId=args[++i];
  else if(flag==='--desktop-source-root'&&args[i+1])value.desktopSourceRoot=args[++i];
  else throw Error('Use Host development [--app /absolute/Aglit.app] [--profile-id UUID] [--desktop-source-root /absolute/checkout] [--cli-setup] [--compile-only]. VM request files are not used.');
 }
 if(!path.isAbsolute(value.app)||path.resolve(value.app)!==value.app||!value.app.endsWith('.app'))throw Error('An absolute development Host app path is required');
 if(value.profileId&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.profileId))throw Error('A development profile UUID is required');
 if(!path.isAbsolute(value.desktopSourceRoot)||path.resolve(value.desktopSourceRoot)!==value.desktopSourceRoot||value.desktopSourceRoot.length>4096||/[\0\r\n]/.test(value.desktopSourceRoot))throw Error('An absolute Desktop source checkout is required');
 return value;
}
const native=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024*1024}).trim();
async function main(args=process.argv.slice(2)){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native Apple silicon Host development required');
 const selected=options(args);
 if(selected.compileOnly){const output=path.join(root,'packages/host-app/.dev/live-host-compile');const built=await require('./watch-mac-host.cjs').compileHostSource(root,output);await built.close();console.info('Live Host source compilation passed; no Host or VM was started');return;}
 const desktopScripts=path.join(selected.desktopSourceRoot,'packages/desktop-app/scripts');
 for(const [file,isDirectory]of [[selected.desktopSourceRoot,true],...['dev-electron-watcher.js','customer-development-guest-adapter.cjs'].map(name=>[path.join(desktopScripts,name),false])]){
  const s=fs.lstatSync(file);
  if(s.isSymbolicLink()||fs.realpathSync(file)!==file||s.uid!==process.getuid()||(s.mode&0o022)||(isDirectory?!s.isDirectory():!s.isFile()||s.nlink!==1))throw Error('Owned canonical Desktop compiler source required');
 }
 const sourceEnvironment={...process.env};for(const key of Object.keys(sourceEnvironment))if(key.startsWith('GIT_'))delete sourceEnvironment[key];
 if(execFileSync('/usr/bin/git',['-C',selected.desktopSourceRoot,'rev-parse','--show-toplevel'],{env:sourceEnvironment,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000,maxBuffer:4096}).trim()!==selected.desktopSourceRoot)throw Error('Original Desktop checkout root required');
 const app=selected.app;
 if(!fs.existsSync(app))throw Error('Build the signed development Host through the existing Mac Store development workflow, then run Host development with --app. The Host creates its VM on first setup.');
 const stat=fs.lstatSync(app);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||fs.realpathSync(app)!==app)throw Error('An owned canonical development Host app is required');
 native('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.mobile" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',app]);
 const entry=JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/customer-host-entry.json'),'utf8'));
 const source=native('/usr/bin/git',['-C',root,'rev-parse','HEAD']);
 if(entry.kind!=='aglit-mac-store-controller-entry-v1'||! /^[a-f0-9]{40}$/.test(entry.sourceCommit))throw Error('A signed native development Host shell is required');
 // JavaScript edits use the live compiler. Re-sign only if the native shell or
 // its development loader changed, never for ordinary renderer/controller edits.
 native('/usr/bin/git',['-C',root,'cat-file','-e',entry.sourceCommit+':packages/desktop-app/store-controller/mac-development-bootstrap.ts']);
 native('/usr/bin/git',['-C',root,'diff','--quiet',entry.sourceCommit,'--','packages/host-app/native','packages/desktop-app/native/mac-store-vm-engine.swift','packages/desktop-app/electron-builder.mac-development.config.cjs','packages/desktop-app/resources/PrivacyInfo.mac-store.xcprivacy',':(glob)packages/desktop-app/resources/entitlements.mac-store*.plist','packages/host-app/resources',':(exclude,glob)packages/host-app/native/*-store-billing.*',':(exclude)packages/host-app/resources/windows-store-development-priconfig.xml','packages/desktop-app/store-controller/main.ts','packages/desktop-app/store-controller/mac-development-bootstrap.ts','scripts/deploy/build-mac-store-runtime.cjs','scripts/vm/mac/customer-vendor-bootstrap.swift','scripts/vm/mac/customer-vendor-bootstrap-native.swift']);
 for(const name of ['mac-store-billing.cc','mac-store-billing.swift']){
  const desktopFile='packages/desktop-app/native/'+name;
  const ownEntry=native('/usr/bin/git',['-C',root,'ls-tree',entry.sourceCommit,'--',desktopFile]);
  const signedFile=ownEntry?desktopFile:'packages/host-app/native/'+name;
  const billingSource=execFileSync('/usr/bin/git',['-C',root,'show',entry.sourceCommit+':'+signedFile],{stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024*1024});
  if(!billingSource.equals(fs.readFileSync(path.join(root,desktopFile))))throw Error('Rebuild the signed native development shell after changing the StoreKit source');
 }
 const profile=path.join(app,'Contents/embedded.provisionprofile');
 const decoded=execFileSync('/usr/bin/security',['cms','-D','-i',profile],{stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:2*1024*1024});
 const admission=JSON.parse(execFileSync('/usr/bin/python3',['-c','import sys,plistlib,json,datetime;p=plistlib.loads(sys.stdin.buffer.read());print(json.dumps({"team":p.get("TeamIdentifier"),"devices":p.get("ProvisionedDevices",[]),"expires":p["ExpirationDate"].replace(tzinfo=datetime.timezone.utc).timestamp()}))'],{input:decoded,stdio:['pipe','pipe','pipe'],timeout:30000,maxBuffer:65536}));
 // macOS validates the actual device binding at launch; a claimed hardware
 // UUID is not provisioning authority and is not a substitute for launch.
 if(JSON.stringify(admission.team)!==JSON.stringify(['JXF6MR68Q8'])||!admission.devices.length||admission.expires*1000<=Date.now())throw Error('An existing valid development provisioning profile is required');
 const {randomUUID}=require('node:crypto'),{compileHostSource}=require('./watch-mac-host.cjs');
 const base=path.join(root,'packages/host-app/.dev/live-host-sessions');
 fs.mkdirSync(base,{recursive:true,mode:0o700});const bs=fs.lstatSync(base);if(bs.isSymbolicLink()||bs.uid!==process.getuid()||(bs.mode&0o077)||fs.realpathSync(base)!==base)throw Error('Private Host source directory required');
 const id=randomUUID(),output=path.join(base,id),built=await compileHostSource(root,output,{watch:true});
 const executable=path.join(app,'Contents/MacOS',native('/usr/bin/plutil',['-extract','CFBundleExecutable','raw','-o','-',path.join(app,'Contents/Info.plist')]));
 let stopping=false,closed=false,timer,monitor,hostPid,restartAt,restartHeld=false,launchDeadline,observing=false,transport,desktopWatcher,started,launchSequence=0;
 const initialStarted=new Promise(resolve=>{started=resolve});
 const alive=pid=>{try{process.kill(pid,0);return true}catch(error){if(error.code==='ESRCH')return false;throw error}};
 const close=async()=>{if(closed)return;closed=true;clearTimeout(timer);clearInterval(monitor);for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(sig,stop);try{await transport?.close();await desktopWatcher?.close()}finally{await built.close()}};
 const fail=error=>{console.error(error.message);process.exitCode=1;void close()};
 const stop=()=>{if(stopping)return;stopping=true;transport.requestStop();timer=setTimeout(()=>{
  console.error('Host is still joining its original guest shutdown; keeping its source transport and compiler available.');
 },45000)};
 const validateHostPid=pid=>{
    const row=native('/bin/ps',['-ww','-p',String(pid),'-o','uid=,comm=']),match=/^(\d+)\s+(.+)$/.exec(row);
    if(!match||Number(match[1])!==process.getuid()||match[2]!==executable)throw Error('Original development Host process required');
    const args=native('/bin/ps',['-ww','-p',String(pid),'-o','args=']).split(/\s+/);
    if(!args.includes('--aglit-host-source='+id)||!args.includes('--aglit-host-source-transport='+transport.port+':'+transport.publicKey))throw Error('Original development source session required');
 };
 try{
  transport=await require('./host-source-transport.cjs').createHostSourceTransport({output,id,validateHostPid,
   onStarted:pid=>{if(hostPid&&hostPid!==pid&&alive(hostPid))throw Error('Development Host already owns this source session');hostPid=pid;restartAt=undefined;restartHeld=false;launchDeadline=undefined;started();console.info(JSON.stringify({kind:'aglit-native-host-source-started-v1',pid,source}));},
   onRestartRequested:pid=>{if(pid!==hostPid||stopping||restartAt)throw Error('Original live development Host required');restartAt=Date.now();restartHeld=false;},
   onRestartRejected:pid=>{if(pid!==hostPid||stopping||!restartAt)throw Error('Original pending development Host restart required');restartAt=undefined;restartHeld=false;console.info(JSON.stringify({kind:'aglit-native-host-source-restart-vetoed-v1',pid}));}
  });
  const developmentEnv={...process.env,NODE_ENV:'development'};
  delete developmentEnv.AGLIT_DEV_AUTO_RESTART;
  // The Host-only frozen graph already admits Tailwind's watcher. Pass that
  // exact installation instead of requiring an unrelated root workspace install.
  const hostRequire=require('../../../scripts/deploy/store-controller-toolchain.cjs').toolchainRequire(root);
  const watcherRequire=createRequire(hostRequire.resolve('tailwindcss/package.json'));
  if(!selected.cliSetup)desktopWatcher=require(path.join(desktopScripts,'dev-electron-watcher.js')).runDevElectronWatcher(developmentEnv,{
   guestAdapter:require(path.join(desktopScripts,'customer-development-guest-adapter.cjs')).createCustomerDevelopmentGuestAdapter({sourceTransport:transport}),
   fileWatcher:watcherRequire('chokidar'),
  });
  // LaunchServices starts a clean process. Never inherit the running Host's
  // private profile/SDK environment into its replacement.
  const launch=async()=>{
   launchDeadline=Date.now()+30000;
   const logs=path.join(output,'native-'+(++launchSequence));for(const suffix of ['.out.log','.err.log'])fs.writeFileSync(logs+suffix,'',{flag:'wx',mode:0o600});
   const child=spawn('/usr/bin/open',[...(selected.profileId?['-n']:[]),'-a',app,'--env','AGLIT_HOST_DEV_CLI_SETUP='+(selected.cliSetup?'1':'0'),'--stdout',logs+'.out.log','--stderr',logs+'.err.log','--args','--aglit-host-source='+id,'--aglit-host-source-transport='+transport.port+':'+transport.publicKey,...(selected.profileId?['--aglit-mac-development-profile='+selected.profileId]:[])],{stdio:'inherit'});
   await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Development Host launch failed')));});
  };
  monitor=setInterval(()=>{if(observing||closed)return;observing=true;void(async()=>{
   if(hostPid&&!alive(hostPid)){hostPid=undefined;if(restartAt&&!stopping){restartAt=undefined;await launch()}else{await close();return}}
   // The original Host owns bounded guest transaction/shutdown joins. A slow
   // join is not permission to close its source transport or compiler beneath it.
   if(restartAt&&!stopping&&!restartHeld&&Date.now()-restartAt>45000){validateHostPid(hostPid);restartHeld=true;console.error(JSON.stringify({kind:'aglit-native-host-source-restart-held-v1',pid:hostPid,phase:'original-host-cleanup'}));}
   if(launchDeadline&&Date.now()>launchDeadline)throw Error('Host did not start its source session; preserve any already running Host and inspect its startup error');
  })().catch(fail).finally(()=>{observing=false})},200);
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,stop);
  console.info(JSON.stringify({kind:'aglit-native-host-development-v1',source,nativeShellSource:entry.sourceCommit,desktopSourceRoot:selected.desktopSourceRoot,vmLifecycleOwner:'Aglit Host',rendererReload:true,controllerRestart:true}));
  await launch();
  let timeout;try{await Promise.race([initialStarted,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Host source session did not start; preserve the existing Host')),30000)})])}finally{clearTimeout(timeout)}
 }catch(error){await close();throw error;}
}
module.exports={main,options};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
