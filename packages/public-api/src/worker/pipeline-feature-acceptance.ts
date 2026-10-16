import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject, idPattern, type PipelineJob } from './pipeline-contract';
import { pipelineTargets } from './pipeline-targets';
import registry from '../../../pipeline/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';

export const featureNames = ['identity','sdk','audited-terminal','file-search','native-control','delegation','aide-hello','aide-work','proxy','browser-thumbnails','terminal-lifecycle','recent-chats','chat-ui'] as const;
export const featureSteps = ['terminal-open','terminal-view','search-paths','search-content','search-unknown','terminal-close'] as const;
type PublicAcceptance = components['schemas']['PipelineFeatureAcceptance'];
export type Acceptance = PublicAcceptance & { lease: string|null; leaseExpiresAt: number };
type Gate = Acceptance['gates'][typeof featureNames[number]];
export type FeatureRecord = {
  executionId:string; toolName:string; action:string; agentId:string; sessionId:string;
  state:'absent'|'pending'|'completed'|'failed'; approvalPending:boolean; output:string;
  exitCode:number|null; resultSuccess:boolean; matchCount:number; unknownRejected:boolean; toolReason:string;
};
export type FeatureObservation = {
  checkedAt:number; deviceId:string; physicalHost:string; sourceCommit:string; generationId:string;
  deviceFingerprint:string; packageSha256:string|null;
  sdkState:'ready'|'blocked'|'unknown'; sdkReason:string;
  scopeState:'ready'|'missing'|'paused'; agentId:string|null; taskId:string|null; sessionId:string|null;
  records:FeatureRecord[];
};
function gate(state:Gate['state']='pending',reason:Gate['reason']='not-run',checkedAt=0,executionIds:string[]=[],output='',exitCode:number|null=null):Gate {
  return {state,reason,checkedAt,executionIds,output,exitCode};
}
export function createAcceptance(job:PipelineJob,deviceId:string,release:PipelineJob,now=Date.now()):Acceptance {
  const target=pipelineTargets().flatMap(t=>t.devices).find(d=>d.deviceId===deviceId);
  const result=job.results?.[deviceId];
  const device=normalizeManagedDeviceRegistry(registry).find(d=>d.deviceId===deviceId&&d.rolloutEnabled);
  if(release.buildMode==='managed-runtime'||!['canary','promote'].includes(job.action)||job.state!=='succeeded'||job.deploymentTarget==='host-controller'||!job.deviceIds.includes(deviceId)||!target?.host||!device?.deviceIdentity?.publicKeyFingerprint||!job.sha||!job.releaseId||release.id!==job.releaseId||release.sha!==job.sha||release.state!=='succeeded'||!release.build?.receiptDigest||!result?.activeGenerationId||!result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===job.sha))throw Error('Successful original-device deployment required');
  const gates=Object.fromEntries(featureNames.map(name=>[name,gate()] )) as Acceptance['gates'];
  gates['native-control']=gate('pending','visual-review-required');
  gates.delegation=gate('pending','feature-check-required');
  gates['aide-work']=gate('pending','independent-review-required');
  gates.proxy=gate('pending','configured-proxy-required');
  return {kind:'aglit-pipeline-feature-acceptance-v1',revision:0,deploymentId:job.id,releaseId:release.id,deviceId,physicalHost:target.host,sourceCommit:job.sha,releaseReceiptDigest:release.build.receiptDigest,generationId:result.activeGenerationId,createdAt:now,updatedAt:now,deviceFingerprint:device!.deviceIdentity!.publicKeyFingerprint!,packageSha256:null,scope:null,buildMode:release.buildMode==='managed-shell'?'managed-shell':'native',ownershipHeld:false,workerActive:false,requested:false,lease:null,leaseExpiresAt:0,
    steps:Object.fromEntries(featureSteps.map(step=>[step,{executionId:crypto.randomUUID(),phase:'prepared',attemptedAt:0}])) as Acceptance['steps'],gates};
}
export function acceptanceProjection(value:Acceptance):PublicAcceptance {
  const {lease,leaseExpiresAt,...result}=value;return result;
}
export function parseVerifyFeatures(value:unknown):{action:'verify-features';requestId:string;deploymentId:string;deviceId:string;expectedRevision:number} {
  strictObject(value,['action','requestId','deploymentId','deviceId','expectedRevision']);
  if(Object.keys(value).length!==5||value.action!=='verify-features'||typeof value.requestId!=='string'||!idPattern.test(value.requestId)||typeof value.deploymentId!=='string'||!idPattern.test(value.deploymentId)||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||!Number.isSafeInteger(value.expectedRevision)||Number(value.expectedRevision)<0)throw Error('Closed feature verification request required');
  return value as ReturnType<typeof parseVerifyFeatures>;
}
export function parseFeatureObservation(value:unknown):FeatureObservation {
  strictObject(value,['checkedAt','deviceId','physicalHost','sourceCommit','generationId','deviceFingerprint','packageSha256','sdkState','sdkReason','scopeState','agentId','taskId','sessionId','records']);
  if(Object.keys(value).length!==14||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||typeof value.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(value.physicalHost)||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||typeof value.generationId!=='string'||!idPattern.test(value.generationId)||typeof value.deviceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.deviceFingerprint)||value.packageSha256!==null&&(typeof value.packageSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.packageSha256))||!['ready','blocked','unknown'].includes(String(value.sdkState))||typeof value.sdkReason!=='string'||value.sdkReason.length>100||!['ready','missing','paused'].includes(String(value.scopeState))||['agentId','taskId','sessionId'].some(k=>value[k]!==null&&(typeof value[k]!=='string'||!idPattern.test(value[k] as string)))||!Array.isArray(value.records)||value.records.length>featureSteps.length)throw Error('Bounded original-guest feature observation required');
  if(value.scopeState==='ready'&&['agentId','taskId','sessionId'].some(k=>!value[k]))throw Error('Canonical original task/chat binding required');
  for(const r of value.records){
    strictObject(r,['executionId','toolName','action','agentId','sessionId','state','approvalPending','output','exitCode','resultSuccess','matchCount','unknownRejected','toolReason']);
    if(Object.keys(r).length!==13||typeof r.executionId!=='string'||!idPattern.test(r.executionId)||['toolName','action','agentId','sessionId'].some(k=>typeof r[k]!=='string'||!idPattern.test(r[k] as string))||!['absent','pending','completed','failed'].includes(String(r.state))||['approvalPending','resultSuccess','unknownRejected'].some(k=>typeof r[k]!=='boolean')||typeof r.output!=='string'||r.output.length>4096||r.exitCode!==null&&!Number.isSafeInteger(r.exitCode)||!Number.isSafeInteger(r.matchCount)||Number(r.matchCount)<0||Number(r.matchCount)>200||typeof r.toolReason!=='string'||r.toolReason.length>200)throw Error('Closed audited execution observation required');
  }
  if(new Set(value.records.map(r=>r.executionId)).size!==value.records.length)throw Error('Duplicate audited execution');
  return value as FeatureObservation;
}
export function applyFeatureObservation(current:Acceptance,raw:unknown,now=Date.now()):Acceptance {
  const o=parseFeatureObservation(raw),next=structuredClone(current);
  if(o.deviceFingerprint!==current.deviceFingerprint||current.packageSha256!==null&&o.packageSha256!==current.packageSha256||o.deviceId!==current.deviceId||o.physicalHost!==current.physicalHost||o.sourceCommit!==current.sourceCommit||o.generationId!==current.generationId||o.checkedAt<current.createdAt)throw Error('Feature evidence is from another deployed identity/source');
  if(!o.packageSha256)throw Error('Exact admitted original release package binding required');
  next.packageSha256=o.packageSha256;
  if(current.scope&&(o.agentId!==current.scope.agentId||o.taskId!==current.scope.taskId||o.sessionId!==current.scope.sessionId))throw Error('Original canonical acceptance task/chat changed');
  if(o.scopeState==='ready')next.scope={agentId:o.agentId!,taskId:o.taskId!,sessionId:o.sessionId!};
  next.gates.identity=gate('verified','none',o.checkedAt);
  next.gates.sdk=gate(o.sdkState==='ready'?'verified':'blocked',o.sdkState==='ready'?'none':'sdk-unavailable',o.checkedAt);
  const scopeReason=o.scopeState==='paused'?'scope-paused':'scope-unavailable';
  for(const name of ['audited-terminal','file-search'] as const)next.gates[name]=gate('blocked',scopeReason,o.checkedAt);
  if(o.scopeState==='ready'){
    const records=new Map(o.records.map(r=>[r.executionId,r]));
    for(const r of o.records){
      const step=featureSteps.find(s=>current.steps[s].executionId===r.executionId);
      if(!step||r.agentId!==o.agentId||r.sessionId!==o.sessionId||r.toolName!==(step.startsWith('terminal')?'p1_terminal':'p1_file')||r.action!==({'terminal-open':'open','terminal-view':'view','terminal-close':'close','search-paths':'search_paths','search-content':'search_content','search-unknown':'search_paths'}[step])||r.toolReason!=='Verify the existing Pipeline feature workflow')throw Error('Audited execution differs from persisted plan');
      if(current.steps[step].phase==='prepared'&&r.state!=='absent')throw Error('Execution was not admitted by the persisted feature owner');
      if(r.state==='completed'||r.state==='failed')next.steps[step].phase='observed';
    }
    function outcome(names:typeof featureSteps[number][],kind:'audited-terminal'|'file-search') {
      const rs=names.map(n=>records.get(current.steps[n].executionId)),ids=names.map(n=>current.steps[n].executionId);
      if(rs.some(r=>r?.approvalPending)){next.gates[kind]=gate('pending','approval-required',o.checkedAt,ids);return;}
      if(rs.some(r=>!r||r.state==='absent')){next.gates[kind]=gate('blocked','record-missing',o.checkedAt,ids);return;}
      if(rs.some(r=>r!.state==='pending')){next.gates[kind]=gate('pending','execution-pending',o.checkedAt,ids);return;}
      if(kind==='audited-terminal'){
        const view=rs[1]!,marker='AGLIT_PIPELINE_AUDIT_'+current.deploymentId+'_'+current.deviceId;
        const ok=rs.every(r=>r!.state==='completed'&&r!.resultSuccess)&&view.output.split('\n').includes(marker)&&view.output.split('\n').includes('COMMAND_EXIT_STATUS=0')&&view.exitCode===0;
        next.gates[kind]=gate(ok?'verified':'failed',ok?'none':'evidence-mismatch',o.checkedAt,ids,view.output,view.exitCode);
      }else{
        const ok=rs[0]!.state==='completed'&&rs[0]!.resultSuccess&&rs[0]!.matchCount>0&&rs[1]!.state==='completed'&&rs[1]!.resultSuccess&&rs[1]!.matchCount>0&&rs[2]!.state==='failed'&&rs[2]!.unknownRejected;
        next.gates[kind]=gate(ok?'verified':'failed',ok?'none':'evidence-mismatch',o.checkedAt,ids);
      }
    }
    outcome(['terminal-open','terminal-view','terminal-close'],'audited-terminal');outcome(['search-paths','search-content','search-unknown'],'file-search');
  }
  const close=o.records.find(r=>r.executionId===current.steps['terminal-close'].executionId);
  if(current.ownershipHeld)next.ownershipHeld=!(featureSteps.every(step=>next.steps[step].phase!=='attempted')&&close?.state==='completed'&&close.resultSuccess);
  next.revision++;next.updatedAt=now;return next;
}
