'use strict';
// One original guest reboot witness. Native exit and publication remain unknown.
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const c=require('../../../scripts/deploy/agle-desktop-reboot-case.json');
const keys=(v,w)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===w.split(',').sort().join(',');
const need=value=>{if(!value)throw Error('Exact original desktop reboot witness required');};
function witness(config,state,original){
 need(process.platform==='darwin'&&config.stateDirectory==='/Users/admin/.aglit-ai/package-cd/state'&&state.sha===c.source&&state.failureCommandClosed===false);
 need(original&&Buffer.isBuffer(original.bytes)&&files.hash(original.bytes)===original.sha256&&same(JSON.parse(original.bytes),state));
 require('./package-cd-native-identity.cjs').assertOriginalAglePipelineIdentity();
 const root=path.join(config.stateDirectory,'package-dispatch/reconciliations',c.attemptId+'-reboot-v1');
 files.directory(root,true);
 const receiptFile=path.join(root,'receipt.json'),intentFile=path.join(root,'intent.json'),completeFile=path.join(root,'complete.json');
 const held=files.read(receiptFile),intentHeld=files.read(intentFile),completeHeld=files.read(completeFile);need(held&&intentHeld&&completeHeld);
 const r=JSON.parse(held.bytes),intent=JSON.parse(intentHeld.bytes),complete=JSON.parse(completeHeld.bytes);
 need(keys(r,'kind,attemptId,source,owner,target,boot,stateSha256,projectedStateSha256,intentSha256,workerExitCode,workerExitSignal,guest,assignment,inspectedAt')&&
  r.kind==='aglit-original-desktop-reboot-closure-v1'&&r.attemptId===c.attemptId&&r.source===c.source&&r.owner===c.owner&&r.target===c.target&&r.boot===c.boot&&r.stateSha256===c.stateSha256&&r.intentSha256===intentHeld.sha256&&r.workerExitCode===null&&r.workerExitSignal===null&&Number.isFinite(Date.parse(r.inspectedAt))&&Date.parse(r.inspectedAt)<=Date.now());
 need(keys(intent,'kind,binding,originalStateBase64,projectedStateBase64')&&intent.kind==='aglit-original-desktop-reboot-intent-v1');
 const decode=value=>{need(typeof value==='string'&&value.length<=131072);const b=Buffer.from(value,'base64');need(b.toString('base64')===value);return b;};
 const oldBytes=decode(intent.originalStateBase64),projectedBytes=decode(intent.projectedStateBase64),old=JSON.parse(oldBytes),projected=JSON.parse(projectedBytes);
 need(files.hash(oldBytes)===c.stateSha256&&files.hash(projectedBytes)===r.projectedStateSha256&&old.id===c.target&&old.package==='packages/desktop-app'&&old.sha===c.source&&old.phase==='building'&&old.stage==='build'&&old.failureCommandClosed===false&&!old.failedAt&&same(old.completedStages,[])&&same(projected,{...old,phase:'attention',error:c.error,failedAt:c.boundary}));
 const withoutGates=value=>Object.fromEntries(Object.entries(value).filter(([key])=>key!=='gateObservations'));
 need(same(withoutGates(state),withoutGates(projected)));
 const b=intent.binding,a=b?.attempt,o=b?.owner;
 need(keys(b,'attempt,owner,events,configSha256,stateSha256,projectedStateSha256,nativeControls,toolSource,assignment')&&b.configSha256===c.configSha256&&b.stateSha256===c.stateSha256&&b.projectedStateSha256===r.projectedStateSha256&&/^[a-f0-9]{40}$/.test(b.toolSource)&&
  a?.id===c.attemptId&&a.owner===c.owner&&a.status==='running'&&a.observation_id===c.observation&&a.source_commit===c.source&&a.requested_source===c.source&&a.created_at===c.createdAt&&a.coordinator_pid===c.coordinator&&a.worker_pid===c.worker&&a.coordinator_birth===c.coordinatorBirth&&a.worker_birth===c.workerBirth&&a.finished_at===null&&a.exit_code===null&&a.exit_signal===null&&o?.owner===c.owner&&o.active_id===c.attemptId&&o.observed_id===c.observation&&o.pending_id===null);
 const expected=[[66535,'worker-scheduled',c.createdAt],[66541,'worker-admitted','2026-10-26T04:53:12.659Z'],[66546,'target-source-admitted:desktop-mac','2026-10-26T04:53:17.891Z'],[66547,'source-admitted','2026-10-26T04:53:17.893Z']].map(([id,kind,at])=>({id,owner:c.owner,attempt_id:c.attemptId,kind,source_commit:c.source,at}));
 need(same(b.events,expected)&&same(b.nativeControls,{controls:c.controls,selectorSha256:c.selectorSha256,packageSelectionUnchanged:true,signingOutcomeKnown:false,publicationSucceeded:false,artifactCollectionAuthorized:false}));
 const assigned=r.assignment;
 need(keys(assigned,'kind,deviceId,physicalHost,vmName,guestDns,enrollmentFingerprint,registrySha256,pipelineConfigSha256,guestExecutionOnly,hostProcessClosureClaim')&&assigned.kind==='aglit-original-guest-assignment-v1'&&assigned.deviceId==='6274c588cc041450'&&assigned.physicalHost==='allens-macbook-pro.tailnet.ts.net'&&assigned.vmName==='dev-base'&&assigned.guestDns==='agle.tailnet.ts.net'&&assigned.enrollmentFingerprint==='f4dc9512bdf3073587e6a932e27072316910847aff34c672cd60f075add023e2'&&/^[a-f0-9]{64}$/.test(assigned.registrySha256)&&assigned.pipelineConfigSha256===c.pipelineConfigSha256&&assigned.guestExecutionOnly===true&&assigned.hostProcessClosureClaim===false&&same(b.assignment,assigned));
 need(keys(r.guest,'bootSeconds,bootSha256,originalProcessesAbsent,processIds,guestExecutionOnly,hostProcessClosureClaim')&&r.guest.bootSeconds===c.boot&&/^[a-f0-9]{64}$/.test(r.guest.bootSha256)&&r.guest.originalProcessesAbsent===true&&same(r.guest.processIds,c.processIds)&&r.guest.guestExecutionOnly===true&&r.guest.hostProcessClosureClaim===false);
 need(keys(complete,'kind,receiptSha256,projectedStateSha256')&&complete.kind==='aglit-original-desktop-reboot-complete-v1'&&complete.receiptSha256===held.sha256&&complete.projectedStateSha256===r.projectedStateSha256);
 const verify=previous=>{
  files.unchanged(receiptFile,held);files.unchanged(intentFile,intentHeld);files.unchanged(completeFile,completeHeld);
  need(previous.id===c.attemptId&&previous.owner===c.owner&&previous.observation_id===c.observation&&previous.worker_pid===c.worker&&previous.worker_birth===c.workerBirth&&previous.coordinator_pid===c.coordinator&&previous.coordinator_birth===c.coordinatorBirth&&previous.status==='closed'&&previous.created_at===c.createdAt&&previous.finished_at===c.boundary&&previous.exit_code===null&&previous.exit_signal===null&&previous.source_commit===c.source&&previous.requested_source===c.source&&previous.native_command_closure_sha256===held.sha256);
 };
 return {verify,receiptSha256:held.sha256,originalEvents:expected,originalAttempt:a};
}
function readDesktopRebootClosure(config,target,state,original){
 if(process.platform!=='darwin'||target.id!==c.target||target.package!=='packages/desktop-app'||state.sha!==c.source||state.failureCommandClosed!==false)return undefined;
 if(!files.read(path.join(config.stateDirectory,'package-dispatch/reconciliations',c.attemptId+'-reboot-v1/receipt.json')))return undefined;
 const proof=witness(config,state,original);
 return previous=>{proof.verify(previous);need(/^[a-f0-9]{40}$/.test(previous.successor_source||'')&&previous.successor_source!==c.source);};
}
function inspectClosedDesktopRebootAttempt(config,previous,events){
 if(previous.id!==c.attemptId)return undefined;
 // node:sqlite returns null-prototype rows; compare their own stored fields.
 previous={...previous};if(Array.isArray(events))events=events.map(event=>({...event}));
 const intent=files.read(path.join(config.stateDirectory,'package-dispatch/reconciliations',c.attemptId+'-reboot-v1/intent.json'));need(intent);
 const data=JSON.parse(intent.bytes),bytes=Buffer.from(data.projectedStateBase64||'','base64'),state=JSON.parse(bytes);
 const proof=witness(config,state,{bytes,sha256:files.hash(bytes)});
 need(Array.isArray(events)&&events.length===proof.originalEvents.length+1&&same(events.slice(0,-1),proof.originalEvents));
 const event=events.at(-1);need(keys(event,'id,owner,attempt_id,kind,source_commit,at')&&Number.isSafeInteger(event.id)&&event.id>proof.originalEvents.at(-1).id&&event.owner===c.owner&&event.attempt_id===c.attemptId&&event.source_commit===c.source&&event.kind==='worker-native-reconciled:'+proof.receiptSha256&&Number.isFinite(Date.parse(event.at))&&Date.parse(event.at)>=Date.parse(c.boundary)&&Date.parse(event.at)<=Date.now());
 need(same(previous,{...proof.originalAttempt,status:'closed',finished_at:c.boundary}));
 const qualified={...previous,native_command_closure_sha256:proof.receiptSha256};proof.verify(qualified);
 return Object.freeze({receiptSha256:proof.receiptSha256,assertUnchanged:()=>proof.verify(qualified)});
}
module.exports={readDesktopRebootClosure,inspectClosedDesktopRebootAttempt};
