'use strict';
const fs=require('node:fs'),path=require('node:path'),{fork}=require('node:child_process');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const {createControllerPeer,isControllerReturnedError}=require('./pipeline-controller-peer.cjs');
const {createControllerParentBridge}=require('./pipeline-controller-parent-bridge.cjs');
const {controllerCodeFingerprint,verifyManifest}=require('./pipeline-controller-manifest.cjs');
const {createControllerParentRetention}=require('./pipeline-controller-custody.cjs');
const {createControllerSelection}=require('./pipeline-controller-selection.cjs');
const {methods,callbacks,randomUUID,controllerCannotStartMessage}=require('./pipeline-controller-protocol.cjs');
// Activation is retried every few seconds; this many failures in a row (about a
// minute) is no longer "starting".
const ACTIVATION_FAILURE_LIMIT=12;
// The name people use for this computer. On a Mac the kernel hostname is often
// the model ("MacBookAir.localdomain"); its local host name is the fleet name.
let computerName;
function localComputerName(){
 if(computerName)return computerName;
 let name='';
 if(process.platform==='darwin'){
  try{name=require('node:child_process').execFileSync('/usr/sbin/scutil',['--get','LocalHostName'],{encoding:'utf8',timeout:3000,maxBuffer:1024,stdio:['ignore','pipe','ignore']}).trim();}catch{/* Fall back to the hostname. */}
 }
 return computerName=name||require('node:os').hostname();
}
function readyControllerRelocation(stateRoot,selected,candidate){
 const crypto=require('node:crypto'),files=require('../../../scripts/deploy/package-receipt-files.cjs');
 const {validateManifest}=require('./pipeline-controller-manifest.cjs');
 const sha=value=>crypto.createHash('sha256').update(value).digest('hex'),json=value=>JSON.stringify(value),same=(a,b)=>json(a)===json(b);
 const need=value=>{if(!value)throw Error('Committed controller relocation custody unavailable');};
 const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
 const closed=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');
 function exited(pid){try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}}
function held(file,maximum=2*1024*1024){
 files.canonical(file);const s=fs.lstatSync(file,{bigint:true}),stamp=x=>[x.dev,x.ino,x.uid,x.gid,x.mode,x.nlink,x.size,x.mtimeNs,x.ctimeNs].join(':');
 need(s.isFile()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o077n)&&s.size>0n&&s.size<=BigInt(maximum));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{need(stamp(s)===stamp(fs.fstatSync(fd,{bigint:true})));const buffer=Buffer.alloc(Number(s.size)+1),length=fs.readSync(fd,buffer,0,buffer.length,0),bytes=buffer.subarray(0,length);need(BigInt(length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})));return {bytes,value:JSON.parse(bytes),sha256:sha(bytes),assertCurrent(){const current=held(file,maximum);need(current.stamp===stamp(s)&&current.bytes.equals(bytes));},stamp:stamp(s)};}finally{fs.closeSync(fd);}
}
function absent(file){files.canonical(file);try{fs.lstatSync(file);need(false);}catch(error){if(error.code!=='ENOENT')throw error;}}
 if(process.platform!=='darwin'||selected?.phase!=='ready'||!candidate||candidate.root===selected.candidate?.root)return;
 // Existing and non-source installations keep their ordinary restore path.
 try{fs.lstatSync(selected.candidate.root);return;}catch(error){if(error.code!=='ENOENT')throw error;}
 const profileRoot=path.resolve(stateRoot,'../..'),generationRoot=value=>{
  if(typeof value!=='string'||!path.isAbsolute(value)||path.normalize(value)!==value)return false;
  const parts=path.relative(profileRoot,value).split(path.sep);
  return parts.length===4&&parts[0]==='watched-generations'&&uuid.test(parts[1])&&parts[2]==='desktop-app'&&parts[3]==='electron';
 };
 if(!path.isAbsolute(stateRoot)||path.normalize(stateRoot)!==stateRoot||path.basename(stateRoot)!=='pipelines'||path.basename(path.dirname(stateRoot))!=='profile'||!generationRoot(selected.candidate.root)||!generationRoot(candidate.root))return;
 files.directory(stateRoot,true);
 const selection=held(path.join(stateRoot,'controller-selection.json')),catalog=held(path.join(stateRoot,'state.json'));
 need(same(selection.value,selected)&&selection.bytes.equals(Buffer.from(json(selected))));
 need(closed(selected,['version','phase','candidate','activation','stateSha256','occurrence'])&&selected.version===1);
 need(closed(selected.candidate,['root','manifest'])&&closed(selected.occurrence,['pid','birth'])&&Number.isSafeInteger(selected.occurrence.pid)&&selected.occurrence.pid>1&&typeof selected.occurrence.birth==='string'&&selected.occurrence.birth.length>0);
 const original=validateManifest(selected.candidate.manifest),binding=selected.activation;
 need(closed(binding,['version','id','manifestSha256','previousStateSha256'])&&binding.version===1&&uuid.test(binding.id)&&binding.manifestSha256===sha(json(original))&&/^[a-f0-9]{64}$/.test(binding.previousStateSha256)&&/^[a-f0-9]{64}$/.test(selected.stateSha256));
 need(same(catalog.value.controllerActivation,binding)&&!Object.hasOwn(catalog.value,'controllerDrain'));
 verifyManifest(candidate.root,candidate.manifest);
 const relocated={root:candidate.root,manifest:original};
 const assertCurrent=()=>{
  selection.assertCurrent();catalog.assertCurrent();need(generationRoot(selected.candidate.root)&&generationRoot(candidate.root));absent(selected.candidate.root);
  need(exited(selected.occurrence.pid));
  verifyManifest(candidate.root,candidate.manifest);
  need(verifyManifest(relocated.root,original).manifestSha256===binding.manifestSha256);
 };
 assertCurrent();
 return {candidate:relocated,selectionBytes:selection.bytes,assertCurrent,record(next,actual){assertCurrent();need(same(actual,binding)&&next.verified.root===relocated.root&&next.verified.manifestSha256===binding.manifestSha256);}};
}

// The worker's stderr goes to a device-local log beside its state; the
// previous log is kept once so a restart never erases the last failure.
const WORKER_LOG_ROTATE_BYTES=16*1024*1024;
function workerLog(stateRoot){
 const file=path.join(stateRoot,'controller-worker.log');
 try{if(fs.statSync(file).size>WORKER_LOG_ROTATE_BYTES)fs.renameSync(file,file+'.1');}catch(error){if(error.code!=='ENOENT')throw error;}
 return fs.openSync(file,'a',0o600);
}
function createControllerSupervisor({stateRoot,selectionFile,workerExecPath=process.execPath,options={},holdGenerationFiles,nativeMetadata,retainActiveGeneration=false,onError=()=>{}}){
 if(!path.isAbsolute(workerExecPath)||process.versions.electron&&workerExecPath===process.execPath)throw Error('Packaged pipeline controller requires its bundled Node executable');
 stateRoot=path.resolve(stateRoot);selectionFile=path.resolve(selectionFile);
 // Record parents under the profile this supervisor serves, where activation
 // recovery proves prior parents closed (also mirrored to the shared guard root).
 const retention=nativeMetadata?.retention||createControllerParentRetention({stateRoot});
 const bridge=createControllerParentBridge({...options,stateRoot});
 let active,resident,transition=Promise.resolve(),stopped=false,phase='idle',inFlight=0,pendingClose,parentDrain,pendingRetirement,retainedOwners=false;
 const error=()=>Error('Pipeline controller unavailable during verified handoff; inspect durable execution evidence');
 // Callers waiting on this runner get the reason once activation keeps failing.
 // Only fixed text and validated step keys are reported; the cause stays in the log.
 let activationFailures=0;
 const unavailable=()=>{
  if(active||stopped||activationFailures<ACTIVATION_FAILURE_LIMIT)return error();
  const steps=bridge.inspect().unrestored||[];
  const message=controllerCannotStartMessage(localComputerName(),steps.length
   ?'a step that was running before a restart cannot be confirmed closed ('+steps.join(', ')+')'
   :'activation failed '+Math.min(activationFailures,999)+' times in a row; see controller-worker.log on that computer');
  return message?Error(message):error();
 };
 const selection=nativeMetadata?.selection||createControllerSelection(selectionFile);
 const persist=(value,expected)=>selection.write(value,expected);
 // The resident host has no console, so a selection it replaces or cannot
 // replace is written once per distinct line to the worker log beside the state.
 const noted=new Set();
 function note(message){
  if(noted.has(message))return;
  if(noted.size>=64)noted.clear();
  noted.add(message);
  try{const log=workerLog(stateRoot);try{fs.writeSync(log,'[Pipelines] '+new Date().toISOString()+' '+message+'\n');}finally{fs.closeSync(log);}}catch{/* The log is advisory. */}
 }
 const selectedEntryRemoved=selected=>{
  const root=selected.candidate?.root,entry=selected.candidate?.manifest?.entry;
  return typeof root==='string'&&path.isAbsolute(root)&&typeof entry==='string'&&!fs.lstatSync(path.join(root,entry),{throwIfNoEntry:false});
 };
 async function occurrenceAlive(occurrence){
  if(!Number.isSafeInteger(occurrence?.pid)||occurrence.pid<2||typeof occurrence.birth!=='string')return false;
  const birth=(nativeMetadata?await nativeMetadata.identity(occurrence.pid):nativeProcessIdentity(occurrence.pid))?.birth;
  if(typeof birth==='string')return birth===occurrence.birth;
  // Windows reports no birth only for an exited process. Elsewhere it also
  // means the lookup failed (a busy computer), so only a missing process counts.
  if(process.platform==='win32')return false;
  try{process.kill(occurrence.pid,0);return true;}catch(cause){return cause.code!=='ESRCH';}
 }

 async function open(candidate,handoff,activation){
  const custody=holdGenerationFiles?await holdGenerationFiles(candidate):undefined;
  let verified;
  try{verified=verifyManifest(candidate.root,candidate.manifest,{nativeCustody:custody});bridge.registerGeneration(verified);}
  catch(error){await custody?.close();throw Object.assign(error,{controllerCandidateClosed:true});}
  if(!verified.entry.endsWith('.js')&&!verified.entry.endsWith('.cjs')){await custody?.close();throw Object.assign(Error('Compiled standalone controller worker required'),{controllerCandidateClosed:true});}
  try{await retention.retain();retainedOwners=true;}catch(cause){await custody?.close();throw Object.assign(Error('Controller parent retention could not be committed'),{controllerCandidateClosed:true,cause});}
  const channel=randomUUID();let child;
  // Electron app roots belong to the generation watchdog. Run this verified
  // service child with the native parent's admitted Node runtime instead.
  const workerEnv={...process.env,AGLIT_PIPELINE_CONTROLLER_CHANNEL:channel};delete workerEnv.ELECTRON_RUN_AS_NODE;
  let log;
  try{log=workerLog(stateRoot);child=fork(verified.entry,[],{execPath:workerExecPath,execArgv:[],windowsHide:true,env:workerEnv,stdio:['ignore','ignore',log,'ipc'],serialization:'json',cwd:verified.root});}
  catch(cause){if(log!==undefined)fs.closeSync(log);await custody?.close();if(!handoff){await retention.close();retainedOwners=false;}throw Object.assign(Error('Controller candidate process was not created'),{controllerCandidateClosed:true,cause});}
  fs.closeSync(log); // The child holds its own copy of the descriptor.
  let exited=false;const exit=new Promise(resolve=>child.once('close',(code,signal)=>{exited=true;resolve({code,signal});}));
  resident={child,exit,hasExited:()=>exited};
  const peer=createControllerPeer({endpoint:child,channel,dispatch:async()=>{throw Error('Unissued controller callback refused');}});
  child.once('error',()=>{peer.close();onError(error());});
  let transferStarted=false;
  const allowedOptions={stateRoot,...(bridge.options.localSdkControlPath?{localSdkControlPath:bridge.options.localSdkControlPath}:{})};for(const key of callbacks)if(bridge.options[key]!==undefined)allowedOptions[key]=key==='controllerOwnershipTransfer'
   ? (...args)=>{transferStarted=true;return bridge.options[key](...args);} : bridge.options[key];
  try{
   await retention.retain({pid:child.pid,entry:verified.entry,manifestSha256:verified.manifestSha256});
   const revision=await peer.call('initialize',[allowedOptions]);
   if(!revision||!/^[a-f0-9]{64}$/.test(revision.stateSha256)||revision.occurrence?.pid!==child.pid||revision.occurrence.birth!==(nativeMetadata?await nativeMetadata.identity(child.pid):nativeProcessIdentity(child.pid)).birth)throw Error('Actual worker occurrence readiness proof required');
   if(handoff&&revision.stateSha256!==handoff.stateSha256){
    if(!activation)throw Error('Controller readiness state revision mismatch');
    const actual=await peer.call('activationStatus',[activation]);
    if(JSON.stringify(actual?.binding)!==JSON.stringify(activation))throw Error('Prepared activation has no exact durable catalog binding');
   }
   custody?.assertCurrent();
   await custody?.completeAdmission?.();
   const selected={child,peer,exit,custody,hasExited:()=>exited,verified,revision,handoff,activationCallState:'never-sent',transferStarted:()=>transferStarted};resident=selected;return selected;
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
 async function activateConfirmed(candidate,next,receipt,existing,recovery){
  const binding=existing||{version:1,id:randomUUID(),manifestSha256:next.verified.manifestSha256,previousStateSha256:next.revision.stateSha256};
  if(binding.manifestSha256!==next.verified.manifestSha256)throw Error('Activation belongs to another immutable generation');
  try{
   await recovery?.assertCurrent();await recovery?.record(next,binding);
   await persist({version:1,phase:'prepared',candidate,handoff:receipt||null,activation:binding,stateSha256:binding.previousStateSha256},recovery?.selectionBytes);
  }
  catch(cause){
   if(!existing){
    const aborted=await next.peer.call('abortUnactivated');
    if(aborted?.neverActivated!==true||aborted.leaseClosed!==true)throw Error('Unsent activation candidate closure remains unconfirmed');
    await next.peer.call('shutdown');await next.exit;next.peer.close();await next.custody?.close();resident=undefined;
    if(!receipt){await retention.close();retainedOwners=false;}
    phase='idle';
   }
   throw cause;
  }
  phase='activating';
  let actual;next.activationCallState='pending';
  try{actual=await next.peer.call('activate',[{binding,receipt:receipt||null}]);next.activationCallState='settled';}
  catch(cause){next.activationCallState=isControllerReturnedError(cause)?'settled':'unknown';activationFailures++;throw cause;}
  if(!actual||!/^[a-f0-9]{64}$/.test(actual.stateSha256)||actual.previousStateSha256!==binding.previousStateSha256||
   JSON.stringify(actual.binding)!==JSON.stringify(binding)||actual.occurrence?.pid!==next.child.pid||
   actual.occurrence.birth!==(nativeMetadata?await nativeMetadata.identity(next.child.pid):nativeProcessIdentity(next.child.pid)).birth)
   throw Error('Exact durable activation, catalog and actual worker occurrence required');
  next.revision={stateSha256:actual.stateSha256};
  await persist({version:1,phase:'ready',candidate,activation:binding,stateSha256:actual.stateSha256,occurrence:actual.occurrence});
  activationFailures=0;
  return next.revision;
 }
 async function reconcilePrepared(selected,replacement){
  let committed;
  if(process.platform==='darwin'&&replacement&&phase==='idle'&&JSON.stringify(replacement.manifest)!==JSON.stringify(selected.candidate.manifest)){
   const recoveryModule=require('./pipeline-controller-activation-recovery.cjs');
   committed=recoveryModule.committedPreparedActivation(stateRoot,selected);
   const recovery=committed||resident?undefined:recoveryModule.prepareReplacement(stateRoot,selected,replacement);
   if(recovery){
    const next=await open(replacement);
    const revision=await activateConfirmed(replacement,next,undefined,undefined,recovery);
    active=next;phase='active';return revision;
   }
  }
  const binding=committed?.binding||selected.activation;
  if(!binding||binding.version!==1||!committed&&binding.previousStateSha256!==selected.stateSha256)throw Error('Prepared activation binding unavailable');
  let next;
  if(resident&&!resident.hasExited()){
   if(!resident.peer||resident.verified?.manifestSha256!==binding.manifestSha256)throw Error('Actual prepared worker occurrence remains unknown');
   next=resident;
   const status=await next.peer.call('activationStatus',[binding]);
   if(status.binding&&JSON.stringify(status.binding)!==JSON.stringify(binding)||!status.binding&&status.stateSha256!==binding.previousStateSha256)
    throw Error('Prepared worker catalog binding differs');
  }else{
   // SQL custody and the atomic catalog activation receipt classify resume.
   // Process absence itself never proves underlying execution closed.
   next=await open(selected.candidate,selected.handoff||undefined,binding);
  }
  if(replacement&&JSON.stringify(replacement.manifest)!==JSON.stringify(selected.candidate.manifest)){
   const status=await next.peer.call('activationStatus',[binding]);
   if(committed){committed.assertCurrent();if(status.stateSha256!==committed.stateSha256||JSON.stringify(status.binding)!==JSON.stringify(binding))throw Error('Original committed activation changed before drain handoff');}
   if(JSON.stringify(status.binding)===JSON.stringify(binding)){
    const drain=await next.peer.call('inspectControllerDrain');
    if(drain.drainId){
     // Older selected workers cannot activate while drained. They can still
     // inspect and close their exact committed catalog without admitting work.
     // The ordinary handoff protocol retains and reattaches all known owners.
     if(!drain.ready||drain.operationInFlight||!Array.isArray(drain.owners))throw Error('Committed prepared controller drain is waiting for verified owner custody');
     const receipt=await next.peer.call('closeControllerForHandoff');
     if(receipt?.version!==1||receipt.drainId!==drain.drainId||!/^[a-f0-9]{64}$/.test(receipt.stateSha256||'')||!Number.isFinite(Date.parse(receipt.closedAt)))throw Error('Committed prepared controller handoff receipt unavailable');
     await persist({version:1,phase:'closed',candidate:selected.candidate,handoff:receipt});
     await next.peer.call('shutdown');await next.exit;next.peer.close();await next.custody?.close();resident=undefined;
     await retention.close();retainedOwners=false;phase='idle';
     const successor=await open(replacement,receipt);
     const revision=await activateConfirmed(replacement,successor,receipt);
     active=successor;phase='active';return revision;
    }
   }
  }
  if(replacement&&selected.handoff&&JSON.stringify(replacement.manifest)!==JSON.stringify(selected.candidate.manifest)){
   // Old workers need not expose an in-flight flag. Only this parent's own
   // never-sent or positively returned activation can authorize unstarted abort.
   // A timeout/disconnect remains unknown even when a later status is unbound.
   const status=await next.peer.call('activationStatus',[binding]);
   if(!status.binding){
   if(!['never-sent','settled'].includes(next.activationCallState)||next.transferStarted())throw Error('Original activation outcome or owner transfer remains unknown');
   if(status.activated!==false||status.stateSha256!==binding.previousStateSha256||
      next.peer.inspect().pending||next.peer.inspect().active||next.hasExited()||next.transferStarted())throw Error('Original candidate is not positively unactivated');
   require('./pipeline-controller-activation-recovery.cjs').assertPriorControllerParentsClosed(stateRoot,nativeMetadata?await nativeMetadata.identity(process.pid):nativeProcessIdentity(process.pid));
   const aborted=await next.peer.call('abortUnactivated');
   if(aborted?.neverActivated!==true||aborted.leaseClosed!==true)throw Error('Original unactivated candidate closure remains unconfirmed');
   await next.peer.call('shutdown');await next.exit;
   next.peer.close();await next.custody?.close();resident=undefined;
   // The exact closed handoff is already durable. Preserve it across a crash
   // between candidate closure and successor preparation; never rewrite owners.
   await persist({version:1,phase:'closed',candidate:selected.candidate,handoff:selected.handoff},Buffer.from(JSON.stringify(selected)));
   const successor=await open(replacement,selected.handoff);
   const revision=await activateConfirmed(replacement,successor,selected.handoff);
   active=successor;phase='active';return revision;
   }
  }
  const revision=await activateConfirmed(selected.candidate,next,selected.handoff||undefined,binding);
  active=next;phase='active';return revision;
 }

 function serialize(operation){const next=transition.then(operation);transition=next.catch(()=>{});return next;}
 // A drain held across adoption attempts stops new ticks and admissions, so the
 // operation already in flight can settle. Only a drain that still cannot settle
 // after STALL_RESTART_MS ends the worker, as an app restart would; adoption then
 // reopens the selected generation from its durable catalog and retries.
 const STALL_RESTART_MS=15*60_000;let heldDrain;
 const parentCalls=new Map();
 async function restartStalled(message,keepDrain=false){
  // A kept drain is durable: the restored worker comes back drained, without the
  // hung operation, so the next attempt can hand off. Restart its window.
  const old=active;heldDrain=keepDrain&&heldDrain?{drainId:heldDrain.drainId,since:Date.now()}:undefined;
  if(!old||old.hasExited())throw Error(message);
  onError(Error('Pipeline controller could not hand off for 15 minutes; restarting it so the installed controller can take over'));
  old.child.kill('SIGTERM');
  const ended=await Promise.race([old.exit.then(()=>true),new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),15000);timer.unref?.();})]);
  if(!ended){old.child.kill('SIGKILL');await old.exit;}
  throw Error(message+'; restarted the stalled controller');
 }
 // Most builds leave the controller's files byte-identical; only the manifest's
 // commit and build time differ. Such a build needs no drain or handoff: point
 // the saved selection at the new build's identical copy, under the original
 // manifest and activation, so a restart reopens it. The running worker still
 // launches steps from its own folder, so while that folder is intact it keeps
 // running; if it changed or disappeared, the normal handoff below takes over.
 // The native Windows lease binds the worker's original folder and build
 // receipt. Verify a different candidate under its own lease and keep the
 // original selection and lease while the same worker is serving.
 async function reuseHeldController(candidate,candidateManifest){
  if(!active.custody||!holdGenerationFiles)return false;
  const original=active;
  let candidateCustody;
  try{
   original.custody.assertCurrent();
   const selected=await readSelection();
   if(selected.phase!=='ready'||selected.occurrence?.pid!==original.child.pid||
    selected.candidate?.root!==original.verified.root||
    JSON.stringify(selected.candidate.manifest)!==JSON.stringify(original.verified.manifest))return false;
   candidateCustody=await holdGenerationFiles({root:candidate.root,manifest:candidateManifest});
   if(!candidateCustody)return false;
   verifyManifest(candidate.root,candidateManifest,{nativeCustody:candidateCustody});
   original.custody.assertCurrent();
   return !original.hasExited();
  }catch{return false;}
  finally{await candidateCustody?.close();}
 }
 async function rebindUnchanged(candidate,candidateManifest){
  if(!active||active.hasExited()||phase!=='active'||heldDrain||
   active.verified.codeFingerprint!==controllerCodeFingerprint(candidateManifest))return false;
  if(retainActiveGeneration||process.platform==='win32')return reuseHeldController(candidate,candidateManifest);
  try{verifyManifest(active.runningRoot||active.verified.root,active.verified.manifest);}catch{return false;}
  if(path.resolve(candidate.root)===active.verified.root)return true;
  const selected=await readSelection();
  if(selected.phase!=='ready'||selected.candidate?.root!==active.verified.root||
   JSON.stringify(selected.candidate.manifest)!==JSON.stringify(active.verified.manifest))return false;
  const next=verifyManifest(candidate.root,active.verified.manifest);
  if(next.manifestSha256!==active.verified.manifestSha256)return false;
  // A selection that cannot be rewritten exactly falls back to the normal handoff.
  try{await persist({...selected,candidate:{root:next.root,manifest:selected.candidate.manifest}},Buffer.from(JSON.stringify(selected)));}
  catch{return false;}
  try{bridge.registerGeneration(next);}catch{}
  active.runningRoot??=active.verified.root;active.verified=next;
  return true;
 }
 async function adopt(candidate){
  return serialize(async()=>{
   if(stopped)throw error();
   if(!active&&selection.exists()){const selected=await readSelection();if(selected.phase==='prepared')return reconcilePrepared(selected,candidate);}
   if(resident&&!active&&!resident.hasExited())throw error();
   const candidateManifest=require('./pipeline-controller-manifest.cjs').validateManifest(candidate.manifest);
   const candidateSha=require('node:crypto').createHash('sha256').update(JSON.stringify(candidateManifest)).digest('hex');
   if(active?.verified.manifestSha256===candidateSha){
    // The target changed back: release a drain this supervisor was holding for it.
    if(heldDrain&&!active.hasExited())await active.peer.call('cancelControllerDrain',[heldDrain.drainId]).catch(()=>{});
    heldDrain=undefined;return active.revision;
   }
   if(await rebindUnchanged(candidate,candidateManifest))return active.revision;
   let receipt,previous;
   if(!active&&fs.existsSync(selectionFile)){const selected=await readSelection();if(selected.phase==='prepared')return reconcilePrepared(selected,candidate);if(['closed','installing'].includes(selected.phase)){receipt=selected.handoff;previous=selected.previous||selected.candidate;}}
   if(active){
    // Writes conflict while a drain is held, so in-flight reads need not block it.
    if(inFlight&&!heldDrain){
     // A busy parent is not a stuck request. Only the same still-outstanding
     // facade call may age into the existing guarded process-recovery path.
     const now=Date.now();
     if([...parentCalls.values()].some(startedAt=>now-startedAt>=STALL_RESTART_MS))
      return restartStalled('Waiting for bounded API operations to settle');
     throw Error('Waiting for bounded API operations to settle');
    }
    phase='draining';
    let requested;
    try{requested=await active.peer.call('beginControllerDrain');}catch(cause){phase='active';throw cause;}
    if(heldDrain&&heldDrain.drainId!==requested.drainId)heldDrain=undefined;
    let drain;
    try{
     // A scheduler poll already in progress retains its real owners. Let that
     // bounded operation settle under the drain instead of cancelling the drain
     // immediately and restarting the same work on every adoption interval.
     const deadline=Date.now()+30000;
     do{
      drain=await active.peer.call('inspectControllerDrain');
      if(drain?.drainId!==requested.drainId)throw Error('Original controller drain changed');
      if(!drain.operationInFlight||Date.now()>=deadline)break;
      await new Promise(resolve=>setTimeout(resolve,100));
     }while(true);
    }
    catch(error){heldDrain=undefined;await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw error;}
    if(!drain?.ready||drain.operationInFlight||!Array.isArray(drain.owners)){
     if(drain?.operationInFlight&&Array.isArray(drain.owners)){
      // Keep the drain: the next attempt reuses it and inspects again.
      heldDrain??={drainId:requested.drainId,since:Date.now()};phase='active';
      if(Date.now()-heldDrain.since<STALL_RESTART_MS)throw Error('Waiting for the in-flight controller operation to settle under drain');
      return restartStalled('Controller operation did not settle under drain',true);
     }
     heldDrain=undefined;await active.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';throw Error('Waiting for positively retained execution owners');
    }
    heldDrain=undefined;
    receipt=await active.peer.call('closeControllerForHandoff');
    if(!receipt||receipt.version!==1||!/^[a-f0-9]{64}$/.test(receipt.stateSha256)||typeof receipt.drainId!=='string')throw Error('Controller handoff receipt unavailable');
    const old=active;previous={root:old.verified.root,manifest:old.verified.manifest};active=undefined;
    await persist({version:1,phase:'closed',previous:{root:old.verified.root,manifest:old.verified.manifest},candidate,handoff:receipt});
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

 const readSelection=()=>nativeMetadata?selection.read():selection.readAsync();

 async function restore(candidate){
  return serialize(async()=>{
   if(stopped||active&&!active.hasExited())throw error();
   // Actual child close permits reopening the SAME selected worker, not a
   // claim that its native commands finished. Activation still reacquires SQL
   // custody and reattaches every durable owner through the canonical parent.
   // Preserve unknown drains and in-flight requests rather than replaying them.
   if(active&&(phase!=='active'||inFlight))throw error();
   const selected=await readSelection();if(selected.phase==='prepared')return reconcilePrepared(selected,candidate);
   if(active){
    if(selected.phase!=='ready'||selected.candidate?.root!==active.verified.root||JSON.stringify(selected.candidate?.manifest)!==JSON.stringify(active.verified.manifest))throw error();
    const old=active;old.peer.close();await old.custody?.close();
    active=undefined;resident=undefined;phase='idle';
   }
   if(resident&&!resident.hasExited())throw error();
   const receipt=selected.phase==='closed'||selected.phase==='installing'?selected.handoff:undefined;
   // Reopen the same committed activation after process loss. A saved drain
   // remains a drain; replacing its binding would strand its original owner.
   const activation=selected.phase==='ready'?selected.activation:undefined;
   if(selected.phase==='ready'&&!activation)throw Error('Original ready controller activation required');
   const relocation=candidate?(nativeMetadata?.readyRelocation?await nativeMetadata.readyRelocation(selected,candidate):process.platform==='darwin'?readyControllerRelocation(stateRoot,selected,candidate):undefined):undefined;
   // The saved handoff already closed the old worker. If its installation
   // was removed, open the admitted candidate against that same handoff.
   const closedCandidateWasRemoved=selected.phase==='closed'&&receipt&&candidate&&
    !fs.lstatSync(selected.candidate.root,{throwIfNoEntry:false});
   // A ready selection can outlive its runtime: an update removes the folder,
   // and the host running from it stops itself before it can close the worker.
   // Reopening that worker then fails on every attempt, so the computer ran no
   // controller and refused every step sent to it (Agle, 2026-12-21, selection
   // still on 5.0.26652). Once the recorded worker has exited, activate the
   // installed candidate over the same catalog, as a first adoption does: the
   // new worker takes the catalog's exclusive lease and reattaches every owner.
   if(!relocation&&selected.phase==='ready'&&candidate&&path.resolve(candidate.root)!==path.resolve(selected.candidate.root)&&selectedEntryRemoved(selected)){
    const ids='activation '+activation.id+', recorded worker pid '+selected.occurrence?.pid+', removed '+selected.candidate.root+
     ' (source '+String(selected.candidate.manifest?.sourceCommit).slice(0,12)+'), installed '+candidate.root+' (source '+String(candidate.manifest?.sourceCommit).slice(0,12)+')';
    if(await occurrenceAlive(selected.occurrence)){
     note('Saved controller selection points at a removed runtime, but its worker is still running; waiting for it to exit: '+ids);
     throw error();
    }
    note('Saved controller selection points at a removed runtime; activating the installed controller over the same catalog: '+ids);
    try{
     const next=await open(candidate);
     const actual=await activateConfirmed(candidate,next,undefined,undefined,{selectionBytes:Buffer.from(JSON.stringify(selected)),record(){},
      assertCurrent(){if(!selectedEntryRemoved(selected))throw Error('Saved controller runtime reappeared before it was replaced');}});
     active=next;phase='active';
     note('Installed controller is active after its saved runtime was removed: worker pid '+next.child.pid+', '+ids);
     return actual;
    }catch(cause){
     note('Installed controller could not replace the removed saved runtime ('+String(cause?.cause?.message||cause?.message||cause).slice(0,300)+'): '+ids);
     throw cause;
    }
   }
   const restored=relocation?.candidate||(closedCandidateWasRemoved?candidate:selected.candidate);
   try{const next=await open(restored,receipt);
   const actual=await activateConfirmed(restored,next,receipt,activation,relocation);active=next;phase='active';return actual;}finally{await relocation?.close?.();}
  });
 }
 // A busy build host always has some step running, so an installed update that
 // reopened admission between attempts never saw zero owners and waited forever.
 // Hold the drain (no new steps start; running ones finish) across attempts for
 // up to PROMOTION_HOLD_MS, then release it for PROMOTION_BACKOFF_MS so queued
 // work can run before the next try. The worker persists the drain, so the hold
 // is also recorded in PROMOTION_FILE: its bounds survive an app crash or
 // force-quit, and a sweep releases it once nobody has asked for
 // PROMOTION_IDLE_MS (no staged update, or a stopped updater). A staged native
 // updater decides at the deadline whether to restart or release a live drain.
 //
 // A hold delays every release behind the update, including the release that
 // carries an urgent fix. So a new hold starts only when no release work is in
 // progress (open runs not parked at a gate, or commits waiting for admission);
 // until then the update is deferred without draining. A host that is never
 // idle still updates: after PROMOTION_DEFER_MS of deferral the hold proceeds.
 //
 // Measured on the Staging controller (Mike, 2026-11-26): some step was running
 // somewhere in the fleet for all but 61 s of 8 h, so "idle" never came, the
 // update waited out the whole deferral, and earlier 45 min holds expired
 // behind a 77 min Windows build six times in a row. The controller now reports
 // how long the running steps are expected to still need (each step's last
 // successful duration). The owner check under the hold is unchanged; only the
 // moment a hold starts moves:
 // - a hold starts early, after PROMOTION_SETTLE_MS of deferral, when every
 //   running step is expected to close within PROMOTION_BRIEF_MS. Such a hold
 //   gives up after PROMOTION_BRIEF_HOLD_MS instead of PROMOTION_HOLD_MS.
 // - past the deferral limit, a hold that a running step is expected to
 //   outlast is not started (it would close admission and then expire); it
 //   waits for that step, up to twice the deferral limit.
 // An unknown expectation, including a step that has overrun its last
 // duration, keeps the behaviour described above.
 const PROMOTION_HOLD_MS=45*60_000,PROMOTION_BACKOFF_MS=30*60_000,PROMOTION_IDLE_MS=20*60_000,PROMOTION_DEFER_MS=3*60*60_000;
 const PROMOTION_BRIEF_MS=4*60_000,PROMOTION_BRIEF_HOLD_MS=12*60_000,PROMOTION_SETTLE_MS=10*60_000;
 let promotionDeferredSince=null;
 const PROMOTION_FILE=path.join(stateRoot,'installed-update-drain.json');
 let promotionBackoffUntil=0;
 const UPDATE_BACKOFF_MS=2*60*60_000;
 const budgetFile=path.join(stateRoot,'installed-update-drain-budget.json');
 function readPromotionBudget(key){
  try{
   const value=JSON.parse(fs.readFileSync(budgetFile,'utf8'));
   if(value.key===key&&Number.isSafeInteger(value.reservedMs)&&value.reservedMs>=0&&value.reservedMs<=PROMOTION_HOLD_MS&&Number.isFinite(value.retryAt))return value;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  return {key,reservedMs:0,retryAt:0};
 }
 function writePromotionBudget(value){
  const temp=budgetFile+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600});
  fs.renameSync(temp,budgetFile);
 }
 function backOffPromotionBudget(key,now){
  if(!key)return;
  const budget=readPromotionBudget(key);
  writePromotionBudget({...budget,retryAt:now+UPDATE_BACKOFF_MS});
 }
 function readPromotionHold(){
  try{const value=JSON.parse(fs.readFileSync(PROMOTION_FILE,'utf8'));
   return value?.version===1&&typeof value.drainId==='string'&&Number.isFinite(value.since)&&Number.isFinite(value.askedAt)?value:null;}
  catch{return null;}
 }
 function writePromotionHold(value){
  const temp=PROMOTION_FILE+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify({version:1,...value}),{mode:0o600});fs.renameSync(temp,PROMOTION_FILE);
 }
 function clearPromotionHold(drainId){
  const held=readPromotionHold();
  if(!drainId||!held||held.drainId===drainId)try{fs.unlinkSync(PROMOTION_FILE);}catch{}
 }
 // Runs from startup on, so a hold left by an earlier occurrence is bounded too.
 const promotionSweep=setInterval(()=>{void serialize(async()=>{
  const held=readPromotionHold();
  if(!held||stopped)return;
  const now=Date.now();
  if(now-held.askedAt<PROMOTION_IDLE_MS&&(held.restartOnExpiry||now-held.since<(held.limitMs??PROMOTION_HOLD_MS)))return;
  if(!active||active.hasExited()||phase!=='active')return;
  const proof=await active.peer.call('inspectControllerDrain');
  if(proof?.drainId===null){clearPromotionHold(held.drainId);return;}
  if(proof?.drainId!==held.drainId)return;
  // Back off like an in-attempt release. Without this, a hold with no staged
  // update key reopened a new 45 min drain seconds after the sweep released
  // it (Mike, 2026-11-29 21:28), so queued pipelines never got admission.
  promotionBackoffUntil=now+(held.updateKey?UPDATE_BACKOFF_MS:PROMOTION_BACKOFF_MS);
  backOffPromotionBudget(held.updateKey,now);
  await active.peer.call('cancelControllerDrain',[held.drainId]);
  clearPromotionHold(held.drainId);
  onError(Error('Released the installed-update pipeline drain held since '+new Date(held.since).toISOString()+'; pipeline admission reopened'));
 }).catch(()=>{});},60_000);
 promotionSweep.unref?.();
 async function prepareInstalledPromotion(updateKey,attempt){
  const controllerName=()=>`pipeline controller (PID ${active?.child?.pid??resident?.child?.pid??process.pid})`;
  const report=(step,custodyUncertain)=>attempt?.report(controllerName()+': '+step,custodyUncertain);
  report(`waiting for transition queue (${phase})`,false);
  return serialize(async()=>{
   attempt?.signal.throwIfAborted();
   if(!active||stopped||phase!=='active')throw error();
   const held=readPromotionHold();
   const key=held?.updateKey??updateKey;
   if(key!==undefined&&!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid staged runtime identity');
   const restartOnExpiry=Boolean(attempt&&updateKey&&updateKey===key);
   const budget=key?readPromotionBudget(key):null;
   const retryAt=budget?.retryAt??promotionBackoffUntil;
   if(!held&&Date.now()<retryAt)
    throw Error('Installed bootstrap update paused so queued pipeline work can run; retrying at '+new Date(retryAt).toISOString());
   let holdLimit=PROMOTION_HOLD_MS;
   if(!held){
    // Read-only: without a drain the inspection changes nothing. A worker that
    // does not report workingRuns keeps the earlier behaviour.
    report('inspecting working runs and owners',false);
    let activity=null;try{activity=await active.peer.call('inspectControllerDrain');}catch{}
    attempt?.signal.throwIfAborted();
    if(budget?.reservedMs===PROMOTION_HOLD_MS&&
      (!activity||activity.drainId||activity.operationInFlight||activity.workingRuns!==0||
       !Array.isArray(activity.owners)||activity.owners.length!==0))
      throw Error('Installed bootstrap update used its pipeline drain budget; installs when idle');
    const working=activity&&!activity.drainId?activity.workingRuns:undefined;
    const remaining=activity&&!activity.drainId&&Number.isFinite(activity.longestOwnerRemainingMs)&&activity.longestOwnerRemainingMs>=0?activity.longestOwnerRemainingMs:null;
    if(Number.isSafeInteger(working)&&working>0){
     promotionDeferredSince??=Date.now();
     const deferredFor=Date.now()-promotionDeferredSince;
     const brief=remaining!==null&&remaining<=PROMOTION_BRIEF_MS&&deferredFor>=PROMOTION_SETTLE_MS;
     const futile=remaining!==null&&remaining>PROMOTION_HOLD_MS&&deferredFor<2*PROMOTION_DEFER_MS;
     if(brief)holdLimit=PROMOTION_BRIEF_HOLD_MS;
     else if(deferredFor<PROMOTION_DEFER_MS||futile){
      // Name what was counted after the stable prefix (the updater parses the prefix).
      const named=Array.isArray(activity.workingRunItems)?activity.workingRunItems.slice(0,16).map(item=>
       String(item?.pipeline||item?.pipelineId||'?').slice(0,60)+' '+(item?.kind==='open-run'?'run ':'pending ')+String(item?.id||'?').slice(0,40)+
       (item?.status?' ['+String(item.status).slice(0,24)+']':'')).join('; '):'';
      throw Error('Installed bootstrap update deferred while '+working+' pipeline run(s) are working; installs when idle (deferred since '+new Date(promotionDeferredSince).toISOString()+', limit '+PROMOTION_DEFER_MS/3_600_000+' h)'+(remaining!==null?'; running steps are expected to need about '+Math.ceil(remaining/60_000)+' more min':'')+(named?'; counted: '+named:''));
     }
    }else if(Number.isSafeInteger(working))promotionDeferredSince=null;
   }
   attempt?.signal.throwIfAborted();
   phase='draining';
   if(inFlight&&!held){phase='active';throw Error('Waiting for bounded pipeline operations before installed activation');}
   if(!held&&budget){
    // Reserve a whole hold up front, so a parent crash cannot reset its allowance.
    holdLimit=Math.min(holdLimit,PROMOTION_HOLD_MS-budget.reservedMs);
    try{writePromotionBudget({...budget,reservedMs:budget.reservedMs+holdLimit});}
    catch(error){phase='active';throw error;}
   }
   let requested=held;
   report(held?'checking existing drain '+held.drainId:'opening a drain',true);
   if(!requested)try{requested=await active.peer.call('beginControllerDrain');}catch(cause){phase='active';throw cause;}
   const since=held?.since??Date.now();
   // A hold keeps the limit it started with across attempts and restarts.
   if(held&&Number.isFinite(held.limitMs)&&held.limitMs>=0)holdLimit=Math.min(held.limitMs,PROMOTION_HOLD_MS);
   // Recorded before inspecting, so a crash right after it is still bounded.
   writePromotionHold({drainId:requested.drainId,since,askedAt:Date.now(),limitMs:holdLimit,updateKey:key,restartOnExpiry});
   report('checking owners for drain '+requested.drainId,true);
   let proof;
   try{proof=await active.peer.call('inspectControllerDrain');}
   catch(error){
    try{
     const failedAt=Date.now();
     promotionBackoffUntil=failedAt+(key?UPDATE_BACKOFF_MS:PROMOTION_BACKOFF_MS);
     backOffPromotionBudget(key,failedAt);
     await active.peer.call('cancelControllerDrain',[requested.drainId]);
     clearPromotionHold(requested.drainId);
    }catch(cleanupError){onError(cleanupError);}
    finally{phase='active';}
    throw error;
   }
   // A cancellation may have succeeded even if its response was lost. Keep the
   // original clock and never start another drain from a saved hold.
   if(proof?.drainId!==requested.drainId){
    phase='active';
    if(held&&proof?.drainId===null)clearPromotionHold(held.drainId);
    throw Error('Installed bootstrap update pipeline drain is no longer confirmed');
   }
   // Unlike a worker-only update, a new API parent cannot inherit JS-held
   // native leases. Wait for positive closure under the held drain.
   if(inFlight||!proof?.ready||proof.operationInFlight||!Array.isArray(proof.owners)||proof.owners.length){
    const owners=(proof?.operationInFlight||inFlight?'operation in flight, ':'')+(Number.isSafeInteger(proof?.ownerCount)?proof.ownerCount:Array.isArray(proof?.owners)?proof.owners.length:'unknown')+' owners';
    const named=Array.isArray(proof?.owners)?proof.owners.slice(0,8).map(owner=>
     [owner.kind,owner.pipelineId&&'pipeline '+owner.pipelineId,owner.runId&&'run '+owner.runId,'attempt '+owner.attemptId].filter(Boolean).join(' ')).join('; '):'';
    const holder=controllerName()+': '+owners+(named?'; '+named:'');
    if(Date.now()-since>=holdLimit){
     if(restartOnExpiry&&!proof.operationInFlight&&!inFlight&&proof.restartBlockingOwners===0){
      // Keep admission closed until the owning Desktop checkpoints and exits.
      // Recovery retains the unresolved attempts and their original identities.
      attempt.signal.throwIfAborted();
      report('retiring Desktop with only unconfirmed owners under '+requested.drainId,true);
      return {resume:()=>serialize(async()=>{
       await active.peer.call('cancelControllerDrain',[requested.drainId]);
       clearPromotionHold(requested.drainId);phase='active';
      })};
     }
     const failedAt=Date.now();
     promotionBackoffUntil=failedAt+(key?UPDATE_BACKOFF_MS:PROMOTION_BACKOFF_MS);
     report('releasing drain '+requested.drainId+'; '+holder,true);
     try{
      backOffPromotionBudget(key,failedAt);
      await active.peer.call('cancelControllerDrain',[requested.drainId]);
      clearPromotionHold(requested.drainId);
     }finally{phase='active';}
     report('released drain '+requested.drainId,false);
     throw Error('Installed bootstrap update released its pipeline drain held since '+new Date(since).toISOString()+' ('+holder+'); retrying at '+new Date(promotionBackoffUntil).toISOString());
    }
    phase='active';
    report('waiting for '+holder,false);
    throw Error('Installed bootstrap update is waiting for pipeline owners to close; new steps held since '+new Date(since).toISOString()+' ('+holder+', limit '+holdLimit/60_000+' min)');
   }
   promotionBackoffUntil=0;
   phase='closing';
   report('closing and releasing custody for drain '+requested.drainId,true);
   const receipt=await active.peer.call('closeControllerForHandoff'),old=active;active=undefined;clearPromotionHold(requested.drainId);
   await persist({version:1,phase:'installing',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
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
   await persist({version:1,phase:'closed',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   pendingRetirement=old;active=undefined;
   await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();
   resident=undefined;parentDrain=undefined;pendingRetirement=undefined;await retention.close();retainedOwners=false;phase='retired';
  });
 }
 const readMethods=new Set(['listRepositories','listPipelines','getPipeline','listRuns','getRun','getCommandLog','getNativeAuthorization','getNativeBinding','getExternalNodeReceipt','getExternalNodeLog','readCliAcceptanceProjection','readNativeCliAcceptanceProjection','getCommittedPhysicalHostOwner','getLegacyAdoptionReceipt','getNativeSupervisorCustody']);
 const facade={};
 for(const method of methods)facade[method]=(...args)=>{if(!active||stopped||phase!=='active'&&!(['draining','parent-held'].includes(phase)&&readMethods.has(method)))return Promise.reject(method==='readCliAcceptanceProjection'||method==='readNativeCliAcceptanceProjection'?Object.assign(unavailable(),{pipelineOriginReadDeferred:true}):unavailable());const callId=Symbol();parentCalls.set(callId,Date.now());inFlight++;return active.peer.call(method,args).finally(()=>{parentCalls.delete(callId);inFlight--;});};
 // The API's existing synchronous lifecycle start is intentionally passive: the
 // selected immutable worker begins only through readiness-checked adopt().
 facade.start=()=>{};
 facade.close=()=>serialize(async()=>{
  if(stopped)return;
  if(pendingClose){
   const {old,receipt}=pendingClose;
   await persist({version:1,phase:'closed',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   if(!old.hasExited())await old.peer.call('shutdown');
   await old.exit;old.peer.close();await old.custody?.close();await retention.close();
   active=undefined;resident=undefined;pendingClose=undefined;retainedOwners=false;stopped=true;phase='closed';return receipt;
  }
  if(!active){if(resident&&!resident.hasExited()||retainedOwners)throw error();await retention.close();retainedOwners=false;stopped=true;phase='closed';return;}
  if(inFlight)throw Error('Waiting for bounded pipeline operations before closure');
  const old=active;phase='draining';let requested,closed=false;
  try{
   requested=await old.peer.call('beginControllerDrain');
   const proof=await old.peer.call('inspectControllerDrain');
   if(!proof?.ready||proof.operationInFlight||!Array.isArray(proof.owners)||proof.owners.length){
    const busy=Error('Pipeline controller still owns execution');
    if(proof?.ready&&proof.drainId===requested.drainId&&!proof.operationInFlight&&
       Array.isArray(proof.owners)&&proof.ownerCount===proof.owners.length&&bridge.retainsInterruptedCommands(proof.owners))
     busy.code='PIPELINE_RETAINED_INTERRUPTED_COMMANDS';
    throw busy;
   }
   const receipt=await old.peer.call('closeControllerForHandoff');closed=true;
   pendingClose={old,receipt};
   await persist({version:1,phase:'closed',candidate:{root:old.verified.root,manifest:old.verified.manifest},handoff:receipt});
   await old.peer.call('shutdown');await old.exit;old.peer.close();await old.custody?.close();await retention.close();
   active=undefined;resident=undefined;pendingClose=undefined;retainedOwners=false;stopped=true;phase='closed';return receipt;
  }catch(cause){
   // Before SQL closure, cancel the exact drain and continue admissions. After
   // closure, preserve the resident and durable receipt until actual OS exit.
   if(!closed){if(requested)await old.peer.call('cancelControllerDrain',[requested.drainId]);phase='active';}
   else phase='closing';
   throw cause;
  }
 });
 function hasActiveCustodyFor(candidate){
  if(stopped||heldDrain||phase!=='active'||!active?.custody||active.hasExited()||
   active.verified.root!==candidate.root||JSON.stringify(active.verified.manifest)!==JSON.stringify(candidate.manifest))return false;
  try{active.custody.assertCurrent();return true;}catch{return false;}
 }
 return {service:facade,adopt,restore,qualifyParent,prepareInstalledPromotion,hasActiveCustodyFor,inspect:()=>({ready:Boolean(active)&&!active.hasExited()&&!stopped&&phase==='active',phase:active?.hasExited()&&phase==='active'?'interrupted':phase,sourceCommit:active?.verified.manifest.sourceCommit,manifestSha256:active?.verified.manifestSha256,codeFingerprint:active?.verified.codeFingerprint,workerPid:active&&!active.hasExited()?active.child.pid:undefined}),hasSelection:()=>fs.existsSync(selectionFile),selectionFile};
}
module.exports={createControllerSupervisor};
