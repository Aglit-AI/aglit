"use strict";
// Source Dev only. The existing native checks run unchanged in one same-process
// worker; private metadata never becomes an execution or enrollment capability.
const fs=require('node:fs'),path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {readComputerUseDevelopment}=require('./computer-use-development.cjs');
function originalProfile(profile,selectionFile){
 const receipt=readComputerUseDevelopment();
 if(process.platform!=='win32'||process.env.NODE_ENV!=='development'||!receipt||
    receipt.profile!==profile||fs.realpathSync(profile)!==profile||
    selectionFile!==path.join(profile,'pipelines','controller-selection.json')||
    fs.realpathSync(process.execPath)!==receipt.executable)
  throw Error('Original Windows source metadata owner required');
}

// Only the original source metadata worker may prepare this SAME-activation
// relocation. Private native leases remain held until the ordinary selection CAS.
async function prepareReadyRelocation(profile,selectionFile,selected,candidate){
 originalProfile(profile,selectionFile);
 const crypto=require('node:crypto'),{validateManifest,verifyManifest}=require('../../pipeline-app/src/pipeline-controller-manifest.cjs');
 const {holdPrivateFiles,holdPublicFiles}=require('../api/src/services/deploy/runtime-release-windows-custody.cjs');
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),sha=v=>crypto.createHash('sha256').update(v).digest('hex');
 const need=v=>{if(!v)throw Error('Original ready controller relocation custody unavailable');};
 const root=path.dirname(profile),stateRoot=path.join(profile,'pipelines'),catalogFile=path.join(stateRoot,'state.json');
 const generation=value=>{if(typeof value!=='string'||!path.isAbsolute(value)||path.normalize(value)!==value)return false;const parts=path.relative(root,value).split(path.sep);return parts.length===4&&parts[0]==='watched-generations'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parts[1])&&parts[2]==='desktop-app'&&parts[3]==='electron';};
 if(selected?.phase!=='ready'||candidate?.root===selected.candidate?.root)return;
 need(generation(selected.candidate.root)&&generation(candidate.root));
 try{fs.lstatSync(selected.candidate.root);return;}catch(error){if(error.code!=='ENOENT')throw error;}
 const authority=await holdPrivateFiles(profile,[selectionFile,catalogFile],profile);let physical,transferred=false;
 try{
  const selectionBytes=fs.readFileSync(selectionFile),catalogBytes=fs.readFileSync(catalogFile),actualSelected=JSON.parse(selectionBytes),catalog=JSON.parse(catalogBytes);
  authority.assertCurrent();need(same(actualSelected,selected)&&selectionBytes.equals(Buffer.from(JSON.stringify(selected))));
  const manifest=validateManifest(selected.candidate.manifest),binding=selected.activation,occurrence=selected.occurrence;
  need(selected.version===1&&/^[a-f0-9]{64}$/.test(selected.stateSha256||'')&&Number.isSafeInteger(occurrence?.pid)&&occurrence.pid>1&&typeof occurrence.birth==='string'&&occurrence.birth.length>0);
  need(binding?.version===1&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(binding.id||'')&&binding.manifestSha256===sha(JSON.stringify(manifest))&&/^[a-f0-9]{64}$/.test(binding.previousStateSha256||''));
  need(same(catalog.controllerActivation,binding)&&!Object.hasOwn(catalog,'controllerDrain')&&manifest.files.length===5);
  const current=validateManifest(candidate.manifest);need(current.files.length===5&&same(current.files,manifest.files));
  physical=await holdPublicFiles(path.dirname(candidate.root),[...current.files.map(file=>path.join(candidate.root,file.path)),path.join(candidate.root,'pipeline-controller-manifest.json'),path.join(candidate.root,'main.js')]);
  const relocated={root:candidate.root,manifest};let closed=false,recorded=false;
  const assertCurrent=()=>{
   need(!closed&&!recorded);authority.assertCurrent();physical.assertCurrent();
   need(fs.readFileSync(selectionFile).equals(selectionBytes)&&fs.readFileSync(catalogFile).equals(catalogBytes));
   try{fs.lstatSync(selected.candidate.root);need(false);}catch(error){if(error.code!=='ENOENT')throw error;}
   try{process.kill(occurrence.pid,0);need(false);}catch(error){if(error.code!=='ESRCH')throw error;}
   need(same(validateManifest(JSON.parse(fs.readFileSync(path.join(candidate.root,'pipeline-controller-manifest.json')))),current));
   verifyManifest(candidate.root,current,{nativeCustody:physical});need(verifyManifest(relocated.root,manifest,{nativeCustody:physical}).manifestSha256===binding.manifestSha256);
  };
  const close=async()=>{if(closed)return;closed=true;try{await physical.close();}finally{await authority.close();}};
  assertCurrent();transferred=true;
  return {candidate:relocated,selectionBytes,assertCurrent,async record(value){assertCurrent();need(same(value.binding,binding)&&value.root===relocated.root&&value.manifestSha256===binding.manifestSha256);await authority.close();recorded=true;},close};
 }finally{if(!transferred){try{await physical?.close();}finally{await authority.close();}}}
}

if(!isMainThread){
 originalProfile(workerData.profile,workerData.selectionFile);
 if(workerData.pid!==process.pid)throw Error('Original native occurrence required');
 const {nativeProcessIdentity}=require('../../pipeline-app/scripts/package-cd-dispatcher.cjs');
 let retention,relocation;
 const originalRetention=()=>retention??=require('../../pipeline-app/src/pipeline-controller-custody.cjs').createControllerParentRetention();
 const selection=require('../../pipeline-app/src/pipeline-controller-selection.cjs').createControllerSelection(workerData.selectionFile);
 let queue=Promise.resolve();
 parentPort.on('message',request=>{
  queue=queue.then(async()=>{
   try{
    if(!request||!Number.isSafeInteger(request.id)||request.id<1||!Array.isArray(request.args))throw Error();
    let value;
    switch(request.operation){
     case 'prepareRelocation': if(request.args.length!==2||relocation)throw Error();relocation=await prepareReadyRelocation(workerData.profile,workerData.selectionFile,...request.args);value=relocation?{candidate:relocation.candidate,selectionBytes:relocation.selectionBytes}:null;break;
     case 'checkRelocation': if(request.args.length||!relocation)throw Error();relocation.assertCurrent();break;
     case 'recordRelocation': if(request.args.length!==1||!relocation)throw Error();await relocation.record(request.args[0]);break;
     case 'closeRelocation': if(request.args.length)throw Error();await relocation?.close();relocation=undefined;break;
     case 'identity': if(request.args.length!==1)throw Error();value=nativeProcessIdentity(request.args[0]);break;
     case 'read': if(request.args.length)throw Error();value=selection.read();break;
     case 'write': if(request.args.length!==2)throw Error();await selection.write(request.args[0],request.args[1]===null?undefined:Buffer.from(request.args[1]));break;
     case 'retain': if(request.args.length!==1)throw Error();await originalRetention().retain(request.args[0]||undefined);break;
     case 'release': if(request.args.length)throw Error();await originalRetention().close();break;
     default: throw Error();
    }
    parentPort.postMessage({id:request.id,ok:true,value});
   }catch{parentPort.postMessage({id:request?.id,ok:false});}
  });
 });
}else{
 function createDevelopmentControllerMetadata({profile,selectionFile}){
  originalProfile(profile,selectionFile);
  const app=require('electron').app;
  if(process.type!=='browser'||!app||app.isPackaged||!app.isReady()||fs.realpathSync(app.getPath('userData'))!==profile)
   throw Error('Original source Electron metadata owner required');
  const worker=new Worker(__filename,{workerData:{profile,selectionFile,pid:process.pid}});
  const pending=new Map();let sequence=0,closed=false,failed=false;
  const failure=()=>Error('Native source metadata custody is unavailable; original work is preserved');
  const fail=()=>{failed=true;for(const request of pending.values()){clearTimeout(request.timer);request.reject(failure());}pending.clear();worker.unref();};
  worker.on('error',fail);worker.on('exit',()=>{if(!closed)fail();});
  worker.on('message',message=>{
   const request=pending.get(message?.id);if(!request)return;
   if(!message||typeof message.ok!=='boolean'){fail();return;}
   pending.delete(message.id);clearTimeout(request.timer);
   message.ok?request.resolve(message.value):request.reject(failure());
   if(!pending.size)worker.unref();
  });
  worker.unref();
  function call(operation,args=[]){
   if(closed||failed)return Promise.reject(failure());
   worker.ref();const id=++sequence;
   return new Promise((resolve,reject)=>{
    // A deadline grants no closure or retry authority. Do not terminate a
    // possibly mutating native check merely because its caller stopped waiting.
    const timer=setTimeout(()=>{failed=true;reject(failure());},120000);timer.unref();
    pending.set(id,{resolve,reject,timer});
    try{worker.postMessage({id,operation,args});}catch{fail();}
   });
  }
  return {
   identity:pid=>call('identity',[pid]),
   async readyRelocation(selected,candidate){const value=await call('prepareRelocation',[selected,candidate]);if(!value)return;return{candidate:value.candidate,selectionBytes:Buffer.from(value.selectionBytes),assertCurrent:()=>call('checkRelocation'),record:(next,binding)=>call('recordRelocation',[{root:next.verified.root,manifestSha256:next.verified.manifestSha256,binding}]),close:()=>call('closeRelocation')};},
   selection:{exists:()=>fs.existsSync(selectionFile),read:()=>call('read'),write:(value,expected)=>call('write',[value,expected||null])},
   retention:{retain:worker=>call('retain',[worker||null]),close:()=>call('release')},
   async close(){if(pending.size||failed)throw failure();closed=true;await worker.terminate();},
  };
 }
 module.exports={createDevelopmentControllerMetadata};
}
