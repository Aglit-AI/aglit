#!/usr/bin/env node
'use strict';

// Start the actual development Host. VM creation, enrollment, lifecycle and
// guest provisioning remain inside that app, including on an empty machine.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
function options(args,env=process.env){
 const value={app:env.AGLIT_MAC_STORE_DEVELOPMENT_APP||path.join(os.homedir(),'Applications/Aglit Host Local Dev.app'),compileOnly:false};
 const seen=new Set();
 for(let i=0;i<args.length;i++){
  const flag=args[i];if(seen.has(flag))throw Error('Duplicate Host development option');seen.add(flag);
  if(flag==='--compile-only')value.compileOnly=true;
  else if(flag==='--app'&&args[i+1])value.app=args[++i];
  else if(flag==='--profile-id'&&args[i+1])value.profileId=args[++i];
  else throw Error('Use Host development [--app /absolute/Aglit.app] [--profile-id UUID] [--compile-only]. VM request files are not used.');
 }
 if(!path.isAbsolute(value.app)||path.resolve(value.app)!==value.app||!value.app.endsWith('.app'))throw Error('An absolute development Host app path is required');
 if(value.profileId&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.profileId))throw Error('A development profile UUID is required');
 return value;
}
const native=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024*1024}).trim();
async function main(args=process.argv.slice(2)){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native Apple silicon Host development required');
 const selected=options(args);
 if(selected.compileOnly){const output=path.join(root,'packages/host-app/.dev/live-host-compile');const built=await require('./watch-mac-host.cjs').compileHostSource(root,output);await built.close();console.info('Live Host source compilation passed; no Host or VM was started');return;}
 const app=selected.app;
 if(!fs.existsSync(app))throw Error('Build the signed development Host through the existing Mac Store development workflow, then run Host development with --app. The Host creates its VM on first setup.');
 const stat=fs.lstatSync(app);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||fs.realpathSync(app)!==app)throw Error('An owned canonical development Host app is required');
 native('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop.store" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',app]);
 const entry=JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/customer-host-entry.json'),'utf8'));
 const source=native('/usr/bin/git',['-C',root,'rev-parse','HEAD']);
 if(entry.kind!=='aglit-mac-store-controller-entry-v1'||! /^[a-f0-9]{40}$/.test(entry.sourceCommit))throw Error('A signed native development Host shell is required');
 // JavaScript edits use the live compiler. Re-sign only if the native shell or
 // its development loader changed, never for ordinary renderer/controller edits.
 native('/usr/bin/git',['-C',root,'cat-file','-e',entry.sourceCommit+':packages/host-app/src/mac-development-bootstrap.ts']);
 native('/usr/bin/git',['-C',root,'diff','--quiet',entry.sourceCommit,'--','packages/host-app/native','packages/host-app/resources','packages/host-app/src/main.ts','packages/host-app/src/mac-development-bootstrap.ts','scripts/deploy/build-mac-store-runtime.cjs','scripts/vm/mac/customer-vendor-bootstrap.swift','scripts/vm/mac/customer-vendor-bootstrap-native.swift']);
 const profile=path.join(app,'Contents/embedded.provisionprofile');
 const decoded=execFileSync('/usr/bin/security',['cms','-D','-i',profile],{stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:2*1024*1024});
 const admission=JSON.parse(execFileSync('/usr/bin/python3',['-c','import sys,plistlib,json,datetime;p=plistlib.loads(sys.stdin.buffer.read());print(json.dumps({"team":p.get("TeamIdentifier"),"devices":p.get("ProvisionedDevices",[]),"expires":p["ExpirationDate"].replace(tzinfo=datetime.timezone.utc).timestamp()}))'],{input:decoded,stdio:['pipe','pipe','pipe'],timeout:30000,maxBuffer:65536}));
 // macOS validates the actual device binding at launch; a claimed hardware
 // UUID is not provisioning authority and is not a substitute for launch.
 if(JSON.stringify(admission.team)!==JSON.stringify(['JXF6MR68Q8'])||!admission.devices.length||admission.expires*1000<=Date.now())throw Error('An existing valid development provisioning profile is required');
 const {randomUUID}=require('node:crypto'),{compileHostSource,atomic}=require('./watch-mac-host.cjs');
 const base=path.join(os.homedir(),'Library/Containers/ai.aglit.desktop.store/Data/Library/Application Support/Aglit Host Source');
 fs.mkdirSync(base,{recursive:true,mode:0o700});const bs=fs.lstatSync(base);if(bs.isSymbolicLink()||bs.uid!==process.getuid()||(bs.mode&0o077)||fs.realpathSync(base)!==base)throw Error('Private Host source directory required');
 const id=randomUUID(),output=path.join(base,id),built=await compileHostSource(root,output,{watch:true});
 let stopping=false,timer,closed=false;
 const close=async()=>{if(closed)return;closed=true;clearTimeout(timer);watcher.close();for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(sig,stop);await built.close();};
 const stop=()=>{if(stopping)return;stopping=true;atomic(path.join(output,'stop.json'),JSON.stringify({kind:'aglit-host-source-stop-v1'}));timer=setTimeout(()=>{console.error('Host has not finished its normal shutdown; preserving source files');void close().finally(()=>{process.exitCode=1})},45000)};
 for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,stop);
 const watcher=fs.watch(output,(_event,name)=>{if(name==='closed.json')void close();});
 console.info(JSON.stringify({kind:'aglit-native-host-development-v1',source,nativeShellSource:entry.sourceCommit,vmLifecycleOwner:'Aglit Host',rendererReload:true,controllerRestart:true}));
 try{const child=spawn('/usr/bin/open',[...(selected.profileId?['-n']:[]),'-a',app,'--args','--aglit-host-source='+id,...(selected.profileId?['--aglit-mac-development-profile='+selected.profileId]:[])],{stdio:'inherit'});
  await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Development Host launch failed')));});
  const deadline=Date.now()+30000;while(!fs.existsSync(path.join(output,'started.json'))&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  if(!fs.existsSync(path.join(output,'started.json')))throw Error('Host did not start its source session; preserve any already running Host and inspect its startup error');
 }catch(error){await close();throw error;}
}
module.exports={main,options};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
