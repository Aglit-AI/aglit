import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject, idPattern, type PipelineJob } from './pipeline-contract';
export type ListenerInspection = components['schemas']['PipelineListenerHandoffInspection'];
/** Only an expired, uncontinued BUILD attempt with no successor is inspectable. */
export function unmutatedListenerTarget(job: PipelineJob | undefined, expectedUpdatedAt: number): job is PipelineJob {
  const u=job?.listenerUpdate;
  return Boolean(job&&job.action==='resource-release'&&job.resourceId==='public-worker'&&job.flowId==='public-api'&&job.channel==='production'&&
    job.listenerUpdateOnly===true&&job.listenerPlatform===undefined&&!job.listenerContinuation&&!job.listenerHandoffInspection&&
    job.state==='uncertain'&&job.updatedAt===expectedUpdatedAt&&(job.leaseExpiresAt??0)<Date.now()&&u?.version===2&&
    u.deviceId==='6274c588cc041450'&&u.physicalHost==='allens-macbook-pro.tailnet.ts.net'&&u.source===job.sha&&
    u.state==='handoff-build'&&u.revision===2&&Number.isSafeInteger(u.buildOldPid)&&Number(u.buildOldPid)>1&&
    u.buildNewPid===null&&u.buildBirthDigest===null&&u.oldPid===null&&u.newPid===null&&u.newBirthDigest===null);
}
export function parseListenerInspection(value: unknown): ListenerInspection {
  strictObject(value,['kind','targetJobId','targetUpdatedAt','source','listenerKind','planDigest','ticketSha256','oldPid','oldBirthDigest',
    'selectorSha256','configurationSha256','newScriptSha256','originalSelectorUnchanged','originalListenerLive','noSuccessor','ownedWorkIdle','checkedAt']);
  if(value.kind!=='aglit-listener-handoff-unmutated-v1'||value.listenerKind!=='build'||typeof value.targetJobId!=='string'||!idPattern.test(value.targetJobId)||
    typeof value.source!=='string'||!/^[a-f0-9]{40}$/.test(value.source)||!Number.isSafeInteger(value.targetUpdatedAt)||Number(value.targetUpdatedAt)<1||
    !Number.isSafeInteger(value.oldPid)||Number(value.oldPid)<2||!Number.isSafeInteger(value.checkedAt)||Number(value.checkedAt)>Date.now()||Date.now()-Number(value.checkedAt)>120000||
    ['planDigest','ticketSha256','oldBirthDigest','selectorSha256','configurationSha256','newScriptSha256'].some(k=>typeof value[k]!=='string'||!/^[a-f0-9]{64}$/.test(value[k] as string))||
    ['originalSelectorUnchanged','originalListenerLive','noSuccessor','ownedWorkIdle'].some(k=>value[k]!==true))throw Error('Unchanged original listener proof required');
  return value as ListenerInspection;
}
