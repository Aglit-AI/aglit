'use strict';
// Close only an already-committed, empty prepared controller through its real
// installed worker. Never activate a worker, clear a catalog, or start a job.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {fork}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const {assertOriginalAglePipelineIdentity}=require(path.join(root,'src/original-agle-pipeline-identity.cjs'));
const {verifyManifest}=require(path.join(root,'src/pipeline-controller-manifest.cjs'));
const {createControllerPeer}=require(path.join(root,'src/pipeline-controller-peer.cjs'));
const {createControllerParentRetention}=require(path.join(root,'src/pipeline-controller-custody.cjs'));
const {nativeProcessIdentity}=require(path.join(root,'scripts/package-cd-dispatcher.cjs'));
const files=require(path.join(root,'../../scripts/deploy/package-receipt-files.cjs'));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const need=(value,message)=>{if(!value)throw Error(message);};

async function reconcile({selectionSha256,stateSha256,close=false}){
 assertOriginalAglePipelineIdentity();
 need([selectionSha256,stateSha256].every(value=>/^[a-f0-9]{64}$/.test(value||'')),'Exact observed selection and catalog hashes required');
 const stateRoot=path.join(os.homedir(),'.aglit-ai/pipelines/device');files.directory(stateRoot,true);
 const selectionFile=path.join(stateRoot,'controller-selection.json'),catalogFile=path.join(stateRoot,'state.json');
 const selectedFile=files.read(selectionFile),catalog=files.read(catalogFile);
 need(selectedFile?.sha256===selectionSha256&&catalog?.sha256===stateSha256,'Controller state changed; inspect it again');
 const selected=JSON.parse(selectedFile.bytes),state=JSON.parse(catalog.bytes),binding=selected.activation,drain=state.controllerDrain;
 need(selected.version===1&&selected.phase==='prepared'&&selected.handoff===null&&binding?.version===1&&
  binding.previousStateSha256===selected.stateSha256&&same(state.controllerActivation,binding),'Exact committed prepared activation required');
 need(Object.keys(state).sort().join(',')==='controllerActivation,controllerDrain,pipelines,repositories,version'&&state.version===1&&
  state.repositories&&state.pipelines&&!Object.keys(state.repositories).length&&!Object.keys(state.pipelines).length,'Only an empty original controller catalog can use this repair');
 need(drain&&Object.keys(drain).sort().join(',')==='drainId,requestedAt'&&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(drain.drainId)&&Number.isFinite(Date.parse(drain.requestedAt)),'Exact unclosed drain required');
 need(!fs.existsSync(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json')),'Drain already has a handoff receipt; preserve it');
 const externalFile=path.join(stateRoot,'external/index.json'),external=files.read(externalFile);
 if(external){const value=JSON.parse(external.bytes);need(value.version===1&&Object.keys(value).every(key=>['version','authorizations','requests','active','bindings'].includes(key))&&
  same(value.authorizations,{})&&same(value.requests,{})&&same(value.active,[])&&(!Object.hasOwn(value,'bindings')||same(value.bindings,{})),'External controller work remains protected');}
 const verified=verifyManifest(selected.candidate.root,selected.candidate.manifest);
 need(verified.manifestSha256===binding.manifestSha256,'Selected installed worker differs from committed activation');
 const node=path.resolve(selected.candidate.root,'../../runtime/node');
 need(fs.realpathSync(process.execPath)===fs.realpathSync(node),'Run this repair with the selected installed bundled Node');
 const assertCurrent=()=>{files.unchanged(selectionFile,selectedFile);files.unchanged(catalogFile,catalog);files.unchanged(externalFile,external);verifyManifest(selected.candidate.root,selected.candidate.manifest);};
 assertCurrent();
 if(!close)return {phase:'eligible',sourceCommit:verified.manifest.sourceCommit,drainId:drain.drainId,admission:false};
 const retention=createControllerParentRetention();await retention.retain();
 const channel=crypto.randomUUID(),env={...process.env,AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel};delete env.ELECTRON_RUN_AS_NODE;
 const child=fork(verified.entry,[],{execPath:node,execArgv:[],env,cwd:verified.root,stdio:['ignore','ignore','ignore','ipc'],serialization:'json'});
 const exit=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 const peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('Recovery cannot execute parent capabilities');}});
 let closed=false,closeSent=false;
 try{
  await retention.retain({pid:child.pid,entry:verified.entry,manifestSha256:verified.manifestSha256});
  const revision=await peer.call('initialize',[{stateRoot}]);
  need(revision.stateSha256===stateSha256&&same(revision.occurrence,nativeProcessIdentity(child.pid)),'Actual installed worker and catalog readiness required');
  const status=await peer.call('activationStatus',[binding]);
  need(same(status.binding,binding)&&status.activated===false&&status.stateSha256===stateSha256,'Worker must report the exact committed activation without starting');
  const proof=await peer.call('inspectControllerDrain');
  need(proof.ready===true&&proof.operationInFlight===false&&proof.drainId===drain.drainId&&proof.stateSha256===stateSha256&&
   same(proof.owners,[])&&proof.ownerCount===0&&proof.pendingRuns===0,'Actual drain must be empty and ready for closure');
  assertCurrent();closeSent=true;
  const receipt=await peer.call('closeControllerForHandoff');closed=true;
  need(receipt?.version===1&&receipt.drainId===drain.drainId&&/^[a-f0-9]{64}$/.test(receipt.stateSha256||'')&&Number.isFinite(Date.parse(receipt.closedAt)),'Actual worker handoff receipt required');
  const handoff=files.read(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'));
  need(handoff&&same(JSON.parse(handoff.bytes).receipt,receipt),'Durable handoff receipt must match worker acknowledgement');
  files.unchanged(selectionFile,selectedFile);
  files.replace(selectionFile,JSON.stringify({version:1,phase:'closed',candidate:selected.candidate,handoff:receipt}),selectedFile,()=>{
   files.unchanged(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'),handoff);
   files.unchanged(externalFile,external);verifyManifest(selected.candidate.root,selected.candidate.manifest);
  });
  await peer.call('shutdown');await exit;peer.close();await retention.close();
  return {phase:'closed',sourceCommit:verified.manifest.sourceCommit,drainId:receipt.drainId,admission:false};
 }catch(error){
  // Before a close is sent, this positively unactivated worker may abort. An
  // unknown close result must retain its process and receipts for inspection.
  if(!closeSent){const aborted=await peer.call('abortUnactivated');need(aborted.neverActivated===true&&aborted.leaseClosed===true,'Unactivated worker closure is unknown');closed=true;}
  if(closed){await peer.call('shutdown');await exit;peer.close();await retention.close();}
  throw error;
 }
}

if(require.main===module||process.argv[1]==='-'){
 const args=process.argv.slice(2);
 need(args.length===3&&['--inspect','--close'].includes(args[0]),'Usage: --inspect|--close <selection-sha256> <catalog-sha256>');
 reconcile({close:args[0]==='--close',selectionSha256:args[1],stateSha256:args[2]}).then(value=>console.log(JSON.stringify(value))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={reconcile};
