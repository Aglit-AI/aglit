'use strict';
const fs=require('node:fs'),path=require('node:path'),{fork}=require('node:child_process');
const {createControllerPeer}=require('./pipeline-controller-peer.cjs');
const {createControllerParentBridge}=require('./pipeline-controller-parent-bridge.cjs');
const {verifyManifest}=require('./pipeline-controller-manifest.cjs');
const {createControllerParentRetention}=require('./pipeline-controller-custody.cjs');
const {methods,callbacks,randomUUID}=require('./pipeline-controller-protocol.cjs');
function createControllerSupervisor({stateRoot,selectionFile,options={},holdGenerationFiles,onError=()=>{}}){
 stateRoot=path.resolve(stateRoot);selectionFile=path.resolve(selectionFile);
 const retention=createControllerParentRetention();
 const bridge=createControllerParentBridge({...options,stateRoot});
 let active,resident,transition=Promise.resolve(),stopped=false,phase='idle',inFlight=0,pendingClose,parentDrain,pendingRetirement,retainedOwners=false;
 const error=()=>Error('Pipeline controller unavailable during verified handoff; inspect durable execution evidence');
 function persist(value){
  fs.mkdirSync(path.dirname(selectionFile),{recursive:true,mode:0o700});
  const temporary=selectionFile+'.'+randomUUID()+'.tmp',fd=fs.openSync(temporary,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,selectionFile);const directory=fs.openSync(path.dirname(selectionFile),'r');try{fs.fsyncSync(directory);}finally{fs.closeSync(directory);}
 }
 async function open(candidate,handoff){
  const custody=holdGenerationFiles?await holdGenerationFiles(candidate):undefined;
  let verified;
  try{verified=verifyManifest(candidate.root,candidate.manifest,{nativeCustody:custody});bridge.registerGeneration(verified);}
  catch(error){await custody?.close();throw Object.assign(error,{controllerCandidateClosed:true});}
  if(!verified.entry.endsWith('.js')&&!verified.entry.endsWith('.cjs')){await custody?.close();throw Object.assign(Error('Compiled standalone controller worker required'),{controllerCandidateClosed:true});}
  try{await retention.retain();retainedOwners=true;}catch(cause){await custody?.close();throw Object.assign(Error('Controller parent retention could not be committed'),{controllerCandidateClosed:true,cause});}
  const channel=randomUUID();let child;
  try{child=fork(verified.entry,[],{execPath:process.execPath,execArgv:[],env:{...process.env,ELECTRON_RUN_AS_NODE:'1',AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel},stdio:['ignore','ignore','ignore','ipc'],serialization:'json',cwd:verified.root});}
  catch(cause){await custody?.close();if(!handoff){await retention.close();retainedOwners=false;}throw Object.assign(Error('Controller candidate process was not created'),{controllerCandidateClosed:true,cause});}
  let exited=false;const exit=new Promise(resolve=>child.once('close',(code,signal)=>{exited=true;resolve({code,signal});}));
  resident={child,exit,hasExited:()=>exited};
  const peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('Unissued controller callback refused');}});
  child.once('error',()=>{peer.close();onError(error());});
  const allowedOptions={stateRoot};for(const key of callbacks)if(bridge.options[key]!==undefined)allowedOptions[key]=bridge.options[key];
  try{
   await retention.retain({pid:child.pid,entry:verified.entry,manifestSha256:verified.manifestSha256});
   const revision=await peer.call('initialize',[allowedOptions]);
   if(!revision||!/^[a-f0-9]{64}$/.test(revision.stateSha256)||handoff&&revision.stateSha256!==handoff.stateSha256)throw Error('Controller readiness state revision mismatch');
   custody?.assertCurrent();
   return {child,peer,exit,custody,hasExited:()=>exited,verified,revision,handoff};
  }catch(error){
   // No activate frame has been sent from open(). Only this positively unstarted
   // child can acknowledge SQL closure without draining underlying package work.
   if(!exited){
    const aborted=await peer.call('abortUnactivated');
    if(aborted?.neverActivated!==true||aborted.leaseClosed!==true)throw Error('Candidate abort custody is unconfirmed');
    await peer.call('shutdown');await exit;
   }
   peer.close();await custody?.close();resident=undefined;
   if(!handoff){await retention.close();retainedOwners=false;}
   throw Object.assign(Error('Unactivated controller candidate closed without admission'),{controllerCandidateClosed:true,cause:error});
  }
 }
 async function activateConfirmed(candidate,next,receipt){
  // Selection precedes any admission. A lost activation acknowledgement remains
  // prepared/held; neither a new child nor an older source may be blindly replayed.
  persist({version:1,phase:'prepared',candidate,handoff:receipt||null,stateSha256:next.revision.stateSha256});
  phase='activating';
  const actual=await next.peer.call('activate',[receipt||null]);
  if(!actual||!/^[a-f0-9]{64}$/.test(actual.stateSha256)||actual.previousStateSha256!==next.revision.stateSha256)
   throw Error('Exact pre-resume and post-resume controller readiness proof required');
  next.revision={stateSha256:actual.stateSha256};
  persist({version:1,phase:'ready',candidate,stateSha256:actual.stateSha256,previousStateSha256:actual.previousStateSha256});
  return next.revision;
 }
 function serialize(operation){const next=transition.then(operation);transition=next.catch(()=>{});return next;}
 async function adopt(candidate){
  return serialize(async()=>{
   if(stopped||resident&&!active&&!resident.hasExited())throw error();
   const candidateManifest=require('./pipeline-controller-manifest.cjs').validateManifest(candidate.manifest);
   const candidateSha=require('node:crypto').createHash('sha256').update(JSON.stringify(candidateManifest)).digest('hex');
   if(active?.verified.manifestSha256===candidateSha)return active.revision;
   let receipt,previous;
   if(!active&&fs.existsSync(selectionFile)){const selected=readSelection();if(selected.phase==='prepared')throw Error('Controller activation acknowledgement remains unknown; retained occurrence must be reconciled');if(['closed','installing'].includes(selected.phase)){receipt=selected.handoff;previous=selected.previous||selected.candidate;}}
   if(active){
    if(inFlight)throw Error('Waiting for bounded API operations to settle');
    phase='draining';
    let requested;
    try{requested=await active.peer.call('beginControllerDrain');}catch(cause){phase='active';throw cause;}
    let drain;
    try{drain=await active.peer.call('inspectControllerDrain');}
    catch(error){await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw error;}
    if(!drain?.ready||drain.operationInFlight||!Array.isArray(drain.owners)){await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw Error('Waiting for positively retained execution owners');}
    receipt=await active.peer.call('closeControllerForHandoff');
    if(!receipt||receipt.version!==1||!/^[a-f0-9]{64}$/.test(receipt.stateSha256)||typeof receipt.drainId!=='string')throw Error('Controller handoff receipt unavailable');
    const old=active;previous={root:old.verified.root,manifest:old.verified.manifest};active=undefined;
    persist({version:1,phase:'closed',previous:{root:old.verified.root,manifest:old.verified.manifest},candidate,handoff:receipt});
    await old.peer.call('shutdown');
    await old.exit;old.peer.close();await old.custody?.close();resident=undefined;
   }
   // Never start a replacement before the old OS process has actually exited.
   let next;
   try{next=await open(candidate,receipt);}
   catch(error){
    if(error.controllerCandidateClosed&&previous&&receipt){
     const fallback=await open(previous,receipt);
     await activateConfirmed(previous,fallback,receipt);active=fallback;phase='active';
    }
    throw error;
   }
   const resumed=await activateConfirmed(candidate,next,receipt);
   active=next;phase='active';return resumed;
  });
 }

 function readSelection(){
  const stat=fs.lstatSync(selectionFile);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>2*1024*1024||
    typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private installed controller selection required');
  const selected=JSON.parse(fs.readFileSync(selectionFile,'utf8'));
  if(selected.version!==1||!selected.candidate)throw Error('Installed controller selection unavailable');
  return selected;
 }
 async function restore(){
  return serialize(async()=>{
   if(stopped||active||resident&&!resident.hasExited())throw error();
   const selected=readSelection();if(selected.phase==='prepared')throw Error('Controller activation acknowledgement remains unknown; retained occurrence must be reconciled');
   const receipt=selected.phase==='closed'||selected.phase==='installing'?selected.handoff:undefined;
   const next=await open(selected.candidate,receipt);
   const actual=await activateConfirmed(selected.candidate,next,receipt);active=next;phase='active';return actual;
  });
 }
 async function prepareInstalledPromotion(){
  return serialize(async()=>{
   if(!active||stopped||phase!=='active')throw error();
   phase='draining';
   if(inFlight){phase='active';throw Error('Waiting for bounded pipeline operations before installed activation');}
   let requested;try{requested=await active.peer.call('beginControllerDrain');}catch(cause){phase='active';throw cause;}
   let proof;
   try{proof=await active.peer.call('inspectControllerDrain');}
   catch(error){await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw error;}
   // Unlike a worker-only update, a new API parent cannot inherit JS-held
   // native leases. Wait for positive closure; retry without pausing packages.
   if(!proof?.ready||proof.operationInFlight||!Array.isArray(proof.owners)||proof.owners.length){
    await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';
    throw Error('Installed bootstrap update is waiting for pipeline owners to close');
   }
   const receipt=await active.peer.call('closeControllerForHandoff'),old=active;active=undefined;
   persist({version:1,phase:'installing',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();resident=undefined;await retention.close();retainedOwners=false;phase='installing';
   return {receipt,resume:async()=>{await restore();}};
  });
 }
 async function qualifyParent(qualification){
  if(!['serving','retired','unknown'].includes(qualification))throw Error('Canonical parent qualification required');
  return serialize(async()=>{
   if(stopped)return;
   if(pendingRetirement){
    const old=pendingRetirement;
    if(!old.hasExited())await old.peer.call('shutdown');
    await old.exit;old.peer.close();await old.custody?.close();
    active=undefined;resident=undefined;parentDrain=undefined;pendingRetirement=undefined;await retention.close();retainedOwners=false;phase='retired';
   }
   if(qualification==='serving'){
    if(parentDrain&&active){await active.peer.call('cancelControllerDrain',[parentDrain.drainId]);parentDrain=undefined;phase='active';}
    if(phase==='retired')phase='idle';
    return;
   }
   if(!active)return;
   if(inFlight)throw Error('Waiting for bounded API operations before parent qualification hold');
   if(!parentDrain)parentDrain=await active.peer.call('beginControllerDrain');
   phase='parent-held';
   // Existing owner polling continues under the durable admission hold.
   if(qualification!=='retired')return;
   const proof=await active.peer.call('inspectControllerDrain');
   if(!proof?.ready||proof.operationInFlight||!Array.isArray(proof.owners)||proof.owners.length)return;
   const old=active,receipt=await old.peer.call('closeControllerForHandoff');
   persist({version:1,phase:'closed',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   pendingRetirement=old;active=undefined;
   await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();
   resident=undefined;parentDrain=undefined;pendingRetirement=undefined;await retention.close();retainedOwners=false;phase='retired';
  });
 }
 const readMethods=new Set(['listRepositories','listPipelines','getPipeline','listRuns','getRun','getCommandLog','getNativeAuthorization','getNativeBinding','getExternalNodeReceipt','getExternalNodeLog','getCommittedPhysicalHostOwner','getLegacyAdoptionReceipt','getNativeSupervisorCustody']);
 const facade={};
 for(const method of methods)facade[method]=(...args)=>{if(!active||stopped||phase!=='active'&&!(['draining','parent-held'].includes(phase)&&readMethods.has(method)))return Promise.reject(error());inFlight++;return active.peer.call(method,args).finally(()=>{inFlight--;});};
 // The API's existing synchronous lifecycle start is intentionally passive: the
 // selected immutable worker begins only through readiness-checked adopt().
 facade.start=()=>{};
 facade.close=()=>serialize(async()=>{
  if(stopped)return;
  if(pendingClose){const {old,receipt}=pendingClose;if(!old.hasExited())await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();active=undefined;resident=undefined;pendingClose=undefined;await retention.close();retainedOwners=false;stopped=true;phase='closed';return receipt;}
  if(!active){if(resident&&!resident.hasExited()||retainedOwners)throw error();await retention.close();retainedOwners=false;stopped=true;phase='closed';return;}
  if(inFlight)throw Error('Waiting for bounded pipeline operations before closure');
  const old=active;phase='draining';let requested,closed=false;
  try{
   requested=await old.peer.call('beginControllerDrain');
   const proof=await old.peer.call('inspectControllerDrain');
   if(!proof?.ready||proof.operationInFlight||!Array.isArray(proof.owners)||proof.owners.length)
    throw Error('Pipeline controller still owns execution');
   const receipt=await old.peer.call('closeControllerForHandoff');closed=true;
   persist({version:1,phase:'closed',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   pendingClose={old,receipt};
   await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();
   active=undefined;resident=undefined;pendingClose=undefined;await retention.close();retainedOwners=false;stopped=true;phase='closed';return receipt;
  }catch(cause){
   // Before SQL closure, cancel the exact drain and continue admissions. After
   // closure, preserve the resident and durable receipt until actual OS exit.
   if(!closed){if(requested)await old.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';}
   else phase='closing';
   throw cause;
  }
 });
 return {service:facade,adopt,restore,qualifyParent,prepareInstalledPromotion,inspect:()=>({ready:Boolean(active)&&!stopped&&phase==='active',phase,sourceCommit:active?.verified.manifest.sourceCommit,manifestSha256:active?.verified.manifestSha256}),hasSelection:()=>fs.existsSync(selectionFile),selectionFile};
}
module.exports={createControllerSupervisor};
