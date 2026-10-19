import type { components } from '@aglit-ai/types/generated/public-api-types';
import { strictObject, idPattern, type PipelineJob } from './pipeline-contract';
import { parseWindowsDesktopProfile, windowsDesktopDevice, windowsDesktopHost } from './pipeline-desktop-qualification';
export type ListenerInspection = components['schemas']['PipelineListenerHandoffInspection'];
function originalWindowsTarget(job: PipelineJob | undefined): boolean {
  const u=job?.listenerUpdate;
  if(job?.listenerPlatform!=='win'||job.deviceIds.length!==0||u?.version!==3||
    u.deviceId!==windowsDesktopDevice||u.physicalHost!==windowsDesktopHost||!Number.isSafeInteger(job.leaseExpiresAt))return false;
  try {
    const profile=parseWindowsDesktopProfile(u.profile);
    return profile.physicalHardwareId==='89a8789a-a446-7914-ad3d-d843ae4e4089'&&
      profile.runtimeSid==='S-1-5-21-1778931381-4266543411-850914771-1001';
  } catch { return false; }
}
/** Only an expired, uncontinued BUILD attempt with no successor is inspectable. */
export function unmutatedListenerTarget(job: PipelineJob | undefined, expectedUpdatedAt: number): job is PipelineJob {
  const u=job?.listenerUpdate;
  if(!u)return false;
  const mac=job?.listenerPlatform===undefined&&u?.version===2&&
    u.deviceId==='6274c588cc041450'&&u.physicalHost==='allens-macbook-pro.tailnet.ts.net';
  return Boolean(job&&job.action==='resource-release'&&job.resourceId==='public-worker'&&job.flowId==='public-api'&&job.channel==='production'&&
    job.listenerUpdateOnly===true&&(mac||originalWindowsTarget(job))&&!job.listenerContinuation&&!job.listenerHandoffInspection&&
    job.state==='uncertain'&&job.updatedAt===expectedUpdatedAt&&(job.leaseExpiresAt??0)<Date.now()&&u?.source===job.sha&&
    (u.state==='handoff-build'&&u.revision===2||mac&&u.state==='staging-build'&&u.revision===1)&&Number.isSafeInteger(u.buildOldPid)&&Number(u.buildOldPid)>1&&
    u.buildNewPid===null&&u.buildBirthDigest===null&&u.oldPid===null&&u.newPid===null&&u.newBirthDigest===null);
}
export function parseListenerInspection(value: unknown): ListenerInspection {
  const stopped=typeof value==='object'&&value!==null&&'kind' in value&&value.kind==='aglit-windows-listener-handoff-stopped-v1';
  const rebooted=typeof value==='object'&&value!==null&&'kind' in value&&value.kind==='aglit-mac-listener-handoff-rebooted-v1';
  strictObject(value,['kind','targetJobId','targetUpdatedAt','source','listenerKind','planDigest','ticketSha256','oldPid','oldBirthDigest',
    'selectorSha256','configurationSha256','newScriptSha256','originalSelectorUnchanged','originalListenerLive','noSuccessor','ownedWorkIdle','checkedAt',...(stopped?['originalListenerClosed','originalTaskStopped','originalEngineClosed','oldEnginePid']:[]),...(rebooted?['originalListenerClosed','rebootedOriginalPid','rebootedOriginalBirthDigest','kernelBootAt']:[])]);
  if((rebooted?value.originalListenerLive!==false||value.originalListenerClosed!==true||!Number.isSafeInteger(value.rebootedOriginalPid)||Number(value.rebootedOriginalPid)<2||value.rebootedOriginalPid===value.oldPid||typeof value.rebootedOriginalBirthDigest!=='string'||!/^[a-f0-9]{64}$/.test(value.rebootedOriginalBirthDigest)||!Number.isSafeInteger(value.kernelBootAt)||Number(value.kernelBootAt)<1||Number(value.kernelBootAt)>Number(value.checkedAt):stopped?value.originalListenerLive!==false||value.originalListenerClosed!==true||value.originalTaskStopped!==true||value.originalEngineClosed!==true||!Number.isSafeInteger(value.oldEnginePid)||Number(value.oldEnginePid)<2||value.oldEnginePid===value.oldPid:value.kind!=='aglit-listener-handoff-unmutated-v1'||value.originalListenerLive!==true)||value.listenerKind!=='build'||typeof value.targetJobId!=='string'||!idPattern.test(value.targetJobId)||
    typeof value.source!=='string'||!/^[a-f0-9]{40}$/.test(value.source)||!Number.isSafeInteger(value.targetUpdatedAt)||Number(value.targetUpdatedAt)<1||
    !Number.isSafeInteger(value.oldPid)||Number(value.oldPid)<2||!Number.isSafeInteger(value.checkedAt)||Number(value.checkedAt)>Date.now()||Date.now()-Number(value.checkedAt)>120000||
    ['planDigest','ticketSha256','oldBirthDigest','selectorSha256','configurationSha256','newScriptSha256'].some(k=>typeof value[k]!=='string'||!/^[a-f0-9]{64}$/.test(value[k] as string))||
    ['originalSelectorUnchanged','noSuccessor','ownedWorkIdle'].some(k=>value[k]!==true))throw Error('Closed original listener inspection proof required');
  return value as ListenerInspection;
}
