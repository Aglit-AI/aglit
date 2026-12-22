'use strict';
const contract=require('./pipeline-controller-protocol.cjs');
const returnedErrors=new WeakSet();
const missingRunnerBinding='No native device authorization is installed for this pipeline. The destination owner must authorize this repository pipeline before it can run there.';
// Exact messages the controller raises for a record it does not hold.
const recordNotFound=/^(?:Repository|Pipeline|Pipeline run|Pipeline command|Pipeline attempt) not found$/;
const recordLookups=new Set(['getPipeline','listRuns','getRun','getCommandLog','promoteRun','deployCandidate','cancelRun','cancelCommand','setGate','retryCommand','requestRun','setAdmissionHold','releaseAdmissionHold']);
const isControllerReturnedError=error=>!!error&&typeof error==='object'&&returnedErrors.has(error);
/** Private inherited IPC only. Function references are capabilities of this one
 * parent/child connection, never names resolved from caller-controlled globals. */
function createControllerPeer({endpoint,channel,dispatch,timeoutMs=180000}){
 const pending=new Map(),functions=new Map();let stopped=false,bytesPending=0,active=0,activeBytes=0;
 const encode=(value,depth=0,issued,group,isClose=false)=>{
  if(depth>64)throw Error('Controller IPC value nesting exceeded');
  if(typeof value==='function'){if(functions.size>=4096)throw Error('Controller callback capacity exceeded');const id=contract.randomUUID();functions.set(id,{value,group,isClose});group?.push(id);issued?.push(id);return {$controllerCapability:id};}
  if(value===undefined)return {$controllerUndefined:true};
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(v=>encode(v,depth+1,issued,group));
  if(typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Controller IPC accepts plain bounded data only');
  const scoped=typeof value.close==='function'?[]:group;
  const out={};for(const [key,item]of Object.entries(value)){if(['__proto__','constructor','prototype','$controllerCapability','$controllerUndefined'].includes(key))throw Error('Reserved controller IPC key');out[key]=encode(item,depth+1,issued,scoped,key==='close');}return out;
 };
 const decode=(value,depth=0)=>{
  if(depth>64)throw Error('Controller IPC value nesting exceeded');
  if(Array.isArray(value))return value.map(v=>decode(v,depth+1));
  if(value&&typeof value==='object'){
   if(Object.keys(value).length===1&&typeof value.$controllerCapability==='string'&&/^[a-f0-9-]{36}$/.test(value.$controllerCapability)){const id=value.$controllerCapability;return(...args)=>call('callback:'+id,args);}
   if(Object.keys(value).length===1&&value.$controllerUndefined===true)return undefined;
   const out={};for(const [key,item]of Object.entries(value)){if(['__proto__','constructor','prototype'].includes(key))throw Error('Reserved controller IPC key');out[key]=decode(item,depth+1);}return out;
  }return value;
 };
 // A refused observation or admission repeats until its cause is fixed (about
 // 60,000 identical lines with stacks a day on Mike, 2026-12-22). Log each
 // distinct failure of a method once, then one count line every ten minutes; keep
 // the stack only for a failure the runner did not answer with a plain refusal.
 const failures=new Map();
 function logFailure(method,error){
  const reason=String(error?.message||error),key=method+'\n'+reason,at=Date.now(),last=failures.get(key);
  if(last&&at>=last.at&&at-last.at<600000){last.repeats++;return;}
  const expected=/^Managed-device Realtime request failed \(\d{3}\): |^Native pipeline observation reference unavailable\.$/.test(reason);
  console.error('[Pipelines] Controller operation '+method+' failed'+(last?.repeats?' ('+last.repeats+' more since the last line)':'')+': '+
   (expected?reason:String(error?.stack||reason)));
  failures.delete(key);failures.set(key,{at,repeats:0});
  if(failures.size>256)failures.delete(failures.keys().next().value);
 }
 function send(message){if(stopped||!endpoint.connected)throw Error('Controller IPC disconnected');const size=Buffer.byteLength(JSON.stringify(message));if(size>contract.MAX_BYTES)throw Error('Controller IPC payload exceeds bound');endpoint.send(message,error=>{if(error)stop();});}
 function call(method,args=[]){
  if(stopped||!endpoint.connected||pending.size>=contract.MAX_PENDING)return Promise.reject(Object.assign(Error('Controller IPC unavailable or busy'),{pipelineControllerRequestNotSent:true}));
  const id=contract.randomUUID(),issued=[];let frame,size;
  try{frame={version:1,channel,id,type:'call',method,args:encode(args,0,issued)};size=Buffer.byteLength(JSON.stringify(frame));if(size>contract.MAX_BYTES||bytesPending+size>contract.MAX_PENDING_BYTES)throw Error('Controller IPC pending payload exceeds bound');}catch(error){for(const ref of issued)functions.delete(ref);return Promise.reject(error);}
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);bytesPending-=size;if(method!=='initialize')for(const ref of issued)functions.delete(ref);reject(Error('Controller IPC outcome is unknown; do not replay admission'));},timeoutMs);timer.unref?.();pending.set(id,{resolve,reject,timer,size,issued:method==='initialize'?[]:issued});bytesPending+=size;try{send(frame);}catch(error){clearTimeout(timer);pending.delete(id);bytesPending-=size;for(const ref of issued)functions.delete(ref);reject(error);}});
 }
 async function receive(raw){
  let frame;try{frame=contract.parseMessage(raw,channel);}catch{stop();return;}
  if(frame.type==='return'){
   const selected=pending.get(frame.id);if(!selected)return;
   pending.delete(frame.id);clearTimeout(selected.timer);bytesPending-=selected.size;for(const ref of selected.issued)functions.delete(ref);
   if(frame.error){const error=Error(frame.error);returnedErrors.add(error);if(contract.promotionConflictMessage(frame.error))error.code='PIPELINE_CONFLICT';if(frame.admissionNotStarted===true)error.pipelineAdmissionNotStarted=true;if(frame.originReadDeferred===true)error.pipelineOriginReadDeferred=true;selected.reject(error);}else{try{selected.resolve(decode(frame.value));}catch(error){selected.reject(error);}}return;
  }
  const frameBytes=Buffer.byteLength(JSON.stringify(frame));
  if(active>=contract.MAX_PENDING||activeBytes+frameBytes>contract.MAX_PENDING_BYTES){try{send({version:1,channel,id:frame.id,type:'return',error:'Controller IPC operation capacity exceeded',...(['readCliAcceptanceProjection','readNativeCliAcceptanceProjection'].includes(frame.method)?{originReadDeferred:true}:{})});}catch{}return;}
  active++;activeBytes+=frameBytes;
  try{
   const args=decode(frame.args);
   const callback=frame.method.startsWith('callback:')?functions.get(frame.method.slice(9)):undefined;
   if(frame.method.startsWith('callback:')&&!callback)throw Error('Controller callback capability unavailable');
   const value=await(callback?callback.value(...args):dispatch(frame.method,args));
   if(callback?.isClose)for(const id of callback.group||[])functions.delete(id);
   send({version:1,channel,id:frame.id,type:'return',value:encode(value)});
  }catch(error){
   // Only the generic sentence crosses IPC; the device keeps the real cause in its own log.
   logFailure(frame.method,error);
   // A fixed terminal reply keeps the SDK from retrying a cancellation as a controller drain.
   const cancelled=frame.method==='readNativeCliAcceptanceProjection'&&error?.pipelinePublicationCancelled===true;
   const notStarted=error?.pipelineAdmissionNotStarted===true;
   const originReadDeferred=error?.pipelineOriginReadDeferred===true ||
     frame.method==='readCliAcceptanceProjection'&&error?.pipelineControllerRequestNotSent===true;
   // A missing record is a definite answer, not an unknown outcome: say so, so the
   // caller reports "not found" instead of asking someone to inspect saved evidence
   // (a held Agle catalog answered getRun for a Mike run this way, 2026-12-21).
   // Only the management reads and controls; publication and native custody reads keep
   // treating any failure as unconfirmed, since a handoff can briefly lack a record.
   const missing=recordLookups.has(frame.method)&&recordNotFound.test(String(error?.message))?String(error.message):undefined;
   const message=cancelled?'Publication cancelled':(error?.code==='PIPELINE_CONFLICT'?contract.promotionConflictMessage(error.message):undefined)??missing??contract.runnerWaitReason(error)??(notStarted&&error.message===missingRunnerBinding ? missingRunnerBinding
     : 'Controller operation could not be confirmed; inspect saved execution evidence');
   try{send({version:1,channel,id:frame.id,type:'return',error:message,...(notStarted?{admissionNotStarted:true}:{}),...(originReadDeferred?{originReadDeferred:true}:{})});}catch{}
  }
  finally{active--;activeBytes-=frameBytes;}
 }
 function stop(){if(stopped)return;stopped=true;endpoint.off('message',receive);endpoint.off('disconnect',stop);for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('Controller IPC disconnected; outcome unknown'));}pending.clear();functions.clear();bytesPending=0;}
 endpoint.on('message',receive);endpoint.on('disconnect',stop);
 return {call,close:stop,inspect:()=>({pending:pending.size,active,connected:!stopped&&endpoint.connected})};
}
module.exports={createControllerPeer,isControllerReturnedError};
