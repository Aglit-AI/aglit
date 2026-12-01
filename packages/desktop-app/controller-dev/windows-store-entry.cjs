'use strict';
// Native package identity is independent of Electron's source-development flag.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {app}=require('electron');
const selected=process.argv.filter(value=>value.startsWith('--source-launch='));
if(selected.length!==1)throw Error('One native source launch required');
const launch=selected[0].slice('--source-launch='.length),root=path.join(__dirname,'windows-store-development/launches');
const directory=path.dirname(launch);
if(path.dirname(directory)!==root||!/^[a-f0-9-]{36}$/.test(path.basename(directory))||path.basename(launch)!=='launch.json'||fs.realpathSync.native(directory)!==directory)throw Error('Original private source launch required');
const stat=fs.lstatSync(launch);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)throw Error('Private source launch required');
const log=fs.openSync(path.join(directory,'host.log'),'wx');
for(const method of ['log','warn','error'])console[method]=(...values)=>fs.writeSync(log,values.map(value=>value instanceof Error?(value.name+': '+value.message.slice(0,2048).replace(/(?:https?|wss?):\/\/\S+/g,'[endpoint]')):typeof value==='string'?value:JSON.stringify(value)).join(' ')+'\n');
const result=path.join(directory,'result.json');let finished=false,failureExit=0;
const finish=code=>{if(finished)return;finished=true;fs.writeFileSync(result,JSON.stringify({exitCode:code}),{flag:'wx'});};
process.on('uncaughtException',()=>{failureExit=1;console.error('Source package startup failed');app.quit();});
process.once('exit',code=>finish(failureExit||code));
try{
 const request=JSON.parse(fs.readFileSync(launch,'utf8'));
 if(Object.keys(request).sort().join(',')!=='args,familyName,kind'||request.kind!=='aglit-windows-store-source-launch-v1'||!Array.isArray(request.args)||request.args[0]!==path.join(__dirname,'main.cjs')||request.args.some(value=>typeof value!=='string'||value.length>4096))throw Error('Closed source launch required');
 const env={...process.env};for(const name of Object.keys(env))if(name.toLowerCase()==='psmodulepath')delete env[name];
 const native=JSON.parse(execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'windows-store-context.ps1')],{input:JSON.stringify({pid:process.pid,file:launch}),encoding:'utf8',env,windowsHide:true,timeout:20000,maxBuffer:65536}));
 if(native.familyName!==request.familyName||native.appContainer!==false||native.elevated!==false){
  fs.writeFileSync(path.join(directory,'context-rejected.json'),JSON.stringify(native),{flag:'wx'});
  throw Error('Native source package context differs from the Store desktop model');
 }
 app.setAppUserModelId(native.familyName+'!Aglit');
 // Source development only: opt-in loopback renderer debugging for remote QA when no Console desktop view is reachable.
 const debugPort=String(process.env.AGLIT_DEV_REMOTE_DEBUGGING_PORT||'');
 if(debugPort){if(!/^[1-9][0-9]{3,4}$/.test(debugPort)||Number(debugPort)>65535)throw Error('Invalid AGLIT_DEV_REMOTE_DEBUGGING_PORT');app.commandLine.appendSwitch('remote-debugging-address','127.0.0.1');app.commandLine.appendSwitch('remote-debugging-port',debugPort);console.warn('WARNING: source development renderer debugging enabled on loopback port '+debugPort+' (AGLIT_DEV_REMOTE_DEBUGGING_PORT)');}
 const probeDirectory=path.join(app.getPath('appData'),'Aglit Source Development','probe-'+crypto.randomUUID());fs.mkdirSync(probeDirectory,{recursive:true});
 const probe=path.join(probeDirectory,'state.json');fs.writeFileSync(probe,JSON.stringify({kind:'aglit-source-private-data-probe-v1'}),{flag:'wx'});
 const physicalProbe=fs.realpathSync.native(probe),privateRoot=path.join(process.env.LOCALAPPDATA,'Packages',native.familyName);
 const observation={kind:'aglit-windows-store-source-context-v1',...native,privateDataObserved:physicalProbe.toLowerCase().startsWith(privateRoot.toLowerCase()+path.sep),physicalProbe,electronPackaged:app.isPackaged};
 if(!observation.privateDataObserved)throw Error('Native package private data redirection unavailable');
 fs.writeFileSync(path.join(directory,'context.json'),JSON.stringify(observation),{flag:'wx'});fs.unlinkSync(probe);fs.rmdirSync(probeDirectory);
 fs.writeFileSync(path.join(directory,'started.json'),JSON.stringify({pid:process.pid}),{flag:'wx'});
 process.env.NODE_ENV='development';delete process.env.ELECTRON_RUN_AS_NODE;
 process.argv=[process.execPath,...request.args];
 if(request.args.includes('--shared-desktop-development')){
  if(request.args.filter(value=>value==='--shared-desktop-development').length!==1)throw Error('One native shared development session required');
  const source=request.args.filter(value=>value.startsWith('--aglit-host-source=')),transport=request.args.filter(value=>value.startsWith('--aglit-host-source-transport='));let capability;
  if(source.length||transport.length){if(source.length!==1||transport.length!==1||!/^--aglit-host-source=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(source[0]))throw Error('Native source session required');const match=/^--aglit-host-source-transport=([1-9][0-9]{0,4}):([A-Za-z0-9+/=]+)$/.exec(transport[0]);if(!match||Number(match[1])>65535)throw Error('Native source transport required');const der=Buffer.from(match[2],'base64');if(der.length!==44||der.toString('base64')!==match[2]||crypto.createPublicKey({key:der,format:'der',type:'spki'}).asymmetricKeyType!=='ed25519')throw Error('Desktop source key required');capability=Object.freeze({sessionId:source[0].slice('--aglit-host-source='.length),port:Number(match[1]),publicKey:match[2]});}
  Object.defineProperty(process,Symbol.for('aglit.native-windows-shared-development-v1'),{value:Object.freeze({kind:'aglit-native-windows-shared-development-v1',source:capability,reportReady:()=>{const ready=path.join(directory,'controller-ready.json');if(!fs.existsSync(ready))fs.writeFileSync(ready,JSON.stringify({kind:'aglit-native-development-host-ready-v1',pid:process.pid,electronVersion:process.versions.electron,nodeModuleVersion:process.versions.modules}),{flag:'wx'});}}),writable:false,configurable:false});
 }
 const stopFile=path.join(directory,'stop.json');
 const stop=setInterval(()=>{if(!fs.existsSync(stopFile))return;try{const stat=fs.lstatSync(stopFile);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>256||fs.realpathSync.native(stopFile)!==stopFile)return;const value=JSON.parse(fs.readFileSync(stopFile,'utf8'));if(Object.keys(value).join(',')==='kind'&&value.kind==='aglit-source-development-quit-v1')app.quit();}catch{}},500);stop.unref();
 app.once('will-quit',()=>clearInterval(stop));
 app.once('quit',(_event,code)=>finish(failureExit||code));
 require(path.join(__dirname,'main.cjs'));
}catch(error){console.error('Native package context admission failed',error instanceof Error?error.message.slice(0,256):'unavailable');finish(1);app.exit(1);}
