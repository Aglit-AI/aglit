'use strict';
// The authenticated claimant keeps the lease while its exact worker performs
// synchronous native custody probes. The private Node IPC channel carries no
// credentials and never substitutes for the worker's normal API authorization.
const crypto=require('node:crypto');
function binding(job,pid){return {version:1,jobId:job.id,source:job.sha,leaseSha256:crypto.createHash('sha256').update(job.lease).digest('hex'),supervisorPid:pid};}
function matches(value,expected,type){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===(type==='pipeline-build-lease-confirmed'?7:6)&&value.type===type&&Object.entries(expected).every(([key,v])=>value[key]===v);}
function superviseBuildLease({child,job,api}){
 const expected=binding(job,process.pid);let closed=false,completed=false,lost=false,pending=false,lastConfirmed=Date.now();
 const send=type=>{if(!closed&&child.connected)child.send({type,...expected,...(type==='pipeline-build-lease-confirmed'?{confirmedAt:lastConfirmed}:{})},error=>{if(error&&!completed)lost=true;});};
 const fail=()=>{if(closed||completed||lost)return;lost=true;send('pipeline-build-lease-lost');};
 const renew=async()=>{
  if(closed||completed||lost||pending)return;pending=true;const sentAt=Date.now();
  try{await api({action:job.action==='resource-release'?'authorize':'heartbeat',jobId:job.id,lease:job.lease});
   if(!closed&&!completed&&!lost){lastConfirmed=sentAt;send('pipeline-build-lease-confirmed');}
  }catch(error){if([401,403,409].includes(error.status)||Date.now()-lastConfirmed>=60000)fail();}
  finally{pending=false;}
 };
 const message=value=>{if(matches(value,expected,'pipeline-build-completed'))completed=true;};
 child.on('message',message);
 const heartbeat=setInterval(()=>void renew(),15000),deadline=setInterval(()=>{if(Date.now()-lastConfirmed>=60000)fail();},5000);
 void renew();
 // An error is not native closure. Keep the supervisor until the exact close
 // event, including when stdout or another transport reports an earlier error.
 child.once('close',()=>{closed=true;clearInterval(heartbeat);clearInterval(deadline);child.off('message',message);});
}
async function acceptBuildLeaseSupervisor(job){
 const pid=Number(process.env.AGLIT_PIPELINE_LEASE_SUPERVISOR_PID);
 if(!Number.isSafeInteger(pid)||pid<1||pid!==process.ppid||!process.connected||typeof process.send!=='function')throw Error('Original build lease supervisor required');
 const expected=binding(job,pid);let completed=false,lost=false,onLost=()=>{},resolveReady,rejectReady,ready=false,lastConfirmed=0;
 const fail=()=>{if(completed||lost)return;lost=true;onLost();if(!ready)rejectReady(Error('Build lease supervisor unavailable'));};
 const timer=setTimeout(fail,45000);
 const message=value=>{
  if(matches(value,expected,'pipeline-build-lease-lost')){fail();return;}
  if(!matches(value,expected,'pipeline-build-lease-confirmed')){fail();return;}
  if(!Number.isSafeInteger(value.confirmedAt)||value.confirmedAt>Date.now()){fail();return;}
  lastConfirmed=Math.max(lastConfirmed,value.confirmedAt);
  if(!ready&&!lost&&Date.now()-lastConfirmed<45000){ready=true;clearTimeout(timer);resolveReady();}
 };
 const disconnected=()=>fail();
 const available=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 process.on('message',message);process.once('disconnect',disconnected);
 // Drain already buffered private confirmations after a synchronous probe
 // before evaluating its deadline. A dead/stalled guardian still fails closed.
 const deadline=setInterval(()=>setImmediate(()=>{if(ready&&Date.now()-lastConfirmed>=60000)fail();}),5000);
 try{await available;}catch(error){clearTimeout(timer);clearInterval(deadline);process.off('message',message);process.off('disconnect',disconnected);throw error;}
 return {
  onLost(fn){onLost=fn;if(lost)fn();},
  completed(){completed=true;if(process.connected)process.send({type:'pipeline-build-completed',...expected},()=>{});},
  close(){clearTimeout(timer);clearInterval(deadline);process.off('message',message);process.off('disconnect',disconnected);if(process.connected)process.disconnect();},
 };
}
module.exports={superviseBuildLease,acceptBuildLeaseSupervisor};
