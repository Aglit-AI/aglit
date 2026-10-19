import type { components } from '@aglit-ai/types/generated/public-api-types';
export type PipelineCommand = components['schemas']['PipelineCommand'];
export type PipelineJob = components['schemas']['PipelineJob'] & { lease?:string; leaseExpiresAt?:number };
// Artifact builds own immutable scratch outputs, never the original VM or an
// earlier build's quarantine. Both jobs must carry their native admission;
// legacy/GitHub work and replay of the same source remain exclusive.
export function pipelineIndependentNativeHostBuild(candidate:Pick<PipelineJob,'action'|'deploymentTarget'|'sha'|'hostProducerRecipeId'|'hostProducerAdmission'|'deviceIds'>,prior:PipelineJob):boolean {
  const native=(job:typeof candidate)=>job.action==='build'&&job.deploymentTarget==='host-controller'&&job.hostProducerAdmission?.buildFlavor==='managed-existing-vm'&&job.hostProducerAdmission.sourceCommit===job.sha&&job.hostProducerAdmission.recipeId===job.hostProducerRecipeId&&job.deviceIds.length>0&&job.deviceIds.every(id=>job.hostProducerAdmission!.deviceIds.includes(id));
  return native(candidate)&&native(prior)&&candidate.sha!==prior.sha;
}
export function pipelineOwnedDeviceIds(job: PipelineJob): string[] {
  return job.state==='uncertain'?job.deviceIds.filter(id=>!job.reconciledDeviceIds?.includes(id)):job.deviceIds;
}
export type PipelineInventory = components['schemas']['PipelineInventory'];
export type PipelineObservation = components['schemas']['PipelineObservation'];
export function parseObservation(value: unknown): PipelineObservation {
  strictObject(value,['deviceId','checkedAt','status','reason','computerMetrics','health']);
  if(value.computerMetrics!==undefined)parseComputerMetrics(value.computerMetrics);
  const health=value.health!==undefined?parseDeviceHealth(value.health):undefined;
  if(typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||!['available','unavailable','not-configured'].includes(String(value.status))||!['none','inventory-endpoint-missing','host-key-rejected','ssh-authentication-failed','device-identity-mismatch','transport-timeout','guest-control-failed','collector-not-configured','windows-vm-not-running','windows-vm-integration-unavailable','windows-vm-preflight-unavailable'].includes(String(value.reason))||
    (value.status==='available'?value.reason!=='none':value.status==='not-configured'?value.reason!=='collector-not-configured':['none','collector-not-configured'].includes(String(value.reason))))throw Error('Invalid observation');
  return {...value,...(health?{health}:{})} as PipelineObservation;
}
export function parseMaintenanceCompletion(value:unknown):components['schemas']['PipelineMaintenanceCompletion'] {
  strictObject(value,['deviceId','taskId','runId','checkedAt','state','reason','diskFreeBytes','minimumFreeBytes']);
  if(typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||[value.taskId,value.runId].some(v=>typeof v!=='string'||!idPattern.test(v))||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||value.minimumFreeBytes!==50e9||value.diskFreeBytes!==null&&(!Number.isSafeInteger(value.diskFreeBytes)||Number(value.diskFreeBytes)<0)||!['pending','succeeded','failed'].includes(String(value.state))||!['none','running','approval-required','task-failed','cancelled','disk-below-minimum','capacity-unavailable'].includes(String(value.reason)))throw Error('Invalid cleanup completion');
  if(value.state==='succeeded'&&(value.reason!=='none'||value.diskFreeBytes===null)||value.state==='pending'&&!['running','approval-required'].includes(String(value.reason))||value.state==='failed'&&!['task-failed','cancelled','disk-below-minimum','capacity-unavailable'].includes(String(value.reason)))throw Error('Unverified cleanup outcome');
  return value as components['schemas']['PipelineMaintenanceCompletion'];
}
// The old guest classified a completed task as failed only because it missed the
// cleanup target. Recognize that exact bound outcome without rewriting history.
// A separate native deploy-capacity receipt satisfies this workflow without
// claiming cleanup or task completion. Installer admission still checks its own capacity.
export function pipelineCleanupCompleted(job: components['schemas']['PipelineJob'], deviceId: string): boolean {
  const capacity=job.maintenanceCapacity?.[deviceId];
  if(capacity)return job.action==='maintenance'&&job.state==='succeeded'&&Boolean(job.workflowForDeploy)&&job.deviceIds.includes(deviceId)&&
    !job.maintenance?.[deviceId]&&!job.maintenanceCompletion?.[deviceId]&&capacity.kind==='aglit-native-deploy-capacity-v1'&&capacity.state==='capacity-satisfied'&&capacity.deviceId===deviceId&&
    capacity.minimumFreeBytes===50e9&&Number.isSafeInteger(capacity.diskFreeBytes)&&capacity.diskFreeBytes>=50e9&&Number.isSafeInteger(capacity.checkedAt)&&capacity.checkedAt>=job.createdAt-120000;
  const launch=job.maintenance?.[deviceId],completion=job.maintenanceCompletion?.[deviceId];
  if(job.action!=='maintenance'||job.state!=='succeeded'||!job.deviceIds.includes(deviceId)||
    !launch||launch.state!=='requested'||launch.deviceId!==deviceId||launch.minimumFreeBytes!==50e9||
    !completion||completion.deviceId!==deviceId||completion.taskId!==launch.taskId||completion.runId!==launch.runId||
    completion.checkedAt<launch.requestedAt||completion.checkedAt<job.createdAt||completion.minimumFreeBytes!==50e9||
    completion.diskFreeBytes===null||!Number.isSafeInteger(completion.diskFreeBytes)||completion.diskFreeBytes<0)return false;
  return completion.state==='succeeded'&&completion.reason==='none'||
    completion.state==='failed'&&completion.reason==='disk-below-minimum'&&completion.diskFreeBytes<completion.minimumFreeBytes;
}
export const idPattern = /^[A-Za-z0-9._-]{1,128}$/;
export function sdkReadinessUnknown(checkedAt:number):components['schemas']['PipelineSdkReadiness'] {
  return {checkedAt,state:'unknown',transport:'unknown',reason:'probe-unavailable',durationMs:0};
}
export function parseSdkReadiness(value:unknown):components['schemas']['PipelineSdkReadiness'] {
  strictObject(value,['checkedAt','state','transport','reason','durationMs']);
  if(!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||
    !Number.isSafeInteger(value.durationMs)||Number(value.durationMs)<0||Number(value.durationMs)>120000||
    !['ready','blocked','unknown'].includes(String(value.state))||!['unix','pipe','xpc','unknown'].includes(String(value.transport))||
    !['none','configuration-missing','configuration-invalid','configuration-changed','endpoint-unavailable','auth-denied','timeout','protocol-invalid','transport-unsupported','probe-unavailable'].includes(String(value.reason))||
    (value.state==='ready'?(value.reason!=='none'||value.transport==='unknown'):value.reason==='none')||
    value.state==='unknown'&&!['configuration-changed','transport-unsupported','probe-unavailable'].includes(String(value.reason))||
    value.state==='blocked'&&['configuration-changed','transport-unsupported','probe-unavailable'].includes(String(value.reason)))throw Error('Invalid SDK readiness');
  return value as components['schemas']['PipelineSdkReadiness'];
}
export function parseDeviceHealth(value:unknown):components['schemas']['PipelineDeviceHealth'] {
  strictObject(value,['checkedAt','supervisorReachable','guardedRollback','supervisorPid','activeGenerationId','generationId','healthCheckedAt','mainHealthy','remoteHealthy','publicAliasCheckedAt','publicAliasHealthy','publicAliasGenerationId','sdk','state','reason']);
  // Older listeners do not probe the public alias. Accept their payload during
  // rollout, but downgrade their loopback-only green result to unknown.
  if(!Object.hasOwn(value,'sdk'))value.sdk=sdkReadinessUnknown(Number(value.checkedAt));
  parseSdkReadiness(value.sdk);
  const legacyAliasFieldsMissing=!Object.hasOwn(value,'publicAliasCheckedAt')||!Object.hasOwn(value,'publicAliasHealthy')||!Object.hasOwn(value,'publicAliasGenerationId');
  if(legacyAliasFieldsMissing){value.publicAliasCheckedAt=null;value.publicAliasHealthy=null;value.publicAliasGenerationId=null;if(value.state==='healthy'){value.state='unknown';value.reason='public-alias-probe-failed';}}
  if(!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||typeof value.supervisorReachable!=='boolean'||typeof value.guardedRollback!=='boolean'||
    (value.supervisorPid!==null&&(!Number.isSafeInteger(value.supervisorPid)||Number(value.supervisorPid)<=0))||
    [value.activeGenerationId,value.generationId].some(id=>id!==null&&(typeof id!=='string'||!idPattern.test(id)))||
    (value.healthCheckedAt!==null&&(!Number.isSafeInteger(value.healthCheckedAt)||Number(value.healthCheckedAt)<0||Number(value.healthCheckedAt)>Number(value.checkedAt)+120000))||
    [value.mainHealthy,value.remoteHealthy,value.publicAliasHealthy].some(v=>v!==null&&typeof v!=='boolean')||
    (value.publicAliasCheckedAt!==null&&(!Number.isSafeInteger(value.publicAliasCheckedAt)||Number(value.publicAliasCheckedAt)<0||Number(value.publicAliasCheckedAt)>Number(value.checkedAt)+120000))||
    (value.publicAliasGenerationId!==null&&(typeof value.publicAliasGenerationId!=='string'||!idPattern.test(value.publicAliasGenerationId)))||
    !['healthy','unhealthy','starting','unknown'].includes(String(value.state))||!['none','main-unhealthy','remote-unhealthy','public-alias-unhealthy','public-alias-generation-mismatch','no-serving-generation','health-stale','probe-unavailable','public-alias-probe-failed'].includes(String(value.reason)))throw Error('Invalid device health');
  const fresh=value.healthCheckedAt!==null&&Number(value.checkedAt)-Number(value.healthCheckedAt)<=120000;
  const publicFresh=value.publicAliasCheckedAt!==null&&Number(value.checkedAt)-Number(value.publicAliasCheckedAt)<=120000;
  if(value.state==='healthy'&&(!value.supervisorReachable||!value.supervisorPid||!value.activeGenerationId||value.generationId!==value.activeGenerationId||!fresh||value.mainHealthy!==true||value.remoteHealthy!==true||!publicFresh||value.publicAliasHealthy!==true||value.publicAliasGenerationId!==value.activeGenerationId||value.reason!=='none'))throw Error('Unverified healthy device');
  if(value.state==='unhealthy'&&(!value.supervisorReachable||!value.supervisorPid||!value.generationId||!fresh||!(value.mainHealthy===false&&value.reason==='main-unhealthy'||value.remoteHealthy===false&&value.reason==='remote-unhealthy'||value.reason==='public-alias-unhealthy'&&publicFresh&&value.publicAliasHealthy===false||value.reason==='public-alias-generation-mismatch'&&publicFresh&&value.publicAliasHealthy===true&&value.publicAliasGenerationId!==value.activeGenerationId)))throw Error('Unverified unhealthy device');
  if(value.state==='starting'&&(!value.supervisorReachable||!value.supervisorPid||value.activeGenerationId!==null||value.reason!=='no-serving-generation'))throw Error('Invalid starting device');
  return value as components['schemas']['PipelineDeviceHealth'];
}
export function strictObject(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error('Invalid or unknown inputs');
}
export function parsePipelineCommand(value: unknown): PipelineCommand {
  strictObject(value, ['action', 'requestId', 'buildMode', 'baselineReleaseId', 'sourceBranch', 'sha', 'platform', 'releaseId', 'deviceId', 'generationId', 'expectedActiveGenerationId', 'force', 'channel', 'resetPermissions', 'targetJobId', 'expectedUpdatedAt', 'verifyLegacyController', 'flowId', 'resourceId', 'resumeFromJobId', 'pairedMobileRelease', 'submitForReview', 'automaticPublication', 'compileOnly','continueListenerJobId','expectedListenerUpdatedAt','listenerUpdateOnly','listenerPlatform','deploymentTarget','hostProducerRecipeId','listenerInspectionOnly']);
  const fields: Record<string, string[]> = {
    'resource-release': ['sha','flowId','resourceId','channel','resumeFromJobId','expectedUpdatedAt','pairedMobileRelease','submitForReview', 'automaticPublication','compileOnly','continueListenerJobId','expectedListenerUpdatedAt','listenerUpdateOnly','listenerPlatform'], cancel: ['targetJobId','expectedUpdatedAt'], reconcile: ['targetJobId','expectedUpdatedAt','verifyLegacyController','listenerInspectionOnly','sha'], build: ['sha','platform','deviceId','sourceBranch','buildMode','baselineReleaseId','deploymentTarget','hostProducerRecipeId'], canary: ['releaseId','resetPermissions','deviceId','deploymentTarget'], promote: ['releaseId','resetPermissions','deviceId','deploymentTarget'], inventory: ['channel'], sanity: ['channel','deviceId'], maintenance: ['channel','deviceId'],
    'permission-reset': ['deviceId','expectedActiveGenerationId'],
    rollback: ['deviceId', 'generationId', 'expectedActiveGenerationId', 'force'],
  };
  if (typeof value.action !== 'string' || !Object.hasOwn(fields, value.action) || typeof value.requestId !== 'string' || !idPattern.test(value.requestId)) throw new Error('Invalid command');
  const allowed = ['action', 'requestId', ...fields[value.action]];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unknown action inputs');
  for (const key of fields[value.action].filter(key => !(value.action==='reconcile'&&key==='sha')&&!['listenerInspectionOnly','hostProducerRecipeId','continueListenerJobId','expectedListenerUpdatedAt','listenerUpdateOnly','listenerPlatform','deploymentTarget','compileOnly','buildMode','baselineReleaseId','submitForReview', 'automaticPublication','pairedMobileRelease','sourceBranch','resumeFromJobId','force','resetPermissions','expectedUpdatedAt','verifyLegacyController','platform'].includes(key)&&!(key==='deviceId'&&['canary','promote','sanity'].includes(String(value.action))&&value.deviceId===undefined)&&!(value.action==='inventory'&&key==='channel'&&value.channel===undefined))) {
    if (typeof value[key] !== 'string' || !(key === 'sha' ? /^[a-f0-9]{40}$/ : idPattern).test(value[key] as string)) throw new Error('Invalid ' + key);
  }
  if ((['sanity','maintenance'].includes(String(value.action)) || value.action==='inventory'&&value.channel!==undefined) && !['canary','production'].includes(String(value.channel))) throw new Error('Invalid channel');
  if(['reconcile','cancel'].includes(String(value.action))&&(!Number.isSafeInteger(value.expectedUpdatedAt)||Number(value.expectedUpdatedAt)<1))throw Error('Invalid reconciliation revision');
  if(value.listenerInspectionOnly!==undefined&&(value.listenerInspectionOnly!==true||value.action!=='reconcile'||value.verifyLegacyController!==undefined||typeof value.sha!=='string'||!/^[a-f0-9]{40}$/.test(value.sha))||value.action==='reconcile'&&value.sha!==undefined&&value.listenerInspectionOnly!==true)throw Error('Exact read-only listener inspection source required');
  if (value.deviceId !== undefined && (typeof value.deviceId !== 'string' || !/^[a-f0-9]{16}$/.test(value.deviceId))) throw new Error('Invalid deviceId');
  if(value.action==='resource-release'&&!((value.flowId==='public-api'&&value.resourceId==='public-worker'&&value.channel==='production')||(value.flowId==='mobile'&&value.resourceId==='testflight'&&value.channel==='canary')||(value.flowId==='mobile'&&value.resourceId==='google-play'&&value.channel==='production')||(value.flowId==='web'&&['website','web-app'].includes(String(value.resourceId))&&value.channel==='production')||(value.flowId==='model-proxy'&&value.resourceId==='model-proxy'&&value.channel==='production')||(value.flowId==='downloads'&&['customer-download-mac','customer-download-win'].includes(String(value.resourceId))&&value.channel==='production')))throw Error('Resource is not connected to this flow and stage');
  if(value.action==='resource-release'&&(value.resumeFromJobId!==undefined||value.expectedUpdatedAt!==undefined)&&(value.resourceId!=='testflight'||typeof value.resumeFromJobId!=='string'||!idPattern.test(value.resumeFromJobId)||!Number.isSafeInteger(value.expectedUpdatedAt)||Number(value.expectedUpdatedAt)<1))throw Error('Invalid retained archive resume');
  if(value.listenerUpdateOnly!==undefined&&(typeof value.listenerUpdateOnly!=='boolean'||value.action!=='resource-release'||value.resourceId!=='public-worker'||value.flowId!=='public-api'||value.channel!=='production'))throw Error('Listener update requires its explicit Public API workflow');
  if(value.listenerPlatform!==undefined&&(value.listenerPlatform!=='win'||value.listenerUpdateOnly!==true||value.continueListenerJobId!==undefined||value.expectedListenerUpdatedAt!==undefined))throw Error('Windows listener platform requires its explicit non-continuation listener-only workflow');
  if((value.continueListenerJobId!==undefined||value.expectedListenerUpdatedAt!==undefined)&&(value.listenerUpdateOnly!==true||typeof value.continueListenerJobId!=='string'||!idPattern.test(value.continueListenerJobId)||!Number.isSafeInteger(value.expectedListenerUpdatedAt)||Number(value.expectedListenerUpdatedAt)<1||value.resumeFromJobId!==undefined))throw Error('Exact partial listener checkpoint required');
  if(value.pairedMobileRelease!==undefined&&(typeof value.pairedMobileRelease!=='boolean'||value.action!=='resource-release'||value.flowId!=='mobile'||!['testflight','google-play'].includes(String(value.resourceId))))throw Error('Invalid paired mobile release');
  if(value.automaticPublication!==undefined&&(typeof value.automaticPublication!=='boolean'||value.action!=='resource-release'||value.resourceId!=='testflight'||value.flowId!=='mobile'||value.channel!=='canary'||value.automaticPublication&&(value.submitForReview!==true||value.compileOnly===true||value.pairedMobileRelease===true)))throw Error('Automatic App Store publication requires an explicit iOS review release');
  if(value.submitForReview!==undefined&&(typeof value.submitForReview!=='boolean'||value.action!=='resource-release'||value.flowId!=='mobile'||value.resourceId!=='testflight'||value.channel!=='canary'||value.pairedMobileRelease===true))throw Error('Review-only submission requires an iOS staging release');
  if(value.deploymentTarget==='host-controller'&&(value.buildMode!==undefined&&value.buildMode!=='native'||value.baselineReleaseId!==undefined))throw Error('Host controllers require the shared native customer installer');
  if(value.buildMode!==undefined&&!['native','managed-shell','managed-runtime'].includes(String(value.buildMode)))throw Error('Invalid build mode');
  if(value.buildMode==='managed-runtime'?(typeof value.baselineReleaseId!=='string'||!idPattern.test(value.baselineReleaseId)):value.baselineReleaseId!==undefined)throw Error('Managed runtime requires exactly one native baseline');
  if(value.compileOnly!==undefined&&(typeof value.compileOnly!=='boolean'||value.action!=='resource-release'||value.flowId!=='mobile'||value.resourceId!=='testflight'||value.channel!=='canary'||value.compileOnly&&(value.submitForReview===true||value.pairedMobileRelease===true||value.resumeFromJobId!==undefined)))throw Error('Compilation-only checks cannot sign, publish or resume releases');
  if(value.deploymentTarget!==undefined&&!['guest-desktop','host-controller'].includes(String(value.deploymentTarget)))throw Error('Invalid deployment target');
  if(value.deploymentTarget==='host-controller'&&value.buildMode!==undefined&&value.buildMode!=='native')throw Error('Host controller requires the shared native customer installer');
  if(value.deploymentTarget==='host-controller'&&value.resetPermissions===true)throw Error('Host installer preserves guest permissions');
  if(value.hostProducerRecipeId!==undefined&&(value.action!=='build'||value.deploymentTarget!=='host-controller'||typeof value.hostProducerRecipeId!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(value.hostProducerRecipeId)))throw Error('Explicit native host recipe selection required');
  if(value.sourceBranch!==undefined)throw Error('GitHub code-only builds are retired; select a master installer revision');
  if (value.platform !== undefined && (typeof value.platform !== 'string' || !['mac','win'].includes(value.platform))) throw new Error('Invalid build platform');
  if (value.resetPermissions !== undefined && typeof value.resetPermissions !== 'boolean') throw new Error('Invalid resetPermissions');
  if(value.verifyLegacyController!==undefined&&typeof value.verifyLegacyController!=='boolean')throw Error('Invalid controller verification mode');
  if (value.force !== undefined && typeof value.force !== 'boolean') throw new Error('Invalid force');
  return value as PipelineCommand;
}
export function parseInventory(value: unknown): PipelineInventory {
  strictObject(value, ['deviceId', 'observedAt', 'supervisorPid', 'activeGenerationId', 'liveRuntimeCount', 'untrackedRuntimeCount', 'generations', 'operationState', 'deploymentOperationState', 'operationEvidence', 'legacyControllerVerification', 'computerMetrics','health']);
  if (typeof value.deviceId !== 'string' || !/^[a-f0-9]{16}$/.test(value.deviceId) ||
      !Number.isSafeInteger(value.observedAt) || Math.abs(Date.now() - Number(value.observedAt)) > 120_000 ||
      !Number.isSafeInteger(value.supervisorPid) || Number(value.supervisorPid) < 1 ||
      !Number.isSafeInteger(value.liveRuntimeCount) || Number(value.liveRuntimeCount) < 0 ||
      !Number.isSafeInteger(value.untrackedRuntimeCount) || Number(value.untrackedRuntimeCount) < 0 ||
      !(value.activeGenerationId === null || typeof value.activeGenerationId === 'string' && idPattern.test(value.activeGenerationId)) ||
      !Array.isArray(value.generations) || value.generations.length > 100) throw new Error('Invalid inventory');
  for (const generation of value.generations) {
    strictObject(generation, ['id', 'pid', 'live', 'status', 'gitCommit', 'rollbackAvailable']);
    if (typeof generation.id !== 'string' || !idPattern.test(generation.id) || typeof generation.live !== 'boolean' ||
        typeof generation.rollbackAvailable !== 'boolean' || typeof generation.status !== 'string' || generation.status.length > 32 ||
        !(generation.pid === null || Number.isSafeInteger(generation.pid) && Number(generation.pid) > 0) ||
        !(generation.gitCommit === null || typeof generation.gitCommit === 'string' && /^[a-f0-9]{40}$/.test(generation.gitCommit))) throw new Error('Invalid generation');
  }
  if(value.legacyControllerVerification!==undefined&&!['accepted','rejected','ineligible'].includes(String(value.legacyControllerVerification)))throw Error('Invalid legacy controller verification');
  if(value.operationEvidence==='guarded-controller-adoption'&&value.legacyControllerVerification!=='accepted')throw Error('Guarded adoption receipt is not accepted');
  if(value.operationEvidence!==undefined&&(!['supervisor-counter','guarded-controller-adoption'].includes(String(value.operationEvidence))||value.operationState===undefined))throw Error('Invalid operation evidence');
  if(value.operationState!==undefined&&!['idle','active'].includes(String(value.operationState)))throw Error('Invalid operation state');
  if(value.deploymentOperationState!==undefined&&(!['idle','active'].includes(String(value.deploymentOperationState))||value.operationEvidence!=='supervisor-counter'||value.operationState===undefined))throw Error('Native deployment operation evidence required');
  if(value.computerMetrics!==undefined)parseComputerMetrics(value.computerMetrics);
  const health=value.health!==undefined?parseDeviceHealth(value.health):undefined;
  if(health?.supervisorReachable&&(health.supervisorPid!==value.supervisorPid||health.activeGenerationId!==value.activeGenerationId))throw Error('Health and inventory owner mismatch');
  const generations = value.generations as Array<{ id: string; live: boolean; pid: number | null }>;
  if (new Set(generations.map(g => g.id)).size !== generations.length ||
      generations.filter(g => g.live).length !== value.liveRuntimeCount ||
      generations.some(g => g.live && g.pid === null) ||
      (value.activeGenerationId !== null && !generations.some(g => g.id === value.activeGenerationId && g.live))) throw new Error('Inconsistent inventory');
  return {...value,...(health?{health}:{})} as PipelineInventory;
}

export function parseComputerMetrics(m:unknown): components['schemas']['PipelineComputerMetrics'] {
  strictObject(m,['sampledAt','scope','platform','cpuCount','memoryTotalBytes','memoryFreeBytes','load1','diskTotalBytes','diskFreeBytes','socketCount','cpuPercent']);
  if(m.scope!=='guest'||!['darwin','win32','linux'].includes(String(m.platform))||!Number.isSafeInteger(m.sampledAt)||Math.abs(Date.now()-Number(m.sampledAt))>120000)throw Error('Invalid computer metric sample');
  for(const key of ['cpuCount','memoryTotalBytes','memoryFreeBytes','diskTotalBytes','diskFreeBytes','socketCount']){
    if(['diskTotalBytes','diskFreeBytes','socketCount'].includes(key)&&m[key]===null)continue;
    if(!Number.isSafeInteger(m[key])||Number(m[key])<(['cpuCount','memoryTotalBytes'].includes(key)?1:0))throw Error('Invalid computer metric');
  }
  if(!(m.load1===null||typeof m.load1==='number'&&Number.isFinite(m.load1)&&m.load1>=0)||Number(m.memoryFreeBytes)>Number(m.memoryTotalBytes)||m.diskFreeBytes!==null&&m.diskTotalBytes!==null&&Number(m.diskFreeBytes)>Number(m.diskTotalBytes))throw Error('Inconsistent computer metrics');
  if(m.cpuPercent!==undefined&&m.cpuPercent!==null&&(typeof m.cpuPercent!=='number'||!Number.isFinite(m.cpuPercent)||m.cpuPercent<0||m.cpuPercent>100))throw Error('Invalid CPU sample');
  return m as components['schemas']['PipelineComputerMetrics'];
}

export function parseMaintenanceRequest(value:unknown): components['schemas']['PipelineMaintenanceRequest'] {
  strictObject(value,['deviceId','taskId','runId','sessionId','requestedAt','state','diskFreeBytesBefore','minimumFreeBytes']);
  if(typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||value.state!=='requested'||value.minimumFreeBytes!==50e9||!Number.isSafeInteger(value.requestedAt)||Number(value.requestedAt)<1||Number(value.requestedAt)>Date.now()+120000||!(value.diskFreeBytesBefore===null||Number.isSafeInteger(value.diskFreeBytesBefore)&&Number(value.diskFreeBytesBefore)>=0))throw Error('Invalid maintenance request');
  for(const key of ['taskId','runId','sessionId'])if(!(key==='sessionId'&&value[key]===undefined)&&(typeof value[key]!=='string'||!idPattern.test(value[key] as string)))throw Error('Invalid maintenance task binding');
  return value as components['schemas']['PipelineMaintenanceRequest'];
}

export function parseMaintenanceCapacity(value:unknown):components['schemas']['PipelineMaintenanceCapacityReceipt'] {
  const keys=['kind','state','deviceId','physicalHost','deviceFingerprint','checkedAt','diskFreeBytes','minimumFreeBytes'];
  strictObject(value,keys);
  if(Object.keys(value).length!==keys.length||value.kind!=='aglit-native-deploy-capacity-v1'||value.state!=='capacity-satisfied'||
    typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||typeof value.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(value.physicalHost)||
    typeof value.deviceFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(value.deviceFingerprint)||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||
    value.minimumFreeBytes!==50e9||!Number.isSafeInteger(value.diskFreeBytes)||Number(value.diskFreeBytes)<50e9)throw Error('Fresh native deploy capacity required');
  return value as components['schemas']['PipelineMaintenanceCapacityReceipt'];
}

/** Runner-authenticated installation evidence; never a guest generation or model proof. */
export function parseHostControllerReceipt(value:unknown):components['schemas']['PipelineHostControllerReceipt'] {
  const keys=['kind','jobId','deviceId','physicalHost','sourceCommit','platform','checkedAt','installerSha256','installedVersion','nativeSignatureAdmitted','hostEntryAdmitted','enrollmentPreserved','vmPreserved','guestRuntimeModified','desktopVerified','modelAccountsVerified'];
  strictObject(value,keys);
  if(Object.keys(value).length!==keys.length||value.kind!=='aglit-host-controller-install-receipt-v1'||typeof value.jobId!=='string'||!idPattern.test(value.jobId)||typeof value.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(value.deviceId)||typeof value.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(value.physicalHost)||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||!['mac','win'].includes(String(value.platform))||!Number.isSafeInteger(value.checkedAt)||Math.abs(Date.now()-Number(value.checkedAt))>120000||typeof value.installerSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.installerSha256)||typeof value.installedVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(value.installedVersion)||!(value.platform==='mac'?['notarized-developer-id']:['authenticode-windows','explicit-unsigned-windows']).includes(String(value.nativeSignatureAdmitted))||['hostEntryAdmitted','enrollmentPreserved','vmPreserved'].some(key=>value[key]!==true)||['guestRuntimeModified','desktopVerified','modelAccountsVerified'].some(key=>value[key]!==false))throw Error('Closed native host installer receipt required');
  return value as components['schemas']['PipelineHostControllerReceipt'];
}

// This releases only an ended command's quarantine. Every live draining owner
// remains in inventory and continues through the unchanged retirement guards.
export function retainedWorkOnly(inventory: PipelineInventory): boolean {
  return inventory.operationState === 'active' && inventory.deploymentOperationState === 'idle' &&
    inventory.operationEvidence === 'supervisor-counter' && inventory.untrackedRuntimeCount === 0 &&
    inventory.generations.some(g => g.id === inventory.activeGenerationId && g.status === 'ready' && g.live) &&
    inventory.generations.some(g => g.id !== inventory.activeGenerationId && g.status === 'draining' && g.live) &&
    inventory.generations.every(g => g.id === inventory.activeGenerationId ||
      g.status === 'draining' && g.live || ['stopped','failed'].includes(g.status) && !g.live);
}
