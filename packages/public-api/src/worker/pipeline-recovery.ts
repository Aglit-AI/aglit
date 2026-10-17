import type { components } from '@aglit-ai/types/generated/public-api-types';
import { idPattern, parseInventory, strictObject, pipelineOwnedDeviceIds, type PipelineInventory, type PipelineJob } from './pipeline-contract';

export type Reconciliation = components['schemas']['PipelineReconciliation'];

export function parseReconciliation(value: unknown, target: PipelineJob, results: PipelineInventory[], allowLegacyVerification=false, validateHostListener?: (value: NonNullable<Reconciliation['hostBuild']>['nativeListener']) => boolean): Reconciliation {
  const hostBuildTarget = target.action==='build'&&target.deploymentTarget==='host-controller';
  const resourceTarget = target.action==='resource-release';
  strictObject(value, ['targetJobId','expectedUpdatedAt','checkedAt','runnerState','devices',...(resourceTarget?['resource']:[]),...(hostBuildTarget?['hostBuild']:[])]);
  if (value.targetJobId !== target.id || !idPattern.test(String(value.targetJobId)) || value.expectedUpdatedAt !== target.updatedAt ||
      !Number.isSafeInteger(value.checkedAt) || Math.abs(Date.now()-Number(value.checkedAt)) > 20_000 ||
      !['idle','active','unknown'].includes(String(value.runnerState)) || !Array.isArray(value.devices) || value.devices.length !== (target.action==='build'||resourceTarget?0:pipelineOwnedDeviceIds(target).length)) throw Error('Invalid reconciliation receipt');
  if(hostBuildTarget){
    const h=value.hostBuild;strictObject(h,['source','manifestSha256','outputPlanSha256','ownerPid','manifestFinished','childrenClosed','outputsAbsent','releaseAbsent','nativeListener']);
    const n=h.nativeListener;strictObject(n,['jobId','source','planDigest','pid','birthDigest','ticket']);
    if(h.source!==target.sha||results.length||value.runnerState!=='idle'||['manifestSha256','outputPlanSha256'].some(k=>typeof h[k]!=='string'||!/^[a-f0-9]{64}$/.test(h[k]))||!Number.isSafeInteger(h.ownerPid)||Number(h.ownerPid)<1||['manifestFinished','childrenClosed','outputsAbsent','releaseAbsent'].some(k=>h[k]!==true)||
      typeof n.jobId!=='string'||!idPattern.test(n.jobId)||typeof n.source!=='string'||!/^[a-f0-9]{40}$/.test(n.source)||['planDigest','birthDigest'].some(k=>typeof n[k]!=='string'||!/^[a-f0-9]{64}$/.test(n[k]))||!Number.isSafeInteger(n.pid)||Number(n.pid)<1||typeof n.ticket!=='string'||!idPattern.test(n.ticket)||!validateHostListener?.(n as NonNullable<Reconciliation['hostBuild']>['nativeListener']))throw Error('Original closed native host build evidence required');
  }
  if(resourceTarget){
    const r=value.resource;
    if(['public-worker','website','web-app','google-play'].includes(target.resourceId??'')){
      strictObject(r,['resourceId','sha','preparationState','publicationState','retainedPreparation']);
      if(r.resourceId!==target.resourceId||r.sha!==target.sha||!['absent','source-only','present','unknown'].includes(String(r.preparationState))||r.publicationState!=='unknown'||results.length)throw Error('Invalid unconfirmed resource reconciliation');
      if(r.retainedPreparation!==undefined){
        const p=r.retainedPreparation;strictObject(p,['manifestSha256','artifactCount','totalBytes']);
        if(target.resourceId!=='public-worker'||r.preparationState!=='present'||typeof p.manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(p.manifestSha256)||!Number.isSafeInteger(p.artifactCount)||Number(p.artifactCount)<0||Number(p.artifactCount)>64||!Number.isSafeInteger(p.totalBytes)||Number(p.totalBytes)<0||Number(p.totalBytes)>268435456)throw Error('Invalid retained web preparation receipt');
      }
    }else{
    strictObject(r,['resourceId','sha','version','build','preparationState','storeState','archiveSha256','cloudBuildId','compiler','externalCompletion']);
    if(target.resourceId!=='testflight'||r.resourceId!==target.resourceId||r.sha!==target.sha||typeof r.version!=='string'||!/^\d+\.\d+\.\d+$/.test(r.version)||typeof r.build!=='string'||!/^\d+$/.test(r.build)||!['absent','source-only','unsigned','present','unknown'].includes(String(r.preparationState))||!['absent','present','unknown'].includes(String(r.storeState))||results.length)throw Error('Invalid resource reconciliation');
    if(r.externalCompletion!==undefined){
      const c=r.externalCompletion;strictObject(c,['nativeSourceSha','archiveSha256','ipaSha256','appleBuildId','uploadedAt','verifiedAt']);
      const nativeSource=target.resourceResume?.source||target.sha;
      if(r.preparationState!=='present'||r.storeState!=='present'||c.nativeSourceSha!==nativeSource||typeof c.archiveSha256!=='string'||!/^[a-f0-9]{64}$/.test(c.archiveSha256)||typeof c.ipaSha256!=='string'||!/^[a-f0-9]{64}$/.test(c.ipaSha256)||typeof c.appleBuildId!=='string'||!/^[a-f0-9-]{36}$/.test(c.appleBuildId)||!Number.isSafeInteger(c.uploadedAt)||Number(c.uploadedAt)>Date.now()||!Number.isSafeInteger(c.verifiedAt)||Math.abs(Date.now()-Number(c.verifiedAt))>20_000||target.resourceResume&&(c.archiveSha256!==target.resourceResume.archiveSha256))throw Error('Invalid completed external native release receipt');
    }
    const compilerBinding=r.compiler==='local-xcode'?r.cloudBuildId===undefined:r.compiler===undefined&&typeof r.cloudBuildId==='string'&&/^[a-f0-9-]{36}$/.test(r.cloudBuildId);
    if(r.preparationState==='unsigned'?(typeof r.archiveSha256!=='string'||! /^[a-f0-9]{64}$/.test(r.archiveSha256)||!compilerBinding):(r.archiveSha256!==undefined||r.cloudBuildId!==undefined||r.compiler!==undefined))throw Error('Invalid unsigned archive receipt');
    }
  }
  for (const device of value.devices) {
    strictObject(device, ['deviceId','operationState','reason']);
    if (!pipelineOwnedDeviceIds(target).includes(String(device.deviceId)) || !['idle','active','unknown'].includes(String(device.operationState)) ||
        !['verified','active-operation','operation-telemetry-missing','inventory-stale','inventory-unavailable','controller-guard-rejected'].includes(String(device.reason))) throw Error('Invalid device reconciliation');
    const inventory = results.find(r=>r.deviceId===device.deviceId);
    if(inventory?.operationEvidence==='guarded-controller-adoption'&&!allowLegacyVerification)throw Error('Guarded controller evidence requires an explicit verification job');
    if (device.operationState !== 'unknown' && (!inventory || inventory.operationState !== device.operationState || Date.now()-inventory.observedAt > 30_000)) throw Error('Operation receipt must match fresh authenticated inventory');
    if (device.reason !== (device.operationState==='idle'?'verified':device.operationState==='active'?'active-operation':inventory?(Date.now()-inventory.observedAt>25_000?'inventory-stale':inventory.legacyControllerVerification==='rejected'?'controller-guard-rejected':'operation-telemetry-missing'):'inventory-unavailable')) throw Error('Inconsistent reconciliation reason');
  }
  if (new Set(value.devices.map(d=>d.deviceId)).size !== value.devices.length) throw Error('Duplicate reconciliation device');
  results.forEach(parseInventory);
  if(hostBuildTarget){const {ticket,...nativeListener}=value.hostBuild.nativeListener;return {...value,hostBuild:{...value.hostBuild,nativeListener}} as Reconciliation;}
  return value as Reconciliation;
}

export function reconciliationOutcome(target: PipelineJob, receipt: Reconciliation, results: PipelineInventory[]): NonNullable<Reconciliation['outcome']> {
  if(target.action==='resource-release'){
    if(['public-worker','website','web-app','google-play'].includes(target.resourceId??'')){
      // Release only the stopped attempt's ownership. Never infer what was published.
      if(receipt.runnerState==='active')return 'active';
      if(receipt.runnerState==='idle'&&receipt.resource?.retainedPreparation)return 'failed';
      return receipt.runnerState==='idle'&&['absent','source-only'].includes(receipt.resource?.preparationState??'')&&receipt.resource?.publicationState==='unknown'?'failed':'unknown';
    }
    // Never infer store publication or manufacture a successful release. Only a
    // stopped preparation with no candidate, or an admitted unsigned archive, and no Apple build
    // releases preparation ownership. A separately verified external completion
    // may end the stopped attempt without claiming that Pipeline published it.
    if(receipt.runnerState==='active')return 'active';
    // End only the stopped Pipeline attempt; preserve its failed outcome and all
    // artifacts while separately recording the verified external completion.
    if(receipt.runnerState==='idle'&&receipt.resource?.externalCompletion)return 'failed';
    // End this empty preparation, preserving any older Apple build independently.
    if(receipt.runnerState==='idle'&&receipt.resource?.preparationState==='source-only')return 'failed';
    return receipt.runnerState==='idle'&&['absent','unsigned'].includes(receipt.resource?.preparationState??'')&&receipt.resource?.storeState==='absent'?'failed':'unknown';
  }
  if(target.action==='build'&&target.deploymentTarget==='host-controller')return receipt.runnerState==='idle'&&receipt.hostBuild?.source===target.sha&&receipt.hostBuild.manifestFinished===true&&receipt.hostBuild.childrenClosed===true&&receipt.hostBuild.outputsAbsent===true&&receipt.hostBuild.releaseAbsent===true?'failed':'unknown';
  if(target.action==='build')return receipt.runnerState==='idle'?'failed':receipt.runnerState==='active'?'active':'unknown';
  if (receipt.runnerState==='active' || receipt.devices.some(d=>d.operationState==='active')) return 'active';
  if (receipt.runnerState!=='idle' || receipt.devices.some(d=>d.operationState!=='idle') || results.length!==pipelineOwnedDeviceIds(target).length || results.some(r=>r.untrackedRuntimeCount!==0)) return results.length ? 'partial' : 'unknown';
  const succeeded = results.every(r=>r.generations.some(g=>g.id===r.activeGenerationId && g.live &&
    (target.action==='rollback'?g.id===target.generationId&&(!target.force||!r.generations.some(old=>old.id===target.expectedActiveGenerationId&&old.live)):g.gitCommit===target.sha)));
  // Side effects such as permission resets cannot be inferred from revision receipts.
  if (!['canary','promote','rollback'].includes(target.action)) return 'unknown';
  return succeeded ? 'succeeded' : 'failed';
}
