'use strict';
// Private anonymous parent IPC only. No listener, renderer token, task creation,
// arbitrary command/cwd/env request or new execution grant exists here.
const path=require('node:path');
const {createPhysicalPipelineExecutor}=require('./physical-pipeline-executor.cjs');
const {publishOriginalWindowsLaunchReadiness,inspectOriginalWindowsLaunchIdentity}=require('./original-windows-launch-readiness.cjs');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const object=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(',');
function mountPhysicalPipelineHostWorker(){
 if(process.platform!=='win32'||process.arch!=='x64'||typeof process.send!=='function'||!process.connected)throw Error('Original native private host IPC required');
 let initialized=false,disconnected=false,operation=false,executor,settings,readiness,checkpointWait,draining=false,closeTimer;
 function send(value){return new Promise((resolve,reject)=>{if(disconnected||!process.connected)return reject(Error('Original host parent is unavailable'));process.send(value,error=>error?reject(Error('Original host IPC delivery unconfirmed')):resolve());});}
 async function assertOwner(){
  if(!initialized)throw Error('Original host owner is unavailable');
  // Fresh protected enrollment and actual Limited user/task context; this is
  // observation only. A certificate/grant is still required by the executor.
  const current=await inspectOriginalWindowsLaunchIdentity();
  if(!readiness?.available||JSON.stringify(current.owner)!==JSON.stringify(readiness.packet.owner))throw Error('Original native host context changed');
 }
 async function reply(id,ok,result){try{await send({version:1,kind:'reply',id,ok,...(ok?{result}:{reason:'Original native host operation unavailable'})});}catch{/* The durable native owner remains held on lost IPC. */}}
 async function closeWithoutParent(){
  if(operation)return;
  if(executor){try{await executor.close();executor=undefined;}catch{return;}}
  clearInterval(closeTimer);process.exitCode=0;
 }
 process.on('disconnect',()=>{disconnected=true;draining=true;if(checkpointWait){checkpointWait.reject(Error('Original host claim acknowledgement lost'));checkpointWait=undefined;}closeTimer=setInterval(()=>{void closeWithoutParent();},3000);void closeWithoutParent();});
 process.on('message',raw=>{
  if(disconnected||!raw||Buffer.byteLength(JSON.stringify(raw))>2*1024*1024)return;
  if(raw.kind==='checkpoint-result'){
   if(!object(raw,['version','kind','id','accepted'])||raw.version!==1||!uuid.test(raw.id)||typeof raw.accepted!=='boolean'||checkpointWait?.id!==raw.id)return;
   const waiting=checkpointWait;checkpointWait=undefined;raw.accepted?waiting.resolve():waiting.reject(Error('Original native claim was denied'));return;
  }
  if(!object(raw,['version','kind','id','method','input'])||raw.version!==1||raw.kind!=='request'||!uuid.test(raw.id)||!['initialize','readiness','open','advance','close'].includes(raw.method))return;
  if(operation){void reply(raw.id,false);return;}
  operation=true;
  void(async()=>{
   if(raw.method==='initialize'){
    if(initialized||!object(raw.input,['profile'])||typeof raw.input.profile!=='string'||!path.isAbsolute(raw.input.profile)||path.resolve(raw.input.profile)!==raw.input.profile)throw Error('Original host initialization differs');
    settings={profile:raw.input.profile,stateRoot:path.join(raw.input.profile,'pipelines','native-state'),certificatePath:path.join(raw.input.profile,'pipelines','original-eglit-handoff.json')};
    readiness=await publishOriginalWindowsLaunchReadiness();
    if(readiness.available&&path.resolve(readiness.packet.launchContext.executable).toLowerCase()!==path.resolve(process.execPath).toLowerCase())throw Error('Original scheduled-task standalone Node differs');
    initialized=true;await reply(raw.id,true,readiness);return;
   }
   if(!initialized||draining)throw Error('Original initialized host required');
   if(raw.method==='readiness'){if(!object(raw.input,[])||executor)throw Error('Readonly original startup readiness required');const current=await publishOriginalWindowsLaunchReadiness();if(readiness?.available&&current.available&&JSON.stringify(current.packet.owner)!==JSON.stringify(readiness.packet.owner))throw Error('Original host identity changed');readiness=current;await reply(raw.id,true,current);return;}
   if(raw.method==='open'){
    if(!object(raw.input,[]))throw Error('Closed native opening required');if(!executor){await assertOwner();executor=await createPhysicalPipelineExecutor({...settings,assertOwner});}await reply(raw.id,true,{leaseId:executor.leaseId});return;
   }
   if(raw.method==='advance'){
    if(!executor||!object(raw.input,['command']))throw Error('Original native executor required');
    const command=raw.input.command,result=await executor.advance(command,async()=>{
     await assertOwner();if(disconnected||draining)throw Error('Original native parent no longer admits work');
     await new Promise((resolve,reject)=>{checkpointWait={id:raw.id,resolve,reject};send({version:1,kind:'checkpoint',id:raw.id,receiptId:command.receiptId,admissionSha256:command.admissionSha256}).catch(error=>{if(checkpointWait?.id===raw.id){checkpointWait=undefined;reject(error);}});});
     await assertOwner();if(disconnected||draining)throw Error('Original host claim no longer admits work');
    });await reply(raw.id,true,result);return;
   }
   if(!object(raw.input,[]))throw Error('Closed native shutdown required');
   // No signals: the executor refuses shutdown while actual or uncertain work
   // retains native ownership. The parent must keep observing on rejection.
   if(executor){await executor.close();executor=undefined;}draining=true;await reply(raw.id,true,{closed:true});process.disconnect();
  })().catch(()=>reply(raw.id,false)).finally(()=>{operation=false;});
 });
}
module.exports={mountPhysicalPipelineHostWorker};
