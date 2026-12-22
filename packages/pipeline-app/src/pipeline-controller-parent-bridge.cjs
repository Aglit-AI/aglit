'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const {closedCapacityHistory}=require('./device-pipeline-capacity-history.cjs');
const {isClosedSourcePreflight}=require('./device-pipeline-source-preflight.cjs');
const {supervisorLostToRestart,bootedAfter}=require('./device-pipeline-closure-inspector.cjs');
const {BUILD_COMMANDS}=require('./device-pipeline-command-recovery.cjs');
const windows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
// Windows rename over an open file fails transiently (EPERM/EACCES/EBUSY) while
// antivirus, indexers or our own readers hold a handle. Retry briefly, then remove
// the temporary file so failed writes do not accumulate.
function replaceFileSync(temporary,file){
 for(let attempt=0;;attempt++){
  try{fs.renameSync(temporary,file);return;}
  catch(error){
   if(process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(error.code)&&attempt<20){
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25*(attempt+1));continue;
   }
   try{fs.unlinkSync(temporary);}catch{}
   throw error;
  }
 }
}
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function clone(value){return JSON.parse(JSON.stringify(value));}
function readPrivate(file){
 if(process.platform==='win32'){
  windows.admitPrivateDirectory(path.dirname(file));
  return JSON.parse(windows.heldPrivateBytes(file,65536).toString('utf8'));
 }
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>2*1024*1024||typeof process.getuid==='function'&&(s.uid!==process.getuid()||(s.mode&0o077)))throw Error('Private owner record required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
/** Lives in the canonical API parent across worker generations. It owns actual
 * policy leases and TaskService/remote adapters, never grants from child IDs. */
function createControllerParentBridge(options){
 const handles=new Map(),contexts=new Map(),references=new Map(),proofs=new Map(),supervisors=new Map();
 // Node keys whose lease the last resume could not restore; diagnostics only.
 let unrestored=[];
 const stateRoot=path.resolve(options.stateRoot);
 const proofRoot=path.join(stateRoot,'controller-parent-transfers');
 // The worker owns creation of its state directory. A parent mkdir here
 // would give a new Windows directory inherited ACLs before worker admission.
 async function retainProof(proof){
  if(process.platform==='win32')await windows.ensurePrivateDirectory(proofRoot);
  else fs.mkdirSync(proofRoot,{recursive:true,mode:0o700});
  const file=path.join(proofRoot,proof.ownersSha256+'.json'),temporary=file+'.'+crypto.randomUUID()+'.tmp';
  const bytes=Buffer.from(JSON.stringify(proof));
  if(process.platform==='win32')windows.writePrivateBytes(temporary,bytes);
  else fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o600});
  replaceFileSync(temporary,file);
  const records=fs.readdirSync(proofRoot).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));
  for(const name of records.slice(0,Math.max(0,records.length-32)))if(name!==path.basename(file))fs.unlinkSync(path.join(proofRoot,name));
 }
 let operations=0;
 const invoke=async(callback,...args)=>{operations++;try{return await callback(...args);}finally{operations--;}};
 const immutableAuthorization=value=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=='revokedAt'));
 const keyFor=context=>hash({authorization:immutableAuthorization(context.authorization),request:context.request,verified:context.verified,packagePath:context.packagePath,node:context.node});
 function bind(handle,key){
  return {...handle,parentCustodyReference:references.get(key),
   ...(typeof handle.revalidate==='function'?{revalidate:()=>invoke(handle.revalidate)}:{}),
   close:async()=>{
    const current=handles.get(key);if(!current)return;
    // Close the real parent lease before dropping the immutable custody binding.
    await current.close?.();handles.delete(key);contexts.delete(key);references.delete(key);
   }};
 }
 const workerOptions={...options};
 if(options.externalAdmissionPolicy)workerOptions.externalAdmissionPolicy=async context=>{
  const key=keyFor(context),held=handles.get(key);
  if(held)return bind(held,key);
  const decision=await invoke(options.externalAdmissionPolicy,context);
  if(!decision?.allowed)return decision;
  if(handles.size>=512){await decision.close?.();throw Error('Parent native custody capacity exceeded');}
  handles.set(key,decision);contexts.set(key,clone(context));references.set(key,crypto.randomUUID());return bind(decision,key);
 };
 function readExternalOwner(owner){
  const reference=owner.reference;
  if(!['darwin','win32'].includes(process.platform)||owner.kind!=='external'||!uuid.test(owner.attemptId||'')||
     reference?.receiptId!==owner.attemptId||!uuid.test(reference.parentCustodyReference||'')||reference.hostExecution)return null;
  const external=path.join(stateRoot,'external');
  try{
   const rowFile=path.join(external,'receipts',owner.attemptId+'.json');
   if(fs.realpathSync(path.dirname(rowFile))!==path.dirname(rowFile))return null;
   const row=readPrivate(rowFile);
   if(row.id!==owner.attemptId||row.hostExecution||
      row.token!==reference.token||row.parentCustodyReference!==reference.parentCustodyReference||
      row.attemptDirectory!==reference.attemptDirectory||row.sourceCommit!==owner.sourceCommit||
      row.configRevision!==owner.configRevision||row.authorizationId!==reference.authorization?.id||
      hash(row.request)!==hash(reference.request)||hash(row.verified)!==hash(reference.verified))return null;
   // Windows restoration only reconstructs an executed command's CLOSED lease.
   // Unknown preparation, agent and live execution custody remains untouched.
   if(process.platform==='win32'&&(row.kind!=='command'||row.executionStarted!==true))return null;
   return row;
  }catch{return null;}
 }
 function closedBeforeNativeLaunch(row,commands){
  // A joined pre-spawn failure can leave its private attempt directory.
  // Only the exact closed receipt with no launch artifacts can release custody.
  if(row.status!=='failed'||row.closureConfirmed!==true||row.executionStarted!==false||row.custodyReleasePending!==true||
     row.repair||row.repairNativeReceipt||row.result!==undefined||row.exitCode!==undefined||
     !uuid.test(row.token||'')||!Number.isFinite(Date.parse(row.preparationStartedAt))||
     !(Date.parse(row.startedAt)>=Date.parse(row.preparationStartedAt))||
     !(Date.parse(row.completedAt)>=Date.parse(row.startedAt)))return false;
  const receiptDirectory=path.join(commands,row.id),attemptDirectory=row.attemptDirectory;
  if(typeof attemptDirectory!=='string'||path.dirname(attemptDirectory)!==receiptDirectory||!uuid.test(path.basename(attemptDirectory)))return false;
  for(const directory of [commands,receiptDirectory,attemptDirectory]){
   const stat=fs.lstatSync(directory);
   if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)||fs.realpathSync(directory)!==directory)return false;
  }
  const attempts=fs.readdirSync(receiptDirectory);
  return attempts.length===1&&attempts[0]===path.basename(attemptDirectory)&&fs.readdirSync(attemptDirectory).length===0;
 }
 function originalExternalCommandReceipt(owner,row){
  if(row?.kind!=='command'||row.task||owner.reference.task||row.executionStarted!==true||
     row.custodyReleasePending||!uuid.test(owner.reference.token||''))return null;
  const directory=owner.reference.attemptDirectory;
  if(typeof directory!=='string'||path.dirname(directory)!==path.join(stateRoot,'external','commands',owner.attemptId)||
     !uuid.test(path.basename(directory))||fs.realpathSync(directory)!==directory)return null;
  const launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
  const launch=readPrivate(launchPath),receipt=readPrivate(receiptPath);
  if(launch.token!==row.token||launch.runId!==row.runId||launch.sourceCommit!==row.sourceCommit||
     launch.configRevision!==row.configRevision||launch.script!==row.command||launch.stateDirectory!==stateRoot||
     launch.receiptPath!==receiptPath||receipt.token!==row.token||receipt.executionStarted!==true)return null;
  return {launchPath,launch,receipt};
 }
 // A disk stop during Windows publication can leave an interrupted receipt
 // with a real exit code. A later host boot proves closure only. Keep the
 // outcome interrupted so automatic failure retries cannot replay publication.
 function interruptedWindowsPublication(row,receipt){
  return process.platform==='win32'&&row.packagePath==='packages/desktop-app'&&
   row.nodeKey==='windows/desktop-cli-production'&&row.command==='deploy'&&
   row.request?.nodeKey===row.nodeKey&&row.request.command===row.command&&
   row.status==='interrupted'&&receipt.status==='interrupted'&&
   row.completedAt===receipt.completedAt&&row.exitCode===receipt.exitCode&&
   Number.isInteger(receipt.exitCode)&&receipt.exitCode!==0&&
   receipt.capacityReason==='guest-reserve'&&receipt.workspaceRelease==='retained'&&
   Date.parse(receipt.completedAt)>=Date.parse(receipt.startedAt);
 }
 // A replacement parent has no live lease for a pre-execution disk refusal.
 // Restore a close-only handle, never execution authority. The worker saves
 // its failed row before calling close, so verify the full history again then.
 function closedIosCapacityOwner(owner,row){
  if(process.platform!=='darwin'||row?.packagePath!=='packages/mobile-app'||
     row.nodeKey!=='ios/build'||row.command!=='build:staging:ios'||owner.reference.task||
     row.request?.nodeKey!==row.nodeKey||row.request.command!==row.command||
     row.request.runId!==row.runId||row.request.sourceCommit!==row.sourceCommit||
     row.request.configRevision!==row.configRevision||row.exitCode!==75)return false;
  const releasing=row.custodyReleasePending===true;
  if(!releasing&&(owner.reference.heldUnknown!==true||row.executionStarted!==true))return false;
  return closedCapacityHistory(row,stateRoot,readPrivate,{restoring:true,releasing});
 }
 // Reattached handles only release custody after original native closure.
 function closedExternalCommand(owner){
  const row=readExternalOwner(owner);
  if(row?.kind!=='command'||row.task||owner.reference.task)return false;
  const commands=path.join(stateRoot,'external','commands');
  try{
   if(closedIosCapacityOwner(owner,row))return true;
   if(isClosedSourcePreflight(row))return !fs.existsSync(path.join(commands,owner.attemptId));
   if(row.executionStarted===false)return closedBeforeNativeLaunch(row,commands);
   if(row.closureConfirmed===true&&row.closureEvidence?.method==='attempt-missing-after-restart')return attemptFilesMissing(owner);
   const receipt=originalExternalCommandReceipt(owner,row)?.receipt;
   if(receipt?.closureConfirmed!==true||typeof receipt.completedAt!=='string'||!Number.isFinite(Date.parse(receipt.completedAt)))return false;
   if(process.platform==='win32'){
    const identity=receipt.supervisorIdentity;
    const qualifiedBirth=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}0Z$/.test(value)&&Number.isFinite(Date.parse(value));
    if(!identity||!Number.isSafeInteger(identity.pid)||identity.pid<=1||identity.pid!==receipt.supervisorPid||
       !qualifiedBirth(identity.birth))return false;
    // Positive original native closure is mandatory; process absence alone is
    // never authority. A reused PID is harmless only with a qualified DIFFERENT
    // kernel birth; this reconstructed close handle never signals a process.
    if(interruptedWindowsPublication(row,receipt)){
     const proof=supervisorLostToRestart(identity);
     return !!proof&&Date.parse(proof.bootTime)>Date.parse(receipt.completedAt)+120000;
    }
    const actual=require('./windows-process-native.cjs').processInfo(identity.pid);
    if(actual.alive!==false&&!(actual.alive===true&&qualifiedBirth(actual.birth)&&actual.birth!==identity.birth))return false;
   }
   return receipt.status==='succeeded'&&receipt.exitCode===0||receipt.status==='failed'&&
      (receipt.exitCode===undefined||Number.isInteger(receipt.exitCode)&&receipt.exitCode!==0);
  }catch{return false;}
 }
 // A machine restart kills a running command's supervisor before it can write
 // its terminal receipt, and the lease it ran under lived only in the previous
 // parent process. Without a terminal receipt no handle can be rebuilt, so the
 // controller could never activate again. Record that closure once, the way the
 // supervisor records a command that died: failed, original outcome unknown.
 // This never takes over a lease: it requires the exact original launch and
 // receipt, a supervisor born before the current OS boot AND gone from the
 // process table. A supervisor that may be alive leaves everything untouched.
 function closeCommandLostToRestart(owner){
  try{
   const row=readExternalOwner(owner);
   if(row?.kind!=='command'||row.task||owner.reference.task||!['running','interrupted'].includes(row.status)||row.closureConfirmed===true)return false;
   if(closeInterruptedBuildWithoutAttempt(owner,row))return true;
   const receipt=originalExternalCommandReceipt(owner,row)?.receipt,identity=receipt?.supervisorIdentity;
   if(!receipt||receipt.closureConfirmed===true||!identity||identity.pid!==receipt.supervisorPid)return false;
   const running=receipt.status==='running'&&receipt.completedAt===undefined;
   const publication=interruptedWindowsPublication(row,receipt);
   const interruptedWindows=process.platform==='win32'&&(BUILD_COMMANDS.has(row.command)||publication)&&row.status==='interrupted'&&receipt.status==='interrupted'&&
    (receipt.exitCode===undefined||Number.isInteger(receipt.exitCode)&&receipt.exitCode!==0)&&
    receipt.closureConfirmed===false&&typeof receipt.completedAt==='string'&&Number.isFinite(Date.parse(receipt.completedAt));
   if(!running&&!interruptedWindows)return false;
   const proof=supervisorLostToRestart(identity);
   if(!proof||interruptedWindows&&!(Date.parse(proof.bootTime)>Date.parse(receipt.completedAt)+120000))return false;
   const file=path.join(owner.reference.attemptDirectory,'receipt.json'),temporary=file+'.'+crypto.randomUUID()+'.tmp';
   // The dead supervisor was the only writer; still refuse if the receipt moved.
   if(hash(readPrivate(file))!==hash(receipt))return false;
   fs.writeFileSync(temporary,JSON.stringify({...receipt,status:publication?'interrupted':'failed',closureConfirmed:true,
    completedAt:interruptedWindows?receipt.completedAt:new Date().toISOString(),
    error:'This computer restarted at '+proof.bootTime+(interruptedWindows?' after the command reported unconfirmed closure':' while the command was running')+'; the original outcome is unknown.'}),{flag:'wx',mode:0o600});
   replaceFileSync(temporary,file);
   return true;
  }catch{return false;}
 }
 // The original attempt's launch and receipt files are gone: no supervisor
 // identity remains to inspect. Only the exact Windows build owner row that
 // already reported an unconfirmed, non-zero completion may close, and only
 // after this computer restarted later, so nothing it started can still run.
 function attemptFilesMissing(owner){
  const directory=owner.reference.attemptDirectory;
  if(typeof directory!=='string'||path.dirname(directory)!==path.join(stateRoot,'external','commands',owner.attemptId)||
     !uuid.test(path.basename(directory)))return false;
  try{return fs.readdirSync(directory).every(name=>!['launch.json','receipt.json'].includes(name));}
  catch(error){return error.code==='ENOENT';}
 }
 function closeInterruptedBuildWithoutAttempt(owner,row){
  if(process.platform!=='win32'||!BUILD_COMMANDS.has(row.command)||row.status!=='interrupted'||row.executionStarted!==true||
     row.closureConfirmed!==false||!(row.exitCode===undefined||Number.isInteger(row.exitCode)&&row.exitCode!==0)||
     typeof row.completedAt!=='string'||!Number.isFinite(Date.parse(row.completedAt))||!attemptFilesMissing(owner))return false;
  const proof=bootedAfter(Date.parse(row.completedAt));
  if(!proof)return false;
  const file=path.join(stateRoot,'external','receipts',owner.attemptId+'.json'),temporary=file+'.'+crypto.randomUUID()+'.tmp';
  if(hash(readPrivate(file))!==hash(row))return false;
  windows.writePrivateBytes(temporary,Buffer.from(JSON.stringify({...row,status:'failed',closureConfirmed:true,
   closureEvidence:{method:'attempt-missing-after-restart',bootTime:proof.bootTime},
   error:'This computer restarted at '+proof.bootTime+' after the build reported unconfirmed closure and its attempt files were gone; the original outcome is unknown.'})));
  replaceFileSync(temporary,file);
  return true;
 }
 function liveExternalBuild(owner){
  if(process.platform==='win32')return false;
  try{
   const row=readExternalOwner(owner);
   if(row?.command!=='build'||row.status!=='running'||row.closureConfirmed===true)return false;
   const original=originalExternalCommandReceipt(owner,row);
   const receipt=original?.receipt,identity=receipt?.supervisorIdentity;
   if(receipt?.status!=='running'||receipt.closureConfirmed===true||!identity?.birth||
      !Number.isSafeInteger(identity.pid)||identity.pid<=1||identity.pid!==receipt.supervisorPid)return false;
   const {supervisorEntry,supervisorEntrySha256}=original.launch;
   if(typeof supervisorEntry!=='string'||!path.isAbsolute(supervisorEntry)||
      !/^device-pipeline-command[.]c?js$/.test(path.basename(supervisorEntry))||
      !/^[a-f0-9]{64}$/.test(supervisorEntrySha256||'')||
      fs.realpathSync(supervisorEntry)!==supervisorEntry||
      crypto.createHash('sha256').update(fs.readFileSync(supervisorEntry)).digest('hex')!==supervisorEntrySha256)return false;
   const processField=field=>execFileSync('/bin/ps',['-p',String(identity.pid),'-o',field+'='],
     {encoding:'utf8',timeout:3000,maxBuffer:32768,stdio:['ignore','pipe','ignore']}).trim();
   const executable=processField('comm');
   return path.isAbsolute(executable)&&Number(processField('uid'))===process.getuid()&&
      processField('command')===[executable,supervisorEntry,original.launchPath].join(' ')&&
      nativeProcessIdentity(identity.pid).birth===identity.birth;
  }catch{return false;}
 }
 function recoverableExternalAgent(row){
  return row?.kind==='agent'&&row.request?.kind==='agent'&&row.executionStarted===true&&
   (['running','interrupted'].includes(row.status)&&row.closureConfirmed!==true||row.custodyReleasePending===true)&&
   (!row.task||row.task.runId===row.id);
 }
 async function fencedExternalAgentClosed(owner,row){
  const reference=owner.reference,request=reference.request;
  if(row?.kind!=='agent'||request?.kind!=='agent'||row.task||reference.task||row.repair||
     row.executionStarted!==false||row.status!=='failed'||row.closureConfirmed!==true||row.custodyReleasePending!==true||
     typeof row.completedAt!=='string'||row.pipelineId!==request.pipelineId||row.runId!==request.runId||
     row.nodeKey!==request.nodeKey||row.sourceAttemptId!==request.sourceAttemptId||
     row.authorizationId!==request.authorizationId||row.sourceCommit!==request.sourceCommit||
     row.configRevision!==request.configRevision||row.sourceDeviceId!==reference.authorization.sourceDeviceId||
     row.targetDeviceId!==reference.authorization.targetDeviceId)return false;
  const adapter=options.agentAdapter;
  if(!adapter?.readUnstartedAdmissionFence)return false;
  try{
   const completedAt=await invoke(adapter.readUnstartedAdmissionFence.bind(adapter),{
    admissionKey:row.id,pipelineId:request.pipelineId,runId:request.runId,
    commandId:request.nodeKey,sourceCommit:request.sourceCommit,configRevision:request.configRevision,
   });
   return completedAt===row.completedAt&&hash(readExternalOwner(owner))===hash(row);
  }catch{return false;}
 }
 async function observe(owner){
  const reference=owner.reference;
  if(!reference||typeof reference!=='object')throw Error('Frozen controller owner reference required');
  if(owner.kind==='external'){
   const opaque=reference.parentCustodyReference;
   const match=[...references].find(([,id])=>id===opaque);
   if(!match){
    closeCommandLostToRestart(owner);
    const mode=closedExternalCommand(owner)?'closed':liveExternalBuild(owner)?'retained':'held-unknown';
    return {mode,binding:hash(reference)};
   }
   const context=contexts.get(match[0]);
   if(!context||hash(context.request)!==hash(reference.request)||hash(context.verified)!==hash(reference.verified)||
      context.request.sourceCommit!==owner.sourceCommit||context.request.configRevision!==owner.configRevision)
    throw Error('Exact retained parent native context changed');
   const handle=handles.get(match[0]);
   if(!handle)throw Error('Parent native custody handle lost');
   // A revoked grant may prevent new claims while its already accepted lease
   // remains held. Revalidation failure does not fabricate execution closure.
   let live=false;try{live=handle.revalidate?await invoke(handle.revalidate):true;}catch{/* Exact accepted lease remains held; an unavailable grant read grants no new admission. */}
   return {mode:live?'parent-held':'held-unknown',binding:opaque};
  }
  // These owners were polled here with the owner record ({execution} or {task})
  // where the adapter expects the execution or task itself. The remote adapter
  // refused every such call (no binding on the record), so the answer was
  // held-unknown and the refusal was logged; the agent adapter answered
  // "ownership unavailable" for the same reason, never a closure. Nothing reads
  // the mode (the proof hashes it with a fresh nonce), and a correctly shaped
  // poll would run the adapter's task and relay work from the parent while the
  // worker owns it. The worker keeps observing these attempts itself; report
  // them as held without a call.
  if(owner.kind==='agent'||owner.kind==='remote')return {mode:'held-unknown',binding:hash(reference)};
  if(owner.kind==='command'){
   try{
    const launch=readPrivate(reference.launchPath),receipt=readPrivate(reference.receiptPath);
    if(launch.token!==reference.token||receipt.token!==reference.token||launch.runId!==owner.runId||launch.sourceCommit!==owner.sourceCommit||launch.configRevision!==owner.configRevision)throw Error('Native owner binding changed');
    if(receipt.closureConfirmed===true)return {mode:'closed',binding:hash(reference)};
    const expected=supervisors.get(reference.supervisorPath);
    if(!expected||crypto.createHash('sha256').update(fs.readFileSync(reference.supervisorPath)).digest('hex')!==expected)throw Error('Known immutable supervisor required');
    const identity=reference.supervisorIdentity;
    if(!identity||nativeProcessIdentity(identity.pid).birth!==identity.birth)throw Error('Actual supervisor birth changed');
    if(process.platform!=='darwin')return {mode:'held-unknown',binding:hash(reference)};
    const argv=execFileSync('/bin/ps',['-p',String(identity.pid),'-o','command='],{encoding:'utf8',timeout:3000,maxBuffer:8192,stdio:['ignore','pipe','ignore']}).trim();
    if(!argv.includes(reference.supervisorPath)||!argv.endsWith(reference.launchPath))throw Error('Actual supervisor argv changed');
    return {mode:'retained',binding:hash(reference)};
   }catch{return {mode:'held-unknown',binding:hash(reference)};}
  }
  if(owner.kind==='physical-host'||owner.kind==='source')return {mode:'held-unknown',binding:hash(reference)};
  throw Error('Unknown controller owner kind');
 }
 workerOptions.controllerOwnershipTransfer=async input=>{
  if(!input||!['prepare','resume'].includes(input.phase)||!Array.isArray(input.owners)||input.owners.length>512||hash(input.owners)!==input.ownersSha256)throw Error('Exact bounded ownership transfer required');
  if(operations)throw Error('Parent execution operations remain in flight');
  const observations=[];for(const owner of input.owners)observations.push(await observe(owner));
  if(operations)throw Error('Parent execution observation remains in flight');
  if(input.phase==='prepare'){
   const proof={ownersSha256:input.ownersSha256,proofSha256:hash({ownersSha256:input.ownersSha256,observations,nonce:crypto.randomUUID()})};
   if(proofs.size>=32)proofs.delete(proofs.keys().next().value);
   await retainProof(proof);proofs.set(input.ownersSha256,proof);return proof;
  }
  let proof=proofs.get(input.ownersSha256);
  if(!proof){try{
   const file=path.join(proofRoot,input.ownersSha256+'.json');
   if(process.platform==='win32'){windows.admitPrivateDirectory(proofRoot);proof=JSON.parse(windows.heldPrivateBytes(file,32768));}
   else proof=readPrivate(file);
  }catch{}}
  if(!proof||proof.ownersSha256!==input.ownersSha256||!/^[a-f0-9]{64}$/.test(proof.proofSha256))throw Error('Same canonical parent ownership transfer proof unavailable');
  const custodyHandles=[],missing=[];
  for(const owner of input.owners){
   if(owner.kind!=='external')continue;
   const reference=owner.reference,match=[...references].find(([,id])=>id===reference.parentCustodyReference);
   if(!match){
    closeCommandLostToRestart(owner);
    const restored=custodyHandles.length;
    if(closedExternalCommand(owner)||liveExternalBuild(owner))custodyHandles.push({
     attemptId:owner.attemptId,parentCustodyReference:reference.parentCustodyReference,
     close:()=>{if(!closedExternalCommand(owner))throw Error('Original terminal native receipt changed');},
    });
    else{
     const row=readExternalOwner(owner);
     if(recoverableExternalAgent(row)||await fencedExternalAgentClosed(owner,row))custodyHandles.push({
      attemptId:owner.attemptId,parentCustodyReference:reference.parentCustodyReference,
      close:async()=>{
       // The original task or its exact absent-run fence must prove closure.
       const actual=readExternalOwner(owner);
       if(actual?.kind==='agent'&&actual.task?.runId===owner.attemptId&&actual.closureConfirmed===true&&
          ['succeeded','failed','interrupted'].includes(actual.status))return;
       if(!await fencedExternalAgentClosed(owner,actual))throw Error('Original agent closure remains unconfirmed');
      },
     });
    }
    if(custodyHandles.length===restored&&reference.parentCustodyReference){
     const nodeKey=reference.request?.nodeKey;
     missing.push(typeof nodeKey==='string'&&/^[a-z0-9][a-z0-9/-]{0,127}$/.test(nodeKey)?nodeKey:'unknown step');
    }
    continue;
   }
   const selected=bind(handles.get(match[0]),match[0]);
   custodyHandles.push({attemptId:owner.attemptId,parentCustodyReference:reference.parentCustodyReference,close:selected.close,...(selected.revalidate?{revalidate:selected.revalidate}:{})});
  }
  unrestored=missing.slice(0,3);
  return {...clone(proof),custodyHandles};
 };
 // Only this live parent can keep the original handles across a worker change.
 function retainsInterruptedCommands(owners){
  if(operations||!owners.length||owners.length!==handles.size)return false;
  const retained=new Set(references.values());
  return owners.every(owner=>{
   if(owner.kind!=='external'||owner.reference?.heldUnknown!==true)return false;
   const row=readExternalOwner(owner);
   return row?.kind==='command'&&row.status==='interrupted'&&!row.task&&!row.repair&&
    row.reason==='Native receipt ownership differs'&&!row.repairNativeReceipt&&
    !row.custodyReleasePending&&retained.delete(row.parentCustodyReference);
  })&&retained.size===0;
 }
 return {options:workerOptions,retainsInterruptedCommands,registerGeneration(verified){
  for(const file of verified.manifest.files)if(/(?:^|\/)device-pipeline-command\.(?:cjs|js)$/.test(file.path))supervisors.set(path.join(verified.root,file.path),file.sha256);
 },inspect:()=>({operations,heldExternalHandles:handles.size,unrestored:[...unrestored]})};
}
module.exports={createControllerParentBridge};
