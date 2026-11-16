import type { PipelineNativeAdmission, PipelineNativeAuthorizationRequest, PipelineNativeReceiptRead, PipelineNativeBindingRequest, PipelineNativeAuthorizationRevokeRequest, PipelineNativeCliAcceptanceRead } from './generated/runtime-api-types';
export type { PipelineNativeCliAcceptanceRead, PipelineNativeCliAcceptanceProjection, PipelineNativeCliAcceptanceLocalProof, PipelineNativeAdmission, PipelineNativeAuthorizationRequest, PipelineNativeReceiptRead, PipelineNativeReceipt, PipelineNativeAuthorization, PipelineNativeLog, PipelineNativeBinding, PipelineNativeBindingRequest, PipelineNativeAuthorizationRevokeRequest } from './generated/runtime-api-types';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const id = /^[a-z0-9][a-z0-9-]{0,127}$/;
const digest = /^[a-f0-9]{64}$/;
const device = /^(?:[a-f0-9]{16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
export const isPipelineDeviceId = (value: unknown): value is string => typeof value === 'string' && device.test(value);
const text = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' && Boolean(value) && value.length <= maximum && !/[\x00-\x1f\x7f]/.test(value);
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(value, key) || typeof (value as Record<string, unknown>)[key] !== 'string'))
    throw Error('Invalid native pipeline input');
}
export function parsePipelineNativeAdmission(value: unknown): PipelineNativeAdmission {
  const kind = (value as Record<string, unknown> | null)?.kind;
  if (kind !== 'command' && kind !== 'agent') throw Error('Invalid native pipeline execution kind');
  exact(value, ['authorizationId', 'pipelineId', 'runId', 'nodeKey', 'sourceCommit', 'configRevision', 'kind', 'sourceAttemptId', ...(kind === 'command' ? ['command', 'scriptSha256'] : ['instructionSha256'])]);
  if (!uuid.test(String(value.authorizationId)) || !id.test(String(value.pipelineId)) ||
      !uuid.test(String(value.runId)) || !uuid.test(String(value.sourceAttemptId)) || !/^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63}){0,8}$/.test(String(value.nodeKey)) ||
      !/^[a-f0-9]{40}$/.test(String(value.sourceCommit)) || !digest.test(String(value.configRevision)) ||
      (kind === 'command' ? !/^[a-z0-9][a-z0-9:-]{0,127}$/.test(String(value.command)) || !digest.test(String(value.scriptSha256)) : !digest.test(String(value.instructionSha256))))
    throw Error('Invalid native pipeline admission');
  return value as unknown as PipelineNativeAdmission;
}
export function parsePipelineNativeReceiptRead(value: unknown): PipelineNativeReceiptRead {
  const lookup = value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'sourceAttemptId');
  exact(value, lookup ? ['authorizationId', 'runId', 'nodeKey', 'sourceAttemptId'] : ['authorizationId', 'receiptId']);
  if (!uuid.test(String(value.authorizationId)) || (lookup
    ? !uuid.test(String(value.runId)) || !uuid.test(String(value.sourceAttemptId)) || !/^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63}){0,8}$/.test(String(value.nodeKey))
    : !uuid.test(String(value.receiptId))))
    throw Error('Invalid native pipeline receipt selector');
  return value as unknown as PipelineNativeReceiptRead;
}
export type PipelineNativeReceiptReady = {
  authorizationId: string; pipelineId: string; runId: string; nodeKey: string; sourceAttemptId: string; receiptId: string;
};

/** A routing hint only. The controller must still read the receipt from the original runner. */
export function parsePipelineNativeReceiptReady(value: unknown): PipelineNativeReceiptReady {
  exact(value, ['authorizationId', 'pipelineId', 'runId', 'nodeKey', 'sourceAttemptId', 'receiptId']);
  if (!id.test(String(value.pipelineId)) || !uuid.test(String(value.receiptId))) throw Error('Invalid native receipt event');
  parsePipelineNativeReceiptRead({ authorizationId: value.authorizationId, runId: value.runId,
    nodeKey: value.nodeKey, sourceAttemptId: value.sourceAttemptId });
  return value as PipelineNativeReceiptReady;
}

export function parsePipelineNativeAuthorizationRequest(value: unknown): PipelineNativeAuthorizationRequest {
  exact(value, ['sourceDeviceId', 'sourcePipelineId', 'repositoryUrl', 'branch', 'configPath', 'scopeKind']);
  if (value.scopeKind !== 'owner-account') throw Error('Invalid native pipeline scope');
  if (!isPipelineDeviceId(value.sourceDeviceId) || !id.test(String(value.sourcePipelineId)) ||
      !text(value.repositoryUrl, 2048) || !text(value.branch, 200) ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value.branch) || value.branch.includes('..') || value.branch.includes('//') || value.branch.endsWith('/') || value.branch.endsWith('.lock') ||
      !text(value.configPath, 1024) || !/^(?:[a-zA-Z0-9._-]+\/)*\.aglit\/pipelines\.yaml$/.test(value.configPath) ||
      value.configPath.split('/').some(part => part === '.' || part === '..'))
    throw Error('Invalid native pipeline authorization');
  return value as unknown as PipelineNativeAuthorizationRequest;
}

export function parsePipelineNativeBindingRequest(value: unknown): PipelineNativeBindingRequest {
  const scoped = value as Record<string, unknown> | null;
  if (scoped?.scopeKind !== 'owner-account') throw Error('Invalid native pipeline scope');
  exact(value, ['sourcePipelineId','platform','targetDeviceId','authorizationId', 'scopeKind', ...(scoped && Object.prototype.hasOwnProperty.call(scoped,'nodeKey') ? ['nodeKey'] : [])]);
  if (!id.test(String(value.sourcePipelineId)) || !['darwin','win32','linux'].includes(String(value.platform)) ||
      !isPipelineDeviceId(value.targetDeviceId) ||
      value.nodeKey !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63}){0,8}$/.test(String(value.nodeKey)) ||
      !uuid.test(String(value.authorizationId))) throw Error('Invalid native pipeline binding');
  return value as unknown as PipelineNativeBindingRequest;
}

export function parsePipelineNativeAuthorizationRevokeRequest(value: unknown): PipelineNativeAuthorizationRevokeRequest {
  exact(value, ['authorizationId']);
  if (!uuid.test(String(value.authorizationId))) throw Error('Invalid native pipeline authorization');
  return value as unknown as PipelineNativeAuthorizationRevokeRequest;
}

export function parsePipelineNativeCliAcceptanceRead(value: unknown): PipelineNativeCliAcceptanceRead {
  exact(value, ['authorizationId','pipelineId','runId','nodeKey','sourceCommit','configRevision','sourceAttemptId','receiptId']);
  const {receiptId,...admission}=value;
  parsePipelineNativeAdmission({...admission,kind:'command',command:'deploy',scriptSha256:'0'.repeat(64)});
  if(!uuid.test(String(receiptId)))throw Error('Invalid native CLI acceptance selector');
  return value as unknown as PipelineNativeCliAcceptanceRead;
}
