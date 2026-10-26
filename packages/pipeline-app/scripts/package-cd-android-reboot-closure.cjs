'use strict';
// One authenticated original-guest reboot receipt, only for NEW-source
// successors. It does not turn an unobserved native exit into exit0/exit1.
const path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const c=require('../../../scripts/deploy/agle-android-reboot-case.json');
const keys=(v,w)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===w.split(',').sort().join(',');
const requireBound=value=>{if(!value)throw Error('Exact original Android reboot closure required');};
function readAndroidRebootWitness(config,target,state,original){
 if(process.platform!=='darwin'||target.id!==c.target||target.package!=='packages/mobile-app'||state.sha!==c.source||state.failureCommandClosed!==false)return undefined;
 requireBound(original&&Buffer.isBuffer(original.bytes)&&files.hash(original.bytes)===original.sha256&&same(JSON.parse(original.bytes),state));
 require('./package-cd-native-identity.cjs').assertOriginalAglePipelineIdentity();
 const root=path.join(config.stateDirectory,'package-dispatch','reconciliations',c.attemptId+'-reboot-v1');
 const receiptFile=path.join(root,'receipt.json'),held=files.read(receiptFile);
 if(!held)return undefined;
 files.directory(root,true);
 const intentFile=path.join(root,'intent.json'),intentHeld=files.read(intentFile),completeFile=path.join(root,'complete.json'),completeHeld=files.read(completeFile);
 requireBound(intentHeld&&completeHeld);
 const r=JSON.parse(held.bytes),intent=JSON.parse(intentHeld.bytes),complete=JSON.parse(completeHeld.bytes);
 requireBound(keys(r,'kind,attemptId,source,owner,target,boot,stateSha256,projectedStateSha256,intentSha256,workerExitCode,workerExitSignal,publicationProof,guest,assignment,inspectedAt')&&
  r.kind==='aglit-original-android-reboot-closure-v1'&&r.attemptId===c.attemptId&&r.source===c.source&&r.owner===c.owner&&r.target===c.target&&r.boot===c.boot&&
  r.stateSha256===c.stateSha256&&r.intentSha256===intentHeld.sha256&&r.workerExitCode===null&&r.workerExitSignal===null&&
  Number.isFinite(Date.parse(r.inspectedAt))&&Date.parse(r.inspectedAt)<=Date.now());
 requireBound(keys(intent,'kind,binding,originalStateBase64,projectedStateBase64')&&intent.kind==='aglit-original-android-reboot-intent-v1');
 const decode=value=>{requireBound(typeof value==='string'&&value.length<=32768);const b=Buffer.from(value,'base64');requireBound(b.toString('base64')===value);return b;};
 const oldBytes=decode(intent.originalStateBase64),projectedBytes=decode(intent.projectedStateBase64),old=JSON.parse(oldBytes),projected=JSON.parse(projectedBytes);
 requireBound(files.hash(oldBytes)===c.stateSha256&&files.hash(projectedBytes)===r.projectedStateSha256&&
  old.phase==='deploying'&&old.stage==='internal'&&old.failureCommandClosed===false&&!old.failedAt&&
  same(projected,{...old,phase:'attention',error:c.error,failedAt:c.boundary}));
 const withoutGates=v=>Object.fromEntries(Object.entries(v).filter(([k])=>k!=='gateObservations'));
 requireBound(same(withoutGates(state),withoutGates(projected)));
 const b=intent.binding,a=b?.attempt,o=b?.owner;
 requireBound(keys(b,'attempt,owner,events,configSha256,stateSha256,projectedStateSha256,artifact,toolSource,assignment')&&
  b.configSha256===c.configSha256&&b.stateSha256===c.stateSha256&&b.projectedStateSha256===r.projectedStateSha256&&/^[a-f0-9]{40}$/.test(b.toolSource)&&
  a?.id===c.attemptId&&a.owner===c.owner&&a.status==='running'&&a.source_commit===c.source&&a.requested_source===c.source&&a.observation_id===c.observation&&
  a.created_at===c.createdAt&&a.worker_pid===c.worker&&a.coordinator_pid===c.coordinator&&a.worker_birth===c.birth&&a.coordinator_birth===c.birth&&
  a.finished_at===null&&a.exit_code===null&&a.exit_signal===null&&o?.owner===c.owner&&o.active_id===c.attemptId&&o.observed_id===c.observation&&o.pending_id===null&&
  b.artifact?.path===c.artifact&&b.artifact.sha256===c.artifactSha256&&Number.isSafeInteger(b.artifact.bytes)&&b.artifact.bytes>0);
 const expected=[['worker-scheduled',c.createdAt],['worker-admitted','2026-10-26T08:24:04.094Z'],['target-source-admitted:mobile-android','2026-10-26T08:24:09.809Z'],['source-admitted','2026-10-26T08:24:09.812Z']];
 requireBound(Array.isArray(b.events)&&b.events.length===4&&b.events.every((e,i)=>same(e,{id:66583+i,owner:c.owner,attempt_id:c.attemptId,kind:expected[i][0],source_commit:c.source,at:expected[i][1]})));
 const assigned=r.assignment;
 requireBound(keys(assigned,'kind,deviceId,physicalHost,vmName,guestDns,enrollmentFingerprint,registrySha256,pipelineConfigSha256,guestExecutionOnly,hostProcessClosureClaim')&&
  assigned.kind==='aglit-original-guest-assignment-v1'&&assigned.deviceId==='6274c588cc041450'&&assigned.physicalHost==='allens-macbook-pro.tailnet.ts.net'&&
  assigned.vmName==='dev-base'&&assigned.guestDns==='agle.tailnet.ts.net'&&assigned.enrollmentFingerprint==='f4dc9512bdf3073587e6a932e27072316910847aff34c672cd60f075add023e2'&&
  /^[a-f0-9]{64}$/.test(assigned.registrySha256)&&assigned.pipelineConfigSha256===c.pipelineConfigSha256&&assigned.guestExecutionOnly===true&&assigned.hostProcessClosureClaim===false&&same(b.assignment,assigned));
 requireBound(keys(r.guest,'bootSeconds,bootSha256,originalProcessesAbsent')&&r.guest.bootSeconds===c.boot&&r.guest.originalProcessesAbsent===true&&/^[a-f0-9]{64}$/.test(r.guest.bootSha256));
 const p=r.publicationProof;
 requireBound(keys(p,'kind,source,edit,artifactSha256,versionCode,originalEditExpired,artifactNotCommitted,inspectionEditDeleted,checkedAt,observations')&&
  p.kind==='aglit-original-android-reboot-publication-v1'&&p.source===c.source&&p.edit===c.edit&&p.artifactSha256===c.artifactSha256&&p.versionCode===c.versionCode&&
  p.originalEditExpired===true&&p.artifactNotCommitted===true&&p.inspectionEditDeleted===true&&Number.isFinite(Date.parse(p.checkedAt))&&
  Date.parse(p.checkedAt)<=Date.parse(r.inspectedAt)&&Date.parse(r.inspectedAt)-Date.parse(p.checkedAt)<=30000&&
  Array.isArray(p.observations)&&p.observations.length===7&&p.observations.every(x=>keys(x,'route,method,status,sha256')&&/^[a-f0-9]{64}$/.test(x.sha256)));
 const routes=p.observations,inspectionRoute=routes[4].route.slice(0,-8);
 requireBound(/^\/[0-9]{1,32}$/.test(inspectionRoute)&&inspectionRoute!=='/'+c.edit&&
  routes.slice(0,3).every((x,i)=>x.route==='/'+c.edit+['','/bundles','/tracks/internal'][i]&&x.method==='GET'&&x.status===400)&&
  inspectionRoute&&routes[3].method==='POST'&&routes[3].status===200&&routes[3].route===''&&
  routes[4].route.endsWith('/bundles')&&routes[4].method==='GET'&&routes[4].status===200&&
  routes[5].route===routes[4].route.slice(0,-8)+'/tracks'&&routes[5].method==='GET'&&routes[5].status===200&&
  routes[6].route===routes[4].route.slice(0,-8)&&routes[6].method==='DELETE'&&routes[6].status===204);
 requireBound(keys(complete,'kind,receiptSha256,projectedStateSha256')&&complete.kind==='aglit-original-android-reboot-complete-v1'&&complete.receiptSha256===held.sha256&&complete.projectedStateSha256===r.projectedStateSha256);
 const verify=previous=>{
  files.unchanged(receiptFile,held);files.unchanged(intentFile,intentHeld);files.unchanged(completeFile,completeHeld);
  requireBound(previous.id===c.attemptId&&previous.owner===c.owner&&previous.worker_pid===c.worker&&previous.worker_birth===c.birth&&previous.status==='closed'&&
   previous.created_at===c.createdAt&&previous.finished_at===c.boundary&&previous.exit_code===null&&previous.exit_signal===null&&previous.source_commit===c.source&&
   previous.native_command_closure_sha256===held.sha256);
 };
 return {verify,receiptSha256:held.sha256,originalEvents:b.events,originalAttempt:a};
}
function readAndroidRebootClosure(config,target,state,original){
 const proof=readAndroidRebootWitness(config,target,state,original);
 if(!proof)return undefined;
 return previous=>{proof.verify(previous);requireBound(/^[a-f0-9]{40}$/.test(previous.successor_source||'')&&previous.successor_source!==c.source);};
}
function inspectClosedAndroidRebootAttempt(config,previous,events){
 if(previous.id!==c.attemptId)return undefined;
 // node:sqlite returns null-prototype rows; compare their own stored fields.
 previous={...previous};if(Array.isArray(events))events=events.map(event=>({...event}));
 const intent=files.read(path.join(config.stateDirectory,'package-dispatch/reconciliations',c.attemptId+'-reboot-v1/intent.json'));requireBound(intent);
 const data=JSON.parse(intent.bytes),bytes=Buffer.from(data.projectedStateBase64||'','base64'),state=JSON.parse(bytes);
 const proof=readAndroidRebootWitness(config,{id:c.target,package:'packages/mobile-app'},state,{bytes,sha256:files.hash(bytes)});requireBound(proof);
 requireBound(Array.isArray(events)&&events.length===proof.originalEvents.length+1&&same(events.slice(0,-1),proof.originalEvents));
 const event=events.at(-1);requireBound(keys(event,'id,owner,attempt_id,kind,source_commit,at')&&Number.isSafeInteger(event.id)&&event.id>proof.originalEvents.at(-1).id&&event.owner===c.owner&&event.attempt_id===c.attemptId&&event.source_commit===c.source&&event.kind==='worker-native-reconciled:'+proof.receiptSha256&&Number.isFinite(Date.parse(event.at))&&Date.parse(event.at)>=Date.parse(c.boundary)&&Date.parse(event.at)<=Date.now());
 requireBound(same(previous,{...proof.originalAttempt,status:'closed',finished_at:c.boundary}));
 const qualified={...previous,native_command_closure_sha256:proof.receiptSha256};proof.verify(qualified);
 return Object.freeze({receiptSha256:proof.receiptSha256,assertUnchanged:()=>proof.verify(qualified)});
}
module.exports={readAndroidRebootClosure,inspectClosedAndroidRebootAttempt};
