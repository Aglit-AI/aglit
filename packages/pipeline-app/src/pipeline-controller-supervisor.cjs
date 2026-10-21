'use strict';
const fs=require('node:fs'),path=require('node:path'),{fork}=require('node:child_process');
const {createControllerPeer}=require('./pipeline-controller-peer.cjs');
const {createControllerParentBridge}=require('./pipeline-controller-parent-bridge.cjs');
const {verifyManifest}=require('./pipeline-controller-manifest.cjs');
const {methods,callbacks,randomUUID}=require('./pipeline-controller-protocol.cjs');
function createControllerSupervisor({stateRoot,selectionFile,options={},onError=()=>{}}){
 stateRoot=path.resolve(stateRoot);selectionFile=path.resolve(selectionFile);
 const bridge=createControllerParentBridge(options);
 let active,resident,transition=Promise.resolve(),stopped=false,phase='idle',inFlight=0;
 const error=()=>Error('Pipeline controller unavailable during verified handoff; inspect durable execution evidence');
 function persist(value){
  fs.mkdirSync(path.dirname(selectionFile),{recursive:true,mode:0o700});
  const temporary=selectionFile+'.'+randomUUID()+'.tmp',fd=fs.openSync(temporary,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,selectionFile);const directory=fs.openSync(path.dirname(selectionFile),'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
 }
 async function open(candidate,handoff){
  const verified=verifyManifest(candidate.root,candidate.manifest);bridge.registerGeneration(verified);
  if(!verified.entry.endsWith('.js')&&!verified.entry.endsWith('.cjs'))throw Error('Compiled standalone controller worker required');
  const channel=randomUUID(),child=fork(verified.entry,[],{execPath:process.execPath,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel},stdio:['ignore','ignore','ignore','ipc'],serialization:'json',cwd:verified.root});
  let exited=false;const exit=new Promise(resolve=>child.once('exit',(code,signal)=>{exited=true;resolve({code,signal});}));
  resident={child,exit,hasExited:()=>exited};
  const peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('Unissued controller callback refused');}});
  child.once('error',()=>{peer.close();onError(error());});
  const allowedOptions={stateRoot};for(const key of callbacks)if(bridge.options[key]!==undefined)allowedOptions[key]=bridge.options[key];
  const revision=await peer.call('initialize',[allowedOptions]);
  if(!revision||!/^[a-f0-9]{64}$/.test(revision.stateSha256)||handoff&&revision.stateSha256!==handoff.stateSha256)throw Error('Controller readiness state revision mismatch');
  return {child,peer,exit,hasExited:()=>exited,verified,revision,handoff};
 }
 function serialize(operation){const next=transition.then(operation);transition=next.catch(()=>{});return next;}
 async function adopt(candidate){
  return serialize(async()=>{
   if(stopped||resident&&!active&&!resident.hasExited())throw error();
   const verified=verifyManifest(candidate.root,candidate.manifest);
   if(active?.verified.manifestSha256===verified.manifestSha256)return active.revision;
   let receipt;
   if(active){
    phase='draining';
    if(inFlight)throw Error('Waiting for bounded API operations to settle');
    const requested=await active.peer.call('beginControllerDrain');
    const drain=await active.peer.call('inspectControllerDrain');
    if(!drain?.ready||drain.operationInFlight||!Array.isArray(drain.owners)){await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw Error('Waiting for positively retained execution owners');}
    receipt=await active.peer.call('closeControllerForHandoff');
    if(!receipt||receipt.version!==1||!/^[a-f0-9]{64}$/.test(receipt.stateSha256)||typeof receipt.drainId!=='string')throw Error('Controller handoff receipt unavailable');
    const old=active;active=undefined;
    persist({version:1,phase:'closed',previous:{root:old.verified.root,manifest:old.verified.manifest},candidate,handoff:receipt});
    await old.peer.call('shutdown');
    await old.exit;old.peer.close();resident=undefined;
   }
   // Never start a replacement before the old OS process has actually exited.
   const next=await open(candidate,receipt);
   persist({version:1,phase:'ready',candidate,handoff:receipt||null,stateSha256:next.revision.stateSha256});
   // Durable selection is committed before admissions restart, so a crash cannot
   // boot an older generation while the new one has already admitted work.
   const resumed=await next.peer.call('activate',[receipt||null]);
   if(resumed.stateSha256!==next.revision.stateSha256)throw Error('Controller activation changed saved state unexpectedly');
   active=next;phase='active';return resumed;
  });
 }
 const facade={};
 for(const method of methods)facade[method]=(...args)=>{if(!active||stopped||phase!=='active')return Promise.reject(error());inFlight++;return active.peer.call(method,args).finally(()=>{inFlight--;});};
 // The API's existing synchronous lifecycle start is intentionally passive: the
 // selected immutable worker begins only through readiness-checked adopt().
 facade.start=()=>{};
 facade.close=()=>serialize(async()=>{
  if(stopped)return;stopped=true;if(!active)return;
  await active.peer.call('beginControllerDrain');const proof=await active.peer.call('inspectControllerDrain');
  if(!proof?.ready||proof.owners?.length)throw Error('Pipeline controller still owns execution');
  const receipt=await active.peer.call('closeControllerForHandoff');await active.peer.call('shutdown');await active.exit;active.peer.close();active=undefined;return receipt;
 });
 return {service:facade,adopt,inspect:()=>({ready:Boolean(active)&&!stopped&&phase==='active',phase,sourceCommit:active?.verified.manifest.sourceCommit,manifestSha256:active?.verified.manifestSha256}),selectionFile};
}
module.exports={createControllerSupervisor};
