import { windowsDesktopDevice } from './pipeline-desktop-qualification';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { pipelineTargets } from './pipeline-targets';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import {isDownloadResource} from './pipeline-download-release';
import { idPattern, parseHostControllerReceipt, parseInventory, strictObject, pipelineOwnedDeviceIds, retainedWorkOnly, type PipelineInventory, type PipelineJob } from './pipeline-contract';

export type Reconciliation = components['schemas']['PipelineReconciliation'];

export function parseReconciliation(value: unknown, target: PipelineJob, results: PipelineInventory[], allowLegacyVerification=false, validateHostListener?: (value: NonNullable<Reconciliation['hostBuild']>['nativeListener']) => boolean, hostRelease?: PipelineJob): Reconciliation {
  const hostInstallTarget=target.deploymentTarget==='host-controller'&&['canary','promote'].includes(target.action);
  const hostBuildTarget = target.action==='build'&&target.deploymentTarget==='host-controller';
  const resourceTarget = target.action==='resource-release';
  strictObject(value, ['targetJobId','expectedUpdatedAt','checkedAt','runnerState','devices',...(resourceTarget?['resource']:[]),...(hostBuildTarget?['hostBuild']:[]),...(hostInstallTarget?['hostInstallations']:[])]);
  if (value.targetJobId !== target.id || !idPattern.test(String(value.targetJobId)) || value.expectedUpdatedAt !== target.updatedAt ||
      !Number.isSafeInteger(value.checkedAt) || Math.abs(Date.now()-Number(value.checkedAt)) > 20_000 ||
      !['idle','active','unknown'].includes(String(value.runnerState)) || !Array.isArray(value.devices) || value.devices.length !== (target.action==='build'||resourceTarget||hostInstallTarget?0:pipelineOwnedDeviceIds(target).length)) throw Error('Invalid reconciliation receipt');
  if(hostInstallTarget){
    const h=value.hostInstallations;strictObject(h,['releaseId','releaseReceiptDigest','nativeChildrenClosed','receipts','preservedGuests']);
    if(value.runnerState!=='idle'||h.nativeChildrenClosed!==true||h.releaseId!==target.releaseId||h.releaseReceiptDigest!==target.receiptDigest||!hostRelease||hostRelease.id!==target.releaseId||hostRelease.action!=='build'||hostRelease.sha!==target.sha||hostRelease.state!=='succeeded'||hostRelease.deploymentTarget!=='host-controller'||hostRelease.build?.receiptDigest!==target.receiptDigest||!Array.isArray(h.receipts)||!Array.isArray(h.preservedGuests)||h.receipts.length!==target.deviceIds.length||h.preservedGuests.length!==target.deviceIds.length||results.length!==target.deviceIds.length)throw Error('Original sealed host installation recovery required');
    const registered=pipelineTargets().flatMap(team=>team.devices);
    const receipts=h.receipts.map(parseHostControllerReceipt);
    if(new Set(receipts.map(r=>r.deviceId)).size!==target.deviceIds.length||new Set(h.preservedGuests.map(p=>p.deviceId)).size!==target.deviceIds.length)throw Error('Duplicate host recovery device');
    for(const id of target.deviceIds){
      const device=registered.find(d=>d.deviceId===id),receipt=receipts.find(r=>r.deviceId===id),prior=h.preservedGuests.find(p=>p.deviceId===id),current=results.find(r=>r.deviceId===id),artifact=hostRelease.build?.hostControllerInstallers?.mac;
      if(!prior)throw Error('Original guest preservation required');strictObject(prior,['deviceId','deviceFingerprint','supervisorPid','activeGenerationId','originalReceiptSha256','preservationSha256']);
      if(!device||device.platform!=='mac'||!receipt||receipt.jobId!==target.id||receipt.physicalHost!==device.host||receipt.platform!=='mac'||receipt.sourceCommit!==artifact?.sourceCommit||receipt.installerSha256!==artifact?.installerSha256||receipt.installedVersion!==artifact?.installedVersion||receipt.checkedAt<target.createdAt||typeof prior.deviceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(prior.deviceFingerprint)||typeof prior.activeGenerationId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(prior.activeGenerationId)||prior.deviceFingerprint!==normalizeManagedDeviceRegistry(registry).find(d=>d.deviceId===id)?.deviceIdentity?.publicKeyFingerprint||!Number.isSafeInteger(prior.supervisorPid)||Number(prior.supervisorPid)<1||['originalReceiptSha256','preservationSha256'].some(k=>typeof prior[k]!=='string'||!/^[a-f0-9]{64}$/.test(prior[k]))||!current||Date.now()-current.observedAt<0||Date.now()-current.observedAt>25000||current.supervisorPid!==prior.supervisorPid||current.activeGenerationId!==prior.activeGenerationId||current.untrackedRuntimeCount!==0||!current.generations.some(g=>g.id===prior.activeGenerationId&&g.live))throw Error('Original physical host and serving guest must remain unchanged');
    }
    results.forEach(parseInventory);return {...value,hostInstallations:{...h,receipts}} as Reconciliation;
  }
  if(hostBuildTarget){
    const h=value.hostBuild;strictObject(h,['source','manifestSha256','outputPlanSha256','preOutputFailure','ownerPid','manifestFinished','childrenClosed','outputsAbsent','releaseAbsent','nativeListener']);
    const n=h.nativeListener;strictObject(n,['jobId','source','planDigest','pid','birthDigest','ticket']);
    const windowsPreOutput=h.preOutputFailure===true&&h.outputPlanSha256===null&&target.deviceIds.length===1&&target.deviceIds[0]===windowsDesktopDevice;
    if(!windowsPreOutput&&(h.preOutputFailure!==undefined||typeof h.outputPlanSha256!=='string'||!/^[a-f0-9]{64}$/.test(h.outputPlanSha256)))throw Error('Original producer output phase required');
    if(h.source!==target.sha||results.length||value.runnerState!=='idle'||(typeof h.manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(h.manifestSha256))||!Number.isSafeInteger(h.ownerPid)||Number(h.ownerPid)<1||['manifestFinished','childrenClosed','outputsAbsent','releaseAbsent'].some(k=>h[k]!==true)||
      typeof n.jobId!=='string'||!idPattern.test(n.jobId)||typeof n.source!=='string'||!/^[a-f0-9]{40}$/.test(n.source)||['planDigest','birthDigest'].some(k=>typeof n[k]!=='string'||!/^[a-f0-9]{64}$/.test(n[k]))||!Number.isSafeInteger(n.pid)||Number(n.pid)<1||typeof n.ticket!=='string'||!idPattern.test(n.ticket)||!validateHostListener?.(n as NonNullable<Reconciliation['hostBuild']>['nativeListener']))throw Error('Original closed native host build evidence required');
    const {ticket,...nativeListener}=n;return {...value,hostBuild:{...h,nativeListener}} as Reconciliation;
  }
  if(resourceTarget){
    const r=value.resource;
    if(isDownloadResource(target.resourceId)){
      strictObject(r,['resourceId','sha','preparationState','downloadInspection']);
      const d=r.downloadInspection;strictObject(d,['state','intentSha256','completionProof','completionReceiptSha256']);
      if(Object.keys(r).length!==4||r.resourceId!==target.resourceId||r.sha!==target.sha||results.length||!['absent','source-only','present','unknown'].includes(String(r.preparationState))||!['no-write','draft','verifier-active','published','unknown'].includes(String(d.state)))throw Error('Closed original customer publication inspection required');
      if(d.intentSha256===undefined?!((d.state==='no-write'&&['absent','source-only'].includes(String(r.preparationState)))||(d.state==='unknown'&&r.preparationState==='unknown')):typeof d.intentSha256!=='string'||!/^[a-f0-9]{64}$/.test(d.intentSha256))throw Error('Actual original publication intent required');
      if(d.state==='no-write'&&!['absent','source-only','present'].includes(String(r.preparationState)))throw Error('No-write proof must preserve original preparation');
      if(d.state==='published'?(d.completionProof===undefined||typeof d.completionReceiptSha256!=='string'||!/^[a-f0-9]{64}$/.test(d.completionReceiptSha256)||r.preparationState!=='present'||value.runnerState!=='idle'):(d.completionProof!==undefined||d.completionReceiptSha256!==undefined))throw Error('Customer publication observation phase differs');
    }else if(['public-worker','website','web-app','google-play'].includes(target.resourceId??'')){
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
        !['verified','retained-work-only','active-operation','operation-telemetry-missing','inventory-stale','inventory-unavailable','controller-guard-rejected'].includes(String(device.reason))) throw Error('Invalid device reconciliation');
    const inventory = results.find(r=>r.deviceId===device.deviceId);
    if(inventory?.operationEvidence==='guarded-controller-adoption'&&!allowLegacyVerification)throw Error('Guarded controller evidence requires an explicit verification job');
    if (device.operationState !== 'unknown' && (!inventory || inventory.operationState !== device.operationState || Date.now()-inventory.observedAt > 30_000)) throw Error('Operation receipt must match fresh authenticated inventory');
    if(device.reason==='retained-work-only'&&(target.deploymentTarget==='host-controller'||!['canary','promote','rollback'].includes(target.action)||device.operationState!=='active'||!inventory||!retainedWorkOnly(inventory)))throw Error('Fresh native retained-work evidence required');
    if (device.reason !== (device.operationState==='idle'?'verified':device.operationState==='active'?(device.reason==='retained-work-only'?'retained-work-only':'active-operation'):inventory?(Date.now()-inventory.observedAt>25_000?'inventory-stale':inventory.legacyControllerVerification==='rejected'?'controller-guard-rejected':'operation-telemetry-missing'):'inventory-unavailable')) throw Error('Inconsistent reconciliation reason');
  }
  if (new Set(value.devices.map(d=>d.deviceId)).size !== value.devices.length) throw Error('Duplicate reconciliation device');
  results.forEach(parseInventory);
  return value as Reconciliation;
}

export function reconciliationOutcome(target: PipelineJob, receipt: Reconciliation, results: PipelineInventory[]): NonNullable<Reconciliation['outcome']> {
  if(target.deploymentTarget==='host-controller'&&['canary','promote'].includes(target.action))return receipt.runnerState==='idle'&&receipt.hostInstallations?.nativeChildrenClosed===true?'succeeded':'unknown';
  if(target.action==='resource-release'){
    if(isDownloadResource(target.resourceId)){
      const inspected=receipt.resource?.downloadInspection;
      if(receipt.runnerState==='active'||inspected?.state==='verifier-active')return 'active';
      if(receipt.runnerState!=='idle')return 'unknown';
      if(inspected?.state==='published'&&inspected.completionProof)return 'succeeded';
      return inspected?.state==='no-write'&&['absent','source-only','present'].includes(receipt.resource?.preparationState??'')?'failed':'unknown';
    }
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
  if(target.action==='build'&&target.deploymentTarget==='host-controller'){const h=receipt.hostBuild;return receipt.runnerState==='idle'&&h!==undefined&&h.source===target.sha&&h.manifestFinished===true&&h.childrenClosed===true&&h.outputsAbsent===true&&h.releaseAbsent===true?'failed':'unknown';}
  if(target.action==='build')return receipt.runnerState==='idle'?'failed':receipt.runnerState==='active'?'active':'unknown';
  if (receipt.runnerState==='active' || receipt.devices.some(d=>d.operationState==='active'&&d.reason!=='retained-work-only')) return 'active';
  if (receipt.runnerState!=='idle' || receipt.devices.some(d=>d.operationState!=='idle'&&!(d.reason==='retained-work-only'&&results.some(r=>r.deviceId===d.deviceId&&retainedWorkOnly(r)))) || results.length!==pipelineOwnedDeviceIds(target).length || results.some(r=>r.untrackedRuntimeCount!==0)) return results.length ? 'partial' : 'unknown';
  const succeeded = results.every(r=>r.generations.some(g=>g.id===r.activeGenerationId && g.live &&
    (target.action==='rollback'?g.id===target.generationId&&(!target.force||!r.generations.some(old=>old.id===target.expectedActiveGenerationId&&old.live)):g.gitCommit===target.sha)));
  // Side effects such as permission resets cannot be inferred from revision receipts.
  if (!['canary','promote','rollback'].includes(target.action)) return 'unknown';
  return succeeded ? 'succeeded' : 'failed';
}
