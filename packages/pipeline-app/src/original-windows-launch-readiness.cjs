'use strict';
// Called only by the ordinary original Limited physical host lifecycle. This
// publishes launch-context evidence, never a retirement/admission certificate.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const privateFiles=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const {writePrivateWindowsFile}=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const {captureLocalWindowsGuest}=require('../../../scripts/deploy/pipeline-local-windows-guest.cjs');
const {inspectOriginalWindowsPipeline,originalWindowsRetirementBinding}=require('./original-windows-pipeline-custody.cjs');
const {captureOriginalWindowsTaskContext,readOriginalWindowsTaskContext}=require('./original-windows-launch-context.cjs');
const DEVICE='ecc0ab8810cb1ebf',HOST='allens-windows.tailnet.ts.net',VM='Aglit-Windows-VM';
// Frozen original public SPKI identity from the reviewed original registration.
const FINGERPRINT='d8fe6a00faa2d4b6716a8f3c7d39d30deccec9d8e48d6406f13e774a57521339';
const ROOT='C:\\Users\\shiki\\.aglit-ai\\package-cd-eglit-fc33c45b-a533-4736-8a9a-8ed342c41f41\\state\\launch-contexts';
const POINTER=path.join(ROOT,'readiness-current.json');
const sha=bytes=>crypto.createHash('sha256').update(typeof bytes==='string'||Buffer.isBuffer(bytes)?bytes:JSON.stringify(bytes)).digest('hex');
const need=(v,m)=>{if(!v)throw Error(m);};
const safeReason=error=>typeof error?.message==='string'&&/^(Original|Bounded|Exact|Protected|Runtime|Complete|Existing|Closed|Canonical|Unexpected|Administrator|Native|Private|Single|Local|Limited)/.test(error.message)&&error.message.length<=200?error.message:'Original Limited host launch inspection unavailable';
function sameOwner(a,b){return ['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'].every(key=>a?.[key]===b?.[key]);}
function validateReceipt(packet){
 need(packet?.version===1&&packet.kind==='aglit-original-windows-launch-readiness-v1'&&packet.deviceId===DEVICE&&packet.physicalHost===HOST&&packet.vmName===VM&&packet.owner?.deviceId===DEVICE&&packet.owner.publicKeyFingerprint===FINGERPRINT&&packet.owner.runtimeSid==='S-1-5-21-1778931381-4266543411-850914771-1001'&&packet.admissionFenced===false&&packet.retirementReady===false&&packet.historicalProcessCapture===false,'Original launch-readiness scope differs');
 need(Number.isFinite(Date.parse(packet.observedAt))&&/^[a-f0-9]{64}$/.test(packet.retirementBindingSha256||'')&&/^[a-f0-9]{64}$/.test(packet.configurationSha256||'')&&/^[a-f0-9]{64}$/.test(packet.taskBindingSha256||'')&&Array.isArray(packet.observedFiniteOwners)&&packet.observedFiniteOwners.length<=512,'Bounded original launch-readiness evidence required');
 const c=packet.launchContext;need(c?.kind==='current-original-task-user-environment'&&c.historicalProcessCapture===false&&c.reference?.deviceId===DEVICE&&c.reference.namesSha256===c.namesSha256&&sha(c.environmentNames)===c.namesSha256&&c.taskBindingSha256===packet.taskBindingSha256&&/^[a-f0-9]{64}$/.test(c.environmentSha256||'')&&/^[a-f0-9]{64}$/.test(c.reference.sha256||'')&&c.reference.path===path.join(ROOT,c.reference.sha256+'.json'),'Original private launch-readiness context differs');
 return packet;
}
async function inspectOriginalWindowsLaunchIdentity(){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Original Windows physical host lifecycle required');let scope;
 try{scope=await captureLocalWindowsGuest(DEVICE,{platform:'win',connection:{transport:'hyper-v',physicalHost:HOST,vmName:VM},deviceIdentity:{publicKeyFingerprint:FINGERPRINT}});const e=scope.enrollment,owner={deviceId:e.deviceId,hostBinding:e.hostBinding,vmId:e.vmId,runtimeSid:e.runtimeSid,publicKeyFingerprint:e.publicKeyFingerprint,enrollmentSha256:scope.enrollmentSha256};require('./original-windows-launch-context.cjs').assertOriginalWindowsLimitedHost();scope.assert();return {owner};}finally{scope?.close();}
}
async function publishOriginalWindowsLaunchReadiness(){
 if(process.platform!=='win32'||process.arch!=='x64')return {available:false,reason:'Original Windows physical host lifecycle required'};
 let scope;
 try{
  // The existing administrator-enrolled fixed VM inspection is read-only. A
  // submitted owner, guest exchange or first poll cannot supply this identity.
  scope=await captureLocalWindowsGuest(DEVICE,{platform:'win',connection:{transport:'hyper-v',physicalHost:HOST,vmName:VM},deviceIdentity:{publicKeyFingerprint:FINGERPRINT}});
  const e=scope.enrollment,owner={deviceId:e.deviceId,hostBinding:e.hostBinding,vmId:e.vmId,runtimeSid:e.runtimeSid,publicKeyFingerprint:e.publicKeyFingerprint,enrollmentSha256:scope.enrollmentSha256};scope.assert();
  const before=await inspectOriginalWindowsPipeline({owner,vmName:VM});
  const launchContext=await captureOriginalWindowsTaskContext({path:before.publicEnvironment.PATH,node:before.launchContext.executable,taskBindingSha256:before.taskBindingSha256});
  need(launchContext.environmentSha256===before.launchContext.environmentSha256&&launchContext.namesSha256===before.launchContext.namesSha256,'Original task launch context changed during readiness');
  const after=await inspectOriginalWindowsPipeline({owner,vmName:VM});scope.assert();
  need(sameOwner(before.owner,after.owner)&&originalWindowsRetirementBinding(before)===originalWindowsRetirementBinding(after),'Original task binding changed during readiness');
  readOriginalWindowsTaskContext(launchContext.reference,{reviewedNamesSha256:launchContext.namesSha256});scope.assert();
  // Capturing names is not approval of them. Actual retirement still requires
  // explicit reviewed binding and all original owners positively closed.
  const packet=validateReceipt({version:1,kind:'aglit-original-windows-launch-readiness-v1',observedAt:new Date().toISOString(),deviceId:DEVICE,physicalHost:HOST,vmName:VM,owner,configurationSha256:after.configurationSha256,taskBindingSha256:after.taskBindingSha256,retirementBindingSha256:originalWindowsRetirementBinding(after),observedTaskState:after.taskState,observedTaskEnabled:after.enabled,observedFiniteOwners:after.finiteOwners,admissionFenced:false,retirementReady:false,historicalProcessCapture:false,launchContext});
  const prior=readOriginalWindowsLaunchReadiness();if(prior.available&&prior.packet.retirementBindingSha256===packet.retirementBindingSha256&&prior.packet.launchContext.reference.sha256===packet.launchContext.reference.sha256&&sameOwner(prior.packet.owner,packet.owner))return prior;
  const directory=fs.opendirSync(ROOT);let entries=0;try{while(directory.readSync()){if(++entries>1024)throw Error('Original readiness archive requires bounded maintenance');}}finally{directory.closeSync();}
  const bytes=Buffer.from(JSON.stringify(packet));need(bytes.length<=65536,'Original readiness receipt exceeds bound');
  await privateFiles.ensurePrivateDirectory(ROOT,()=>scope.assert());const digest=sha(bytes),file=path.join(ROOT,digest+'.readiness.json');
  if(fs.existsSync(file))need(privateFiles.heldPrivateBytes(file,65536).equals(bytes),'Original readiness receipt collision');else writePrivateWindowsFile(file,bytes);
  scope.assert();const pointerBytes=Buffer.from(JSON.stringify({version:1,kind:'aglit-original-windows-launch-readiness-pointer-v1',path:file,sha256:digest}));
  const previous=fs.existsSync(POINTER)?privateFiles.heldPrivateBytes(POINTER,65536):null,temporary=path.join(ROOT,crypto.randomUUID()+'.readiness.tmp');
  writePrivateWindowsFile(temporary,pointerBytes);scope.assert();
  need(previous?fs.existsSync(POINTER)&&privateFiles.heldPrivateBytes(POINTER,65536).equals(previous):!fs.existsSync(POINTER),'Original readiness discovery changed during publication');
  fs.renameSync(temporary,POINTER);privateFiles.heldPrivateBytes(POINTER,65536);scope.assert();
  return {available:true,receiptPath:file,receiptSha256:digest,packet};
 }catch(error){return {available:false,reason:safeReason(error)};}
 finally{scope?.close();}
}
function readOriginalWindowsLaunchReadiness(){
 need(process.platform==='win32','Original Windows native reader required');if(!fs.existsSync(POINTER))return {available:false,reason:'Original Limited host launch readiness has not been published'};
 privateFiles.admitPrivateDirectory(ROOT);const pointerBytes=privateFiles.heldPrivateBytes(POINTER,65536),pointer=JSON.parse(pointerBytes);
 need(pointer?.version===1&&pointer.kind==='aglit-original-windows-launch-readiness-pointer-v1'&&/^[a-f0-9]{64}$/.test(pointer.sha256||'')&&pointer.path===path.join(ROOT,pointer.sha256+'.readiness.json'),'Original readiness discovery differs');
 const bytes=privateFiles.heldPrivateBytes(pointer.path,65536);need(sha(bytes)===pointer.sha256,'Original readiness receipt changed');const packet=validateReceipt(JSON.parse(bytes));
 // Read-only operator discovery verifies the private capture digest without
 // substituting this elevated reader token for the captured Limited user block.
 const contextBytes=privateFiles.heldPrivateBytes(packet.launchContext.reference.path,65536);
 try{need(sha(contextBytes)===packet.launchContext.reference.sha256,'Original private context receipt changed');}finally{contextBytes.fill(0);}
 need(privateFiles.heldPrivateBytes(POINTER,65536).equals(pointerBytes),'Original readiness discovery changed while reading');
 return {available:true,receiptPath:pointer.path,receiptSha256:pointer.sha256,packet};
}
module.exports={publishOriginalWindowsLaunchReadiness,readOriginalWindowsLaunchReadiness,inspectOriginalWindowsLaunchIdentity};
