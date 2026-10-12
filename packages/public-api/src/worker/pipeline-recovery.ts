import type { components } from '@aglit-ai/types/generated/public-api-types';
import { idPattern, parseInventory, strictObject, pipelineOwnedDeviceIds, type PipelineInventory, type PipelineJob } from './pipeline-contract';

export type Reconciliation = components['schemas']['PipelineReconciliation'];

export function parseReconciliation(value: unknown, target: PipelineJob, results: PipelineInventory[], allowLegacyVerification=false): Reconciliation {
  strictObject(value, ['targetJobId','expectedUpdatedAt','checkedAt','runnerState','devices']);
  if (value.targetJobId !== target.id || !idPattern.test(String(value.targetJobId)) || value.expectedUpdatedAt !== target.updatedAt ||
      !Number.isSafeInteger(value.checkedAt) || Math.abs(Date.now()-Number(value.checkedAt)) > 20_000 ||
      !['idle','active','unknown'].includes(String(value.runnerState)) || !Array.isArray(value.devices) || value.devices.length !== (target.action==='build'?0:pipelineOwnedDeviceIds(target).length)) throw Error('Invalid reconciliation receipt');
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
  return value as Reconciliation;
}

export function reconciliationOutcome(target: PipelineJob, receipt: Reconciliation, results: PipelineInventory[]): NonNullable<Reconciliation['outcome']> {
  if(target.action==='build')return receipt.runnerState==='idle'?'failed':receipt.runnerState==='active'?'active':'unknown';
  if (receipt.runnerState==='active' || receipt.devices.some(d=>d.operationState==='active')) return 'active';
  if (receipt.runnerState!=='idle' || receipt.devices.some(d=>d.operationState!=='idle') || results.length!==pipelineOwnedDeviceIds(target).length || results.some(r=>r.untrackedRuntimeCount!==0)) return results.length ? 'partial' : 'unknown';
  const succeeded = results.every(r=>r.generations.some(g=>g.id===r.activeGenerationId && g.live &&
    (target.action==='rollback'?g.id===target.generationId&&(!target.force||!r.generations.some(old=>old.id===target.expectedActiveGenerationId&&old.live)):g.gitCommit===target.sha)));
  // Side effects such as permission resets cannot be inferred from revision receipts.
  if (!['canary','promote','rollback'].includes(target.action)) return 'unknown';
  return succeeded ? 'succeeded' : 'failed';
}
