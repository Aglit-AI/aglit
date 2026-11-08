#!/usr/bin/env node
'use strict';
// New original Mac package allocations only. Audit records and legacy outputs
// are preserved. References, active readers and incomplete adoption defer work.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const allocations=require('./package-output-allocation.cjs');
const lifecycle=require('./package-output-lifecycle.cjs');
const use=require('./package-output-use.cjs');
const references=require('./package-output-references.cjs');
const receipts=require('./package-build-receipt.cjs');
const {need,hash}=files;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/;
const MAX_CAPSULES=65536,MAX_VISITS=8,MAX_COMPONENTS=66;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const json=v=>JSON.stringify(v)+'\n';
function keys(v,allowed){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===allowed.slice().sort().join(',');}
function collectionSelection(value){
 if(value===undefined)return null;
 need(keys(value,['operationId','component'])&&typeof value.operationId==='string'&&UUID.test(value.operationId)&&value.component==='expanded-app','Exact original expanded-app selection required');
 return {operationId:value.operationId,component:value.component};
}
function collectionArguments(argv){
 need(Array.isArray(argv)&&(argv.length===3||argv.length===7)&&argv.every(value=>typeof value==='string')&&argv[0]==='--inside','Original package-output collection arguments required');
 const selection=argv.length===7?(need(argv[3]==='--operation'&&argv[5]==='--component','Exact original expanded-app selection required'),collectionSelection({operationId:argv[4],component:argv[6]})):undefined;
 return {capsule:argv[1],allocationSha256:argv[2],selection};
}
function read(p){const v=files.read(p);need(v,'Original package custody record missing');return {raw:v,value:JSON.parse(v.bytes)};}
function original(capsule,expectedAllocation){
 files.directory(capsule,true);const r=read(path.join(capsule,'original-operation.json'));
 need(r.value.kind==='aglit-native-package-build-operation-v1'&&r.value.version===1&&r.value.outputLifecycleVersion===1&&r.value.id===path.basename(capsule)&&SHA.test(r.value.allocationSha256)&&r.value.platform==='mac','Original new-format Mac package operation required');
 if(expectedAllocation)need(r.value.allocationSha256===expectedAllocation,'Original package allocation changed');
 const allocation=allocations.original(capsule,r.value.allocationSha256),current=read(path.join(capsule,'operation.json'));
 need(allocation.id===r.value.id&&allocation.sourceRoot===r.value.sourceRoot&&allocation.packageName===r.value.packageName&&current.value.id===r.value.id&&current.value.source===r.value.source&&current.value.outputLifecycleVersion===1&&current.value.allocationSha256===r.value.allocationSha256&&['built','build-attention'].includes(current.value.state),'Original terminal package allocation required');
 return {allocation,original:r,current};
}
function groupClosure(candidate){
 const c=lifecycle.frozenContext(candidate.allocation.capsule,candidate.allocation.sourceRoot),root=read(path.join(c.execution,'root.json')).value;
 need(root.state==='closed'&&root.nativeRecordedProcessGroupsClosedVerified===true&&root.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(c).closed,'Original package groups remain unclosed');
 return c;
}
// A terminal observation is not a synthetic native-retirement receipt. The
// current trigger must belong to the actual root epoch before any collection.
function sameRootEpoch(a,b){return a.artifactRoot===b.artifactRoot&&same(a.artifactRootIdentity,b.artifactRootIdentity)&&same(a.device,b.device);}
function currentPoolRoot(trigger){
 const a=trigger.allocation,home=fs.realpathSync(require('node:os').userInfo().homedir);
 need(a.home===home&&a.device&&keys(a.device,['volumeUuid','hardwareUuid','uid'])&&UUID.test(a.device.volumeUuid)&&UUID.test(a.device.hardwareUuid.toLowerCase())&&a.device.uid===process.getuid(),'Original package home/device required');
 const current=allocations.configuration(a.sourceRoot,a.home,a.configuration.file);
 need(current.selectedRoot===a.artifactRoot&&same(allocations.directoryIdentity(a.artifactRoot),a.artifactRootIdentity)&&same(allocations.device(a.artifactRoot),a.device),'Current collection trigger root epoch changed');
 return {artifactRoot:a.artifactRoot,artifactRootIdentity:a.artifactRootIdentity,device:a.device,home};
}
function payloadAbsent(candidate,trigger){
 const a=candidate.allocation,pool=currentPoolRoot(trigger);
 need(a.home===pool.home&&same(a.device,pool.device)&&a.artifactRoot===pool.artifactRoot&&a.parent===path.join(pool.artifactRoot,'native-packages')&&a.payloadRoot===path.join(a.parent,'github-build-'+a.outputSuffix),'Original absent-payload pool binding changed');
 files.canonical(a.payloadRoot);
 try{fs.lstatSync(a.payloadRoot);return false;}catch(error){if(error.code!=='ENOENT')throw error;}
 // A disappearing/replaced ancestor cannot turn a real payload into absence.
 currentPoolRoot(trigger);files.canonical(a.payloadRoot);
 try{fs.lstatSync(a.payloadRoot);return false;}catch(error){if(error.code!=='ENOENT')throw error;}
 return true;
}
function observePayloadAbsence(candidate,trigger,lock){
 lock.assertHeld();if(!payloadAbsent(candidate,trigger))return null;
 const context=groupClosure(candidate),root=read(path.join(context.execution,'root.json'));
 const a=candidate.allocation,id=hash(json({allocationSha256:candidate.original.value.allocationSha256,currentRootIdentity:trigger.allocation.artifactRootIdentity,device:trigger.allocation.device})),directory=path.join(a.capsule,'payload-absence-observations'),file=path.join(directory,id+'.json');
 try{files.exclusiveDirectory(directory);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(directory,true);}
 const names=fs.readdirSync(directory);need(names.length<=64&&names.every(n=>/^[a-f0-9]{64}[.]json$/.test(n)),'Original absence observation bound changed');
 const record={kind:'aglit-normal-package-terminal-payload-absence-v1',version:1,id,operationId:a.id,allocationSha256:candidate.original.value.allocationSha256,originalOperationSha256:candidate.original.raw.sha256,terminalOperationSha256:candidate.current.raw.sha256,payloadRoot:a.payloadRoot,originalArtifactRootIdentity:a.artifactRootIdentity,observedArtifactRootIdentity:trigger.allocation.artifactRootIdentity,device:a.device,originalNativeRootSha256:root.raw.sha256,payloadAbsent:true,retirementClaim:false,reclaimedBytesClaim:null,originalRetirementCustodyClosed:false,nativeDescendantClosureVerified:false};
 lock.assertHeld();need(files.read(path.join(a.capsule,'allocation.json'))?.sha256===candidate.original.value.allocationSha256,'Original absent-payload allocation changed');files.unchanged(path.join(a.capsule,'original-operation.json'),candidate.original.raw);files.unchanged(path.join(a.capsule,'operation.json'),candidate.current.raw);files.unchanged(path.join(context.execution,'root.json'),root.raw);groupClosure(candidate);lock.assertHeld();need(payloadAbsent(candidate,trigger),'Original payload reappeared; preserve it');
 const previous=files.read(file);if(previous){const v=JSON.parse(previous.bytes),{observedAt,...authority}=v;need(Number.isFinite(Date.parse(observedAt))&&same(authority,record),'Original absence observation changed');}else{need(names.length<64,'Original absence observation bound reached');files.exclusive(file,json({...record,observedAt:new Date().toISOString()}));}
 return {disposition:'observed-terminal-payload-absent',observation:file,observationSha256:files.read(file).sha256,retirementClaim:false,reclaimedBytesClaim:null,originalRetirementCustodyClosed:false};
}
function custodyDeferral(error,frames,status,signal,stderr,committed){
 const attention=frames.find(v=>keys(v,['state','error','historicalDescendantClosureVerified'])&&v.state==='attention'&&typeof v.error==='string'&&v.error.length<=4096&&v.historicalDescendantClosureVerified===false);
 const nativeCodes=new Map([['Exact nonallocating package maintenance command required','native-maintenance-argv'],['Original source-bound nonallocating package maintenance required','native-maintenance-ancestry'],['Original package maintenance occurrence/source changed','native-maintenance-changed'],['Original same-pool maintenance trigger required','native-maintenance-trigger'],['Original maintenance trigger root/device differs','native-maintenance-trigger'],['Original package producer is unfinished or changed','native-trigger-or-producer-unfinished']]);
 const parentCodes=new Map([['Package references incomplete or changed; preserve original component','references-changed'],['Selected/queued/delta/readers remain protected','references-protected'],['Newer complete usable package changed','newer-usable-changed']]);
 const parentMessage=String(error?.message||'Unknown package custody failure'),message=parentCodes.has(parentMessage)?parentMessage:attention?.error||parentMessage;return {kind:'aglit-normal-package-custody-deferral-v1',version:1,phase:committed?'after-commit':frames.some(v=>v.state==='ready')?'before-commit':'before-ready',code:parentCodes.get(String(error?.message))||nativeCodes.get(message)||(attention?'native-guard-refused':'parent-protocol-refused'),exitStatus:Number.isInteger(status)?status:null,signal:typeof signal==='string'&&/^SIG[A-Z0-9]{1,16}$/.test(signal)?signal:null,diagnosticSha256:hash(message),stderrSha256:hash(stderr),...(error?.referenceTransition?.kind==='aglit-package-reference-transition-refusal-v1'&&error.referenceTransition.version===1&&Buffer.byteLength(JSON.stringify(error.referenceTransition))<=4096?{referenceTransition:error.referenceTransition}:{})};
}
function child(program,args,{env=process.env,ready,allowWrapperProse=false}={}){
 return new Promise((resolve,reject)=>{
  const c=spawn(program,args,{env,stdio:['pipe','pipe','pipe']}),frames=[];let stdout='',stderr='',stdoutBytes=0,failure,processing=Promise.resolve(),committed=false;
  c.once('error',error=>{failure=error;});c.stdin.on('error',error=>{if(!failure)failure=error;});
  c.stdout.setEncoding('utf8');c.stderr.setEncoding('utf8');
  c.stderr.on('data',chunk=>{if(Buffer.byteLength(stderr)+Buffer.byteLength(chunk)>65536){failure ||= Error('Native package custody stderr bound');return;}stderr+=chunk;});
  c.stdout.on('data',chunk=>{
   stdoutBytes+=Buffer.byteLength(chunk);if(failure)return;if(stdoutBytes>1048576){failure ||= Error('Native package custody output bound');c.stdin.end();return;}stdout+=chunk;
   let split;
   while((split=stdout.indexOf('\n'))>=0){const line=stdout.slice(0,split);stdout=stdout.slice(split+1);if(!line.trim())continue;
    processing=processing.then(async()=>{
     if(allowWrapperProse&&line.startsWith('[HeavyDeployLease] '))return;
     need(!failure&&frames.length<2,'Unambiguous bounded native package custody result required');const frame=JSON.parse(line);frames.push(frame);
     if(frame.state==='ready'){
      need(ready&&!committed&&frames.length===1,'Unexpected native package commit request');const commit=await ready(frame);need(commit,'Package references/admission unavailable');committed=true;c.stdin.end(json(commit));
     }
    }).catch(error=>{failure ||= error;c.stdin.end();});
   }
  });
  c.once('close',(status,signal)=>{processing.then(()=>{
   if(failure)throw failure;need(!stdout.trim()&&!signal&&status===0,'Native package custody did not close successfully');resolve({frames,status,signal,pid:c.pid,committed});
  }).catch(error=>{const failed=error instanceof Error?error:Error('Unknown package custody failure');failed.custodyDeferral=custodyDeferral(failed,frames,status,signal,stderr,committed);reject(failed);});});
  if(!ready)c.stdin.end();
 });
}
function sealFrame(frame,a){
 need(keys(frame,['state','kind','witnessSha256','witness','components','historicalDescendantClosureVerified'])&&frame.state==='sealed'&&frame.kind==='aglit-normal-package-native-custody-v1'&&SHA.test(frame.witnessSha256)&&frame.witness===path.join(a.capsule,'native-output-custody.json')&&frame.historicalDescendantClosureVerified===false&&Array.isArray(frame.components)&&frame.components.length>0&&frame.components.length<=MAX_COMPONENTS,'Exact native package witness required');
 const ids=new Set();for(const c of frame.components){need(keys(c,['id','role','path','kind'])&&SHA.test(c.id)&&!ids.has(c.id)&&(c.role==='customer'||c.role==='controller'||typeof c.role==='string'&&c.role.startsWith('artifacts/'))&&['file','directory'].includes(c.kind)&&typeof c.path==='string'&&path.isAbsolute(c.path)&&path.normalize(c.path)===c.path,'Exact native package component required');ids.add(c.id);
  need(c.id===hash(c.role)&&(c.role.startsWith('artifacts/')?c.role==='artifacts/'+path.basename(c.path)&&path.dirname(c.path)===a.outputs.outputDirectory:c.path===a.outputs[c.role+'Output']),'Native component escaped original reserved output');
 }
 return frame;
}
async function seal(candidate,lock){
 lock.assertHeld();groupClosure(candidate);const result=await child('/usr/bin/python3',[path.join(__dirname,'package-output-native-custody.py'),'--capsule',candidate.allocation.capsule,'--allocation-sha256',candidate.original.value.allocationSha256,'seal']);need(result.frames.length===1,'One native package witness required');lock.assertHeld();return sealFrame(result.frames[0],candidate.allocation);
}
async function usable(candidate){
 if(candidate.current.value.state!=='built')return false;
 groupClosure(candidate);files.unchanged(path.join(candidate.allocation.capsule,'operation.json'),candidate.current.raw);
 const built=read(path.join(candidate.allocation.capsule,'built-package-receipt.json'));receipts.validateBuild(built.value,candidate.allocation.packageName,'mac');
 need(candidate.current.value.builtReceiptSha256===built.raw.sha256&&built.value.source===candidate.original.value.source&&built.value.directory===candidate.allocation.outputs.outputDirectory,'Completed package receipt changed');
 const held=await files.holdAssets(built.value.directory,built.value.assets.map(v=>v.name),(candidate.allocation.packageName==='host-app'?32:8)*1024**3);
 try{need(same(held.assets,built.value.assets),'Newest usable package bytes changed');held.assertUnchanged();files.unchanged(path.join(candidate.allocation.capsule,'built-package-receipt.json'),built.raw);files.unchanged(path.join(candidate.allocation.capsule,'operation.json'),candidate.current.raw);return true;}finally{held.close();}
}
async function retire(candidate,component,witness,lock,newest,selection){
 let before;const completionPath=path.join(candidate.allocation.capsule,'native-output-retirement',component.id,'complete.json'),completed=files.read(completionPath);
 const result=await child('/usr/bin/python3',[path.join(__dirname,'package-output-native-custody.py'),'--capsule',candidate.allocation.capsule,'--allocation-sha256',candidate.original.value.allocationSha256,'retire','--component',component.id],{ready:async frame=>{
  need(keys(frame,['state','componentId','witnessSha256','commitToken','historicalDescendantClosureVerified','readerPolicy'])&&frame.state==='ready'&&frame.componentId===component.id&&frame.witnessSha256===witness.witnessSha256&&UUID.test(frame.commitToken)&&frame.historicalDescendantClosureVerified===false&&frame.readerPolicy==='caller-held-output-lock-and-one-use-commit','Exact native package retirement request required');
  lock.assertHeld();groupClosure(candidate);files.unchanged(path.join(candidate.allocation.capsule,'operation.json'),candidate.current.raw);
  before=references.snapshot({allocation:candidate.allocation,component,operationRoot:path.dirname(candidate.allocation.capsule)});
  need(before.complete===true&&before.matches.length===0,'Selected/queued/delta/readers remain protected');
  if(candidate.current.value.state==='built'||selection)need(newest&&newest!==candidate&&await usable(newest),'Newer complete usable package changed');
  before=references.assertUnchanged(before);lock.assertHeld();
  return {commitToken:frame.commitToken,componentId:component.id,witnessSha256:witness.witnessSha256};
 }});
 lock.assertHeld();const reconciled=Boolean(completed)&&!result.committed&&result.frames.length===1;if(reconciled)files.unchanged(completionPath,completed);
 need(reconciled||result.committed&&result.frames.length===2,'Original native component retirement remains unresolved');const final=result.frames[reconciled?0:1];
 need(keys(final,['state','componentId','witnessSha256','allocationSha256','at','retirement','result','freeBeforeBytes','freeAfterBytes','journalEvents','lastJournalLineSha256','journalSha256','historicalDescendantClosureVerified'])&&final.state==='retired'&&final.componentId===component.id&&final.witnessSha256===witness.witnessSha256&&final.allocationSha256===candidate.original.value.allocationSha256&&Number.isFinite(final.at)&&final.at>0&&final.retirement===path.dirname(completionPath)&&Number.isSafeInteger(final.freeBeforeBytes)&&final.freeBeforeBytes>=0&&Number.isSafeInteger(final.freeAfterBytes)&&final.freeAfterBytes>=0&&Number.isSafeInteger(final.journalEvents)&&final.journalEvents>=4&&final.journalEvents<=1000000&&SHA.test(final.lastJournalLineSha256)&&SHA.test(final.journalSha256)&&keys(final.result,['path','state'])&&final.result.path===component.path&&['exact-original-file-retired','exact-original-tree-retired','original-custody-already-retired'].includes(final.result.state)&&final.historicalDescendantClosureVerified===false,'Native package retirement completion changed');
 return {componentId:component.id,disposition:reconciled?'reconciled-original-retirement':'retired',native:final,referenceSnapshotSha256:before?.sha256||null,...(before?.nativeObservationLoss?{nativeObservationLoss:before.nativeObservationLoss}:{})};
}
function cursorOrder(ids,lastId){
 need(Array.isArray(ids)&&ids.length<=MAX_CAPSULES&&ids.every(v=>UUID.test(v))&&new Set(ids).size===ids.length&&(lastId===null||UUID.test(lastId)),'Bounded original output cursor required');
 const sorted=ids.slice().sort(),next=lastId===null?0:sorted.findIndex(id=>id>lastId);
 const offset=next<0?0:next;return [...sorted.slice(offset),...sorted.slice(0,offset)].slice(0,MAX_VISITS);
}
// Scheduling hints never authorize retirement. Reserve half the bounded visit
// budget for pending expanded Apps; retain an independent fair sweep for every
// capsule, including unknown custody and interrupted/completed journals.
function visitSchedule(ids,lastId,pendingIds){
 const order=cursorOrder(ids,lastId),fair=order.slice(0,MAX_VISITS/2);
 need(Array.isArray(pendingIds)&&pendingIds.length<=MAX_CAPSULES&&pendingIds.every(id=>UUID.test(id)&&ids.includes(id))&&new Set(pendingIds).size===pendingIds.length,'Bounded original pending output hints required');
 const pending=cursorOrder(pendingIds,lastId).filter(id=>!fair.includes(id));
 const visited=[...fair,...pending.slice(0,MAX_VISITS-fair.length)];
 for(const id of order)if(visited.length<MAX_VISITS&&!visited.includes(id))visited.push(id);
 return {visited,lastId:fair.at(-1)||null};
}
function pendingExpandedApp(candidate,budget){
 // Inspect immutable witness metadata only, never old payload paths. Large or
 // changed evidence falls back to the normal fair sweep and all native guards.
 const role='artifacts/mac-arm64',componentId=hash(role),capsule=candidate.allocation.capsule;
 if(fs.existsSync(path.join(capsule,'native-output-retirement',componentId,'complete.json')))return false;
 const file=path.join(capsule,'native-output-custody.json');let fd;
 try{
  files.canonical(file);const s=fs.lstatSync(file,{bigint:true});
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n)&&s.size>0n&&s.size<=8388608n&&Number(s.size)<=budget.bytes,'Bounded original pending witness required');
  budget.bytes-=Number(s.size);fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const stamp=v=>[v.dev,v.ino,v.size,v.mode,v.uid,v.gid,v.nlink,v.mtimeNs,v.ctimeNs].map(String).join(':');
  need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(s),'Pending witness changed');
  const bytes=fs.readFileSync(fd);need(bytes.length===Number(s.size)&&stamp(fs.fstatSync(fd,{bigint:true}))===stamp(s)&&stamp(fs.lstatSync(file,{bigint:true}))===stamp(s),'Pending witness changed');
  const witness=JSON.parse(bytes);need(witness.kind==='aglit-normal-package-native-custody-v1'&&witness.version===1&&Array.isArray(witness.components)&&witness.components.length>0&&witness.components.length<=MAX_COMPONENTS,'Original pending witness required');
  return witness.components.some(v=>v.id===componentId&&v.role===role&&v.kind==='directory'&&v.path===path.join(candidate.allocation.outputs.outputDirectory,'mac-arm64'));
 }catch{return false;}finally{if(fd!==undefined)fs.closeSync(fd);}
}
// Persist a small actionable summary; full immutable source snapshots remain
// in-memory policy evidence and are never copied once per component.
function referenceDeferralSummary(snapshot){
 const grouped=new Map();for(const row of snapshot.unknownReaders){const family=typeof row.family==='string'?row.family:'unknown',key=family.slice(0,96);let group=grouped.get(key);if(!group){group={family:key,count:0,missingControlCount:0,sourceControls:[],omittedControls:0};grouped.set(key,group);}group.count++;if(typeof row.reason==='string'&&row.reason.startsWith('ENOENT:'))group.missingControlCount++;
  if(typeof row.controlPath==='string'&&path.isAbsolute(row.controlPath)&&/^[a-f0-9]{64}$/.test(row.controlSHA||'')){const c={path:row.controlPath.slice(0,768),sha256:row.controlSHA,...(row.controlPath.length>768?{pathTruncated:true}:{})};if(!group.sourceControls.some(v=>v.path===c.path&&v.sha256===c.sha256)){if(group.sourceControls.length<2)group.sourceControls.push(c);else group.omittedControls++;}}
 }
 const all=[...grouped.values()].sort((a,b)=>a.family<b.family?-1:a.family>b.family?1:0),families=all.slice(0,8);const result={referenceCount:snapshot.references.length,matchedReferenceCount:snapshot.matches.length,unknownReaderCount:snapshot.unknownReaders.length,families,omittedFamilies:Math.max(0,all.length-families.length)};
 // Bound durable diagnostic amplification even for hostile long path metadata.
 while(Buffer.byteLength(JSON.stringify(result))>8192){const g=[...families].reverse().find(v=>v.sourceControls.length);if(!g)break;g.sourceControls.pop();g.omittedControls++;}
 return result;
}
async function collect(capsule,allocationSha256,selected){
 const selection=collectionSelection(selected);
 need(process.platform==='darwin'&&SHA.test(allocationSha256),'Original native Mac collection required');const trigger=original(capsule,allocationSha256),operationRoot=path.dirname(capsule);files.directory(operationRoot,true);currentPoolRoot(trigger);
 const names=fs.readdirSync(operationRoot).sort();need(names.length<=MAX_CAPSULES&&names.every(n=>UUID.test(n)),'Bounded original package operation inventory required');
 const candidates=[],deferred=[],poolIds=[];let legacyOrOtherPool=0;
 for(const id of names){const p=path.join(operationRoot,id);try{const raw=files.read(path.join(p,'allocation.json'));if(!raw){legacyOrOtherPool++;continue;}const a=JSON.parse(raw.bytes);if(a.kind!=='aglit-normal-package-output-allocation-v1'||a.version!==1||a.artifactRoot!==trigger.allocation.artifactRoot||a.packageName!==trigger.allocation.packageName){legacyOrOtherPool++;continue;}poolIds.push(id);try{candidates.push(original(p));}catch{deferred.push({id,reason:'active-or-unknown-original-custody'});}}catch{legacyOrOtherPool++;}}
 candidates.sort((a,b)=>String(b.original.value.createdAt).localeCompare(String(a.original.value.createdAt)));
 const cursorPath=path.join(trigger.allocation.parent,'.collection-cursor-'+trigger.allocation.packageName+'.json');files.directory(trigger.allocation.parent,true);const cursorOriginal=selection?null:files.read(cursorPath);let lastId=null;
 if(cursorOriginal){const c=JSON.parse(cursorOriginal.bytes);need(keys(c,['kind','version','packageName','artifactRoot','operationRoot','lastId','visited','updatedAt'])&&c.kind==='aglit-normal-package-output-cursor-v1'&&c.version===1&&c.packageName===trigger.allocation.packageName&&c.artifactRoot===trigger.allocation.artifactRoot&&c.operationRoot===operationRoot&&UUID.test(c.lastId)&&Array.isArray(c.visited)&&c.visited.length<=MAX_VISITS&&c.visited.every(v=>UUID.test(v))&&Number.isFinite(Date.parse(c.updatedAt)),'Original package cursor changed');lastId=c.lastId;}
 const byId=new Map(candidates.map(v=>[v.allocation.id,v])),hintBudget={bytes:67108864},pendingIds=[];
 // Rotate hint discovery with the same fair position; immutable history cannot
 // keep every fresh expanded App behind an ever-growing archive-only backlog.
 const rotated=poolIds.slice().sort(),offset=lastId===null?0:rotated.findIndex(id=>id>lastId),ordered=[...rotated.slice(offset<0?0:offset),...rotated.slice(0,offset<0?0:offset)];
 if(!selection)for(const id of ordered){const candidate=byId.get(id);if(candidate&&sameRootEpoch(candidate.allocation,trigger.allocation)&&pendingExpandedApp(candidate,hintBudget))pendingIds.push(id);if(pendingIds.length>=MAX_VISITS||hintBudget.bytes===0)break;}
 const schedule=selection?{visited:[selection.operationId]}:visitSchedule(poolIds,lastId,pendingIds),visitIds=schedule.visited;
 const retainedUsable=[];
 for(const v of candidates){if(v.current.value.state!=='built'||!sameRootEpoch(v.allocation,trigger.allocation))continue;try{groupClosure(v);if(await usable(v)){retainedUsable.push(v);if(retainedUsable.length===2)break;}}catch{deferred.push({id:v.allocation.id,reason:'newest-usable-unconfirmed'});}}
 const newest=retainedUsable[0];
 if(selection){const candidate=byId.get(selection.operationId);need(candidate&&sameRootEpoch(candidate.allocation,trigger.allocation)&&newest&&!retainedUsable.includes(candidate)&&Date.parse(candidate.original.value.createdAt)<Date.parse(newest.original.value.createdAt),'Selected expanded app requires an older original package outside the newest two usable packages');}
 const logs=path.join(capsule,'collection-runs');try{files.exclusiveDirectory(logs);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(logs,true);}
 const runId=crypto.randomUUID(),recordPath=path.join(logs,runId+'.json'),rows=[];
 for(const id of visitIds){
  const candidate=byId.get(id);if(!candidate)continue;
  if(retainedUsable.includes(candidate)){rows.push({id:candidate.allocation.id,disposition:'preserved-newest-usable'});continue;}
  let lock;
  try{
   lock=use.lock(candidate.allocation.capsule);const absence=observePayloadAbsence(candidate,trigger,lock);if(absence){rows.push({id:candidate.allocation.id,...absence});continue;}
   need(sameRootEpoch(candidate.allocation,trigger.allocation),'Original package output belongs to another root epoch');
   if(candidate.current.value.state==='built'&&!newest){deferred.push({id:candidate.allocation.id,reason:'no-newer-usable-package'});continue;}
   need(fs.existsSync(path.join(candidate.allocation.capsule,'native-output-custody.json')),'Original immediate output witness unavailable');
   const witness=await seal(candidate,lock);
   const components=selection?witness.components.filter(value=>value.role==='artifacts/mac-arm64'&&value.kind==='directory'):witness.components;
   if(selection)need(components.length===1,'Exact original expanded-app component unavailable');
   for(const component of components){
    try{const snapshot=references.snapshot({allocation:candidate.allocation,component,operationRoot});if(!snapshot.complete||snapshot.matches.length){rows.push({id:candidate.allocation.id,componentId:component.id,disposition:'preserved-references-or-adoption',referenceSnapshotSha256:snapshot.sha256,referenceDeferral:referenceDeferralSummary(snapshot)});continue;}
     rows.push({id:candidate.allocation.id,...await retire(candidate,component,witness,lock,newest,selection)});
    }catch(error){rows.push({id:candidate.allocation.id,componentId:component.id,disposition:'deferred-original-custody-or-reference-change',...(error.custodyDeferral?{custodyDeferral:error.custodyDeferral}:{})});}
   }
  }catch(error){deferred.push({id:candidate.allocation.id,reason:error.message==='Original immediate output witness unavailable'?'original-immediate-output-witness-unavailable':'native-custody-or-admission-unavailable',...(error.custodyDeferral?{custodyDeferral:error.custodyDeferral}:{})});}finally{if(lock)try{lock.close();}catch{deferred.push({id:candidate.allocation.id,reason:'original-admission-close-unconfirmed'});}}
 }
 const result={kind:'aglit-normal-package-output-collection-v1',version:1,id:runId,triggerId:trigger.allocation.id,newestUsableId:newest?.allocation.id||null,retainedUsableIds:retainedUsable.map(v=>v.allocation.id),...(selection?{selection}:{}),rows,deferred,visited:visitIds,legacyOrOtherPoolMetadata:legacyOrOtherPool,metadataEntries:names.length,nativeDescendantClosureVerified:false,finishedAt:new Date().toISOString()};files.exclusive(recordPath,json(result));
 if(!selection&&visitIds.length)files.replace(cursorPath,json({kind:'aglit-normal-package-output-cursor-v1',version:1,packageName:trigger.allocation.packageName,artifactRoot:trigger.allocation.artifactRoot,operationRoot,lastId:schedule.lastId,visited:visitIds,updatedAt:new Date().toISOString()}),cursorOriginal);
 return {disposition:rows.some(v=>v.disposition==='retired')?'retired':'preserved',evidence:recordPath};
}
async function afterBuild(capsule){
 if(process.platform!=='darwin')return {disposition:'preserved'};
 const candidate=original(capsule),env={...process.env};for(const name of ['AGLIT_PACKAGE_OUTPUT_OPERATION','AGLIT_PACKAGE_OUTPUT_EXECUTION_NONCE','AGLIT_PACKAGE_OUTPUT_GROUP','AGLIT_PACKAGE_BUILD_RESERVATION'])delete env[name];
 const canonicalGlobal=path.join(candidate.allocation.home,'.aglit-ai/deploy/aglit-ai/.deploy-locks');
 if((env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT||canonicalGlobal)!==canonicalGlobal)for(const name of ['AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH'])delete env[name];
 env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT=canonicalGlobal;
 const invocations=path.join(capsule,'collection-invocations');try{files.exclusiveDirectory(invocations);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(invocations,true);}
 const id=crypto.randomUUID(),invocation=path.join(invocations,id);files.exclusiveDirectory(invocation);
 files.exclusive(path.join(invocation,'original.json'),json({kind:'aglit-normal-package-collection-invocation-v1',version:1,id,operationId:candidate.allocation.id,allocationSha256:candidate.original.value.allocationSha256,terminalOperationSha256:candidate.current.raw.sha256,owner:lifecycle.occurrence(process.pid),createdAt:new Date().toISOString()}));
 let lock,immediateWitnessSha256=null,sealDeferred=false,sealDeferral=null;
 try{lock=use.lock(capsule);const witness=await seal(candidate,lock);immediateWitnessSha256=witness.witnessSha256;}catch(error){sealDeferred=true;sealDeferral=error?.custodyDeferral||{code:'parent-seal-validation',diagnosticSha256:hash(String(error?.message||'Unknown native seal deferral'))};}finally{if(lock)try{lock.close();}catch{sealDeferred=true;}}
 files.exclusive(path.join(invocation,'immediate-seal.json'),json({operationId:candidate.allocation.id,immediateWitnessSha256,sealDeferred,...(sealDeferral?{sealDeferral}:{}),observedAt:new Date().toISOString()}));
 const args=[path.join(__dirname,'with-heavy-deploy-lease.js'),'--label','package-output-retention','--wait-ms','0','--disk-mode','maintenance','--',process.execPath,__filename,'--inside',capsule,candidate.original.value.allocationSha256];
 try{const result=await child(process.execPath,args,{env,allowWrapperProse:true});need(result.frames.length===1&&keys(result.frames[0],['disposition','evidence'])&&['retired','preserved'].includes(result.frames[0].disposition)&&typeof result.frames[0].evidence==='string'&&path.dirname(result.frames[0].evidence)===path.join(capsule,'collection-runs')&&UUID.test(path.basename(result.frames[0].evidence,'.json'))&&result.frames[0].evidence.endsWith('.json'),'Original maintenance collector result unavailable');files.exclusive(path.join(invocation,'closed.json'),json({kind:'aglit-normal-package-collection-invocation-closed-v1',id,operationId:candidate.allocation.id,result:result.frames[0],nativeChildClose:{pid:result.pid,status:result.status,signal:result.signal},closedAt:new Date().toISOString()}));return result.frames[0];}
 catch{files.exclusive(path.join(invocation,'deferred.json'),json({kind:'aglit-normal-package-collection-invocation-deferred-v1',id,operationId:candidate.allocation.id,reason:'original-maintenance-close-or-capacity-unavailable',recordedAt:new Date().toISOString()}));return {disposition:'preserved',evidence:path.join(invocation,'deferred.json')};}
}
if(require.main===module){let args;try{args=collectionArguments(process.argv.slice(2));}catch{console.error('Original package-output collection arguments required');process.exitCode=2;}if(args)collect(args.capsule,args.allocationSha256,args.selection).then(value=>console.log(json(value).trim())).catch(()=>{console.error('Package outputs preserved; original maintenance custody/reference admission deferred.');process.exitCode=1;});}
module.exports={afterBuild,collect,original,groupClosure,sealFrame,cursorOrder,visitSchedule,collectionSelection,collectionArguments};
