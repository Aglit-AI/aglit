import type {components} from '@aglit-ai/types/generated/public-api-types';
import {strictObject,idPattern,type PipelineJob,type PipelineInventory} from './pipeline-contract';
import {hostDeploymentBlocker,hostVisualSteps} from './pipeline-host-acceptance';
type Acceptance=components['schemas']['PipelineFeatureAcceptance'];
type Review=NonNullable<Acceptance['uiReviews']>['chat-ui'];
type Control=Extract<components['schemas']['PipelineControlRequest'],{action:'review-guest-ui'}>;
export const guestVisualFeatures=['browser-thumbnails','chat-ui'] as const;
export function parseGuestUiReview(value:unknown):Control {
 const keys=['action','requestId','deploymentId','deviceId','expectedRevision','hostDeploymentId','expectedHostRevision','feature','executionIds','decision','reason'];strictObject(value,keys);
 if(Object.keys(value).length!==keys.length||value.action!=='review-guest-ui'||['requestId','deploymentId','hostDeploymentId'].some(k=>typeof value[k]!=='string'||!idPattern.test(value[k] as string))||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||!Number.isSafeInteger(value.expectedRevision)||Number(value.expectedRevision)<0||!Number.isSafeInteger(value.expectedHostRevision)||Number(value.expectedHostRevision)<0||!guestVisualFeatures.includes(value.feature as typeof guestVisualFeatures[number])||!Array.isArray(value.executionIds)||value.executionIds.length<2||value.executionIds.length>6||new Set(value.executionIds).size!==value.executionIds.length||value.executionIds.some(id=>typeof id!=='string'||!idPattern.test(id))||!['verified','failed'].includes(String(value.decision))||typeof value.reason!=='string'||value.reason.trim().length<40||value.reason.length>2000)throw Error('Closed original product-frame review required');
 return value as Control;
}
function scopeBlocked(current:Acceptance,guest:PipelineJob,host:PipelineJob|undefined,release:PipelineJob|undefined,inventory:PipelineInventory|undefined):string|null {
 const check=host?.hostAcceptance?.[current.deviceId];
 if(!host||!release||!check||!current.scope||!check.scope||current.deploymentId!==guest.id||current.sourceCommit!==guest.sha||current.generationId!==check.guestGenerationId||(Object.keys(current.scope) as (keyof NonNullable<Acceptance['scope']>)[]).some(key=>current.scope![key]!==check.scope![key]))return 'Exact original guest and QA task control proof required';
 return hostDeploymentBlocker(host.action as 'canary'|'promote',host,release,guest,inventory,current.deviceId);
}
function frames(host:PipelineJob,deviceId:string,ids:readonly string[]):NonNullable<Review>['frames'] {
 const check=host.hostAcceptance![deviceId],allowed=hostVisualSteps.map(step=>check.steps[step].executionId);
 if(ids.some(id=>!allowed.includes(id)))throw Error('Only original completed native control frames can be reviewed');
 const result=allowed.filter(id=>ids.includes(id)).map(executionId=>{
  const r=check.evidence?.guest.records.find(record=>record.executionId===executionId),p=check.evidence?.host.records.find(record=>record.executionId===executionId)?.receipt;
  if(!r||r.toolName!=='p1_codex_computer'||r.state!=='completed'||!r.success||r.approvalPending||!r.imageAssetUri||!r.imageSha256||!r.nativeTarget||!p||p.executionId!==executionId||p.completedAt<check.createdAt||p.status<200||p.status>=300)throw Error('Actual original native image and bridge receipt required');
  return {executionId,imageSha256:r.imageSha256,imageAssetUri:r.imageAssetUri,...r.nativeTarget,completedAt:p.completedAt};
 });
 if(result.length<2||new Set(result.map(r=>r.imageSha256)).size<2||result.some(r=>r.appId!==result[0].appId||r.windowId!==result[0].windowId||r.streamId!==result[0].streamId))throw Error('Distinct before/after frames of the same original UI required');
 return result;
}
export function reviewGuestUi(current:Acceptance,guest:PipelineJob,host:PipelineJob|undefined,release:PipelineJob|undefined,inventory:PipelineInventory|undefined,control:Control,actor:string):Acceptance {
 const blocked=scopeBlocked(current,guest,host,release,inventory),check=host?.hostAcceptance?.[current.deviceId];
 if(blocked||!host||!check)throw Error(blocked??'Original native host proof required');
 if(current.revision!==control.expectedRevision||check.revision!==control.expectedHostRevision||host.id!==control.hostDeploymentId||current.deviceId!==control.deviceId||current.deploymentId!==control.deploymentId||current.ownershipHeld||current.workerActive||!actor||actor.length>320)throw Error('Original product review changed or is still owned');
 const proof=frames(host,current.deviceId,control.executionIds),now=Date.now();
 const review:NonNullable<Review>={kind:'aglit-guest-ui-review-v1',actor,checkedAt:now,feature:control.feature,decision:control.decision,reason:control.reason.trim(),deploymentId:current.deploymentId,releaseId:current.releaseId,deviceId:current.deviceId,sourceCommit:current.sourceCommit,generationId:current.generationId,hostDeploymentId:host.id,hostAcceptanceRevision:check.revision,frames:proof};
 return {...current,revision:current.revision+1,updatedAt:now,uiReviews:{...current.uiReviews,[control.feature]:review},gates:{...current.gates,[control.feature]:{state:control.decision,reason:control.decision==='verified'?'none':'evidence-mismatch',checkedAt:now,executionIds:proof.map(frame=>frame.executionId),output:review.reason,exitCode:null}}};
}
export function refreshGuestUi(current:Acceptance,guest:PipelineJob,host:PipelineJob|undefined,release:PipelineJob|undefined,inventory:PipelineInventory|undefined):Acceptance {
 let next=current;
 for(const feature of guestVisualFeatures){
  const review=current.uiReviews?.[feature];if(!review)continue;
  let valid=false;try{const check=host?.hostAcceptance?.[current.deviceId];valid=!scopeBlocked(current,guest,host,release,inventory)&&!!host&&!!check&&review.kind==='aglit-guest-ui-review-v1'&&review.feature===feature&&review.deploymentId===current.deploymentId&&review.releaseId===current.releaseId&&review.deviceId===current.deviceId&&review.sourceCommit===current.sourceCommit&&review.generationId===current.generationId&&review.hostDeploymentId===host.id&&check.revision>=review.hostAcceptanceRevision&&review.checkedAt<=Date.now()&&JSON.stringify(frames(host,current.deviceId,review.frames.map(frame=>frame.executionId)))===JSON.stringify(review.frames);}catch{valid=false;}
  const state=valid?review.decision:'blocked',reason=valid&&review.decision==='verified'?'none':valid?'evidence-mismatch':'visual-review-required';
  if(next.gates[feature].state!==state||next.gates[feature].reason!==reason)next={...next,gates:{...next.gates,[feature]:{...next.gates[feature],state,reason,checkedAt:Date.now()}}};
 }
 return next;
}
