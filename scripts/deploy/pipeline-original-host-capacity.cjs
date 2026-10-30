'use strict';
// Guest free blocks do not establish free blocks on its enrolled Host volume.
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const bridge=require('./pipeline-host-capacity-sdk.cjs');
const compiledRoot=path.basename(path.dirname(__dirname))==='desktop-app'
 ? path.basename(__dirname)==='electron'?__dirname:path.basename(__dirname)==='api'?path.join(__dirname,'..','electron'):null
 : null;
const helper=path.join(compiledRoot||__dirname,...(compiledRoot?['pipeline-resources']:[]),'pipeline-host-capacity-sdk.cjs');
function capacityError(reason='inventory'){
 return Object.assign(Error('Original physical Host disk reserve reached or unavailable ['+reason+']; stopping owned build work'),{capacityReason:reason});
}
function inspect(){
 let binding;try{binding=bridge.discovery()}catch{throw capacityError()}
 if(!binding)return null;
 // Called by standalone command supervisors, never by the API's own event loop.
 if(process.versions.electron||process.env.AGLIT_LOCAL_GUEST==='1')throw capacityError('standalone-reader-required');
 const r=spawnSync(process.execPath,[helper],{encoding:'utf8',timeout:8000,maxBuffer:8192,stdio:['ignore','pipe','pipe'],windowsHide:true});
 try{
  if(r.error||r.status!==0||r.stderr||!r.stdout||r.stdout.trim().split('\n').length!==1||!bridge.bindingUnchanged(binding))throw Error();
  return bridge.validateFrame(JSON.parse(r.stdout),binding);
 }catch{throw capacityError()}
}
// The worker independently checks Host sample age while the caller performs
// synchronous source/native custody work. No credentials enter workerData.
const monitorSource=String.raw`
'use strict';
const {parentPort,workerData:d}=require('node:worker_threads');
const bridge=require(d.helper);
let closed=false,failed=false,busy,last=d.initial,ready=false;
const abort=new AbortController();
function fail(reason){if(closed||failed)return;failed=true;parentPort.postMessage({type:'pressure',reason});void close();}
function check(){if(closed||failed)return;try{
 if(!bridge.bindingUnchanged(d.binding))return fail('owner-binding');
 bridge.validateFrame(last,d.binding,d.initial);
 if(last.freeBytes<d.minimum)return fail('low-space');
}catch{fail('stale-or-changed-frame')}}
async function sample(){if(closed||failed||busy)return;busy=(async()=>{
 try{
  const next=await bridge.readCapacity(d.binding,abort.signal);bridge.validateFrame(next,d.binding,last);
  if(closed||failed)return;last=next;check();
  if(!closed&&!failed&&!ready){ready=true;parentPort.postMessage({type:'ready'});}
 }catch{if(!closed)fail('inventory')}
})().finally(()=>{busy=undefined});await busy;}
async function close(){if(closed)return;closed=true;clearInterval(timer);abort.abort();await busy;parentPort.postMessage({type:'closed'});parentPort.close();}
const timer=setInterval(()=>{check();void sample()},1000);
parentPort.on('message',message=>{if(message?.type==='close')void close()});
check();void sample();
`;
function watch(config,onPressure,minimum){
 if(typeof onPressure!=='function'||!Number.isSafeInteger(minimum)||minimum<require('./pipeline-disk-budget.cjs').RUNNING_RESERVE_BYTES)throw capacityError('configuration');
 let binding;try{binding=bridge.discovery()}catch{throw capacityError()}
 if(!binding)return Object.assign(()=>Promise.resolve(),{ready:Promise.resolve()});
 const initial=inspect();
 if(!bridge.bindingUnchanged(binding))throw capacityError('owner-binding');
 const {Worker}=require('node:worker_threads');
 let closing=false,failed=false,observedClosed=false,resolveReady,rejectReady,resolveClosed,rejectClosed;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});ready.catch(()=>{});
 const settled=new Promise((resolve,reject)=>{resolveClosed=resolve;rejectClosed=reject});settled.catch(()=>{});
 const worker=new Worker(monitorSource,{eval:true,workerData:{helper,binding,initial,minimum}});
 const close=()=>{if(!closing){closing=true;rejectReady(capacityError('closed'));worker.postMessage({type:'close'})}return settled;};
 const fail=reason=>{if(failed||closing)return;failed=true;const error=capacityError(reason);rejectReady(error);close();onPressure(error);};
 worker.on('message',message=>{
  if(message?.type==='closed'){observedClosed=true;return;}
  if(message?.type==='pressure'){fail(message.reason);return;}
  if(message?.type==='ready'&&!closing)resolveReady();
 });
 worker.on('error',()=>fail('observer-error'));
 worker.once('exit',code=>{if(!closing)fail('observer-exit');if(code===0&&observedClosed)resolveClosed();else rejectClosed(capacityError('observer-closure-unconfirmed'));});
 return Object.assign(close,{ready});
}
module.exports={inspect,watch};
