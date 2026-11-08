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
if(!isMainThread){
 originalProfile(workerData.profile,workerData.selectionFile);
 if(workerData.pid!==process.pid)throw Error('Original native occurrence required');
 const {nativeProcessIdentity}=require('../../pipeline-app/scripts/package-cd-dispatcher.cjs');
 let retention;
 const originalRetention=()=>retention??=require('../../pipeline-app/src/pipeline-controller-custody.cjs').createControllerParentRetention();
 const selection=require('../../pipeline-app/src/pipeline-controller-selection.cjs').createControllerSelection(workerData.selectionFile);
 let queue=Promise.resolve();
 parentPort.on('message',request=>{
  queue=queue.then(async()=>{
   try{
    if(!request||!Number.isSafeInteger(request.id)||request.id<1||!Array.isArray(request.args))throw Error();
    let value;
    switch(request.operation){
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
   selection:{exists:()=>fs.existsSync(selectionFile),read:()=>call('read'),write:(value,expected)=>call('write',[value,expected||null])},
   retention:{retain:worker=>call('retain',[worker||null]),close:()=>call('release')},
   async close(){if(pending.size||failed)throw failure();closed=true;await worker.terminate();},
  };
 }
 module.exports={createDevelopmentControllerMetadata};
}
