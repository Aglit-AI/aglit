import type { Request, Response } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { isPipelineDeviceId, parsePipelineNativeAdmission, parsePipelineNativeAuthorizationRequest, parsePipelineNativeReceiptRead, parsePipelineNativeCliAcceptanceRead, parsePipelineNativeReceiptReady } from '@aglit-ai/types/pipeline-native-execution';
import { openManagedDeviceEnvelope, parseManagedDeviceEnvelope } from '@aglit-ai/crypto/managed-device-request';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import { resolveLocalAttentionOwner } from '../services/remote/notification-session-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { prepareRemoteChannelResponse, admitPreparedRemoteChannel } from './remote-channel-principal';
import { resolveOwnerPipelineEndpoints, ownerPipelineEmployeeId } from '../services/core/native-pipeline-owner-scope';

const { verifyThirdPartyDeviceRequest } = require('../../../../public-api/src/worker/third-party-api/device-signature-auth') as {
  verifyThirdPartyDeviceRequest(input: Record<string, unknown>): Promise<any>;
};
const routes = /^\/remote-access\/api\/pipelines\/native\/(authorizations|admissions|cancellations|receipts|logs|cli-acceptance|receipt-ready)$/;
export type NativePipelinePeer = Readonly<{
  sourceDeviceId: string; targetDeviceId: string; scopeKind: 'owner-account'; ownerId: string; targetKeyFingerprint: string; sourceKeyFingerprint: string;
}>;
type Principal = NativePipelinePeer & { payload: unknown; targetOwnerEmail: string };
const principals = new WeakMap<Request, Principal>();
export const getAuthenticatedNativePipelineRequest = (req: Request): Principal | undefined => principals.get(req);

/** Native dispatch uses the enrolled, enabled Anywhere Access endpoints of one owner. */
export async function resolveNativePipelinePeer(storage: FileStorageManager, sourceDeviceId: string, scopeKind?: 'owner-account') {
  const targetDeviceId = getLocalSessionDeviceId();
  if (!isPipelineDeviceId(sourceDeviceId) || !isPipelineDeviceId(targetDeviceId) || sourceDeviceId === targetDeviceId)
    throw Error('Native pipeline endpoint scope denied');
  if (scopeKind !== 'owner-account') throw Error('Account-owned native pipeline binding required');
  if (!await container.resolve(SystemSettingsService).isAnywhereAccessEnabled())
    throw Error('Enable Anywhere Access on the Pipeline runner');
  {
    const owner = await resolveOwnerPipelineEndpoints(storage, [sourceDeviceId, targetDeviceId]);
    const privateKey = await fs.readFile(path.join(storage.userDataPath, 'app-rsa-key.pem'), 'utf8');
    if (!createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).equals(createPublicKey(owner.keys.get(targetDeviceId)!).export({ type: 'spki', format: 'der' })))
      throw Error('Native pipeline target identity denied');
    return { sourceDeviceId, targetDeviceId, scopeKind: 'owner-account' as const, ownerId: owner.ownerId,
      targetKeyFingerprint: createHash('sha256').update(createPublicKey(owner.keys.get(targetDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex'), keys: owner.keys, privateKey, targetOwnerEmail: owner.email,
      sourceKeyFingerprint: createHash('sha256').update(createPublicKey(owner.keys.get(sourceDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex'),
      targetEmployeeId: ownerPipelineEmployeeId(targetDeviceId) };
  }
}

export async function authenticateNativePipelineChannel(req: Request, res: Response): Promise<boolean> {
  if (principals.has(req)) return true;
  const routePath = req.originalUrl || req.url, matched = routes.exec(routePath);
  if (!matched || (!req.headers['x-aglit-device-id'] && req.body?.kind !== 'aglit-device-e2ee')) return false;
  const deny = (status: number, error: string) => { res.status(status).json({ error }); return true; };
  if (req.method !== 'POST' || req.headers['content-encoding']) return deny(400, 'Sealed native pipeline POST required');
  try {
    const rawBody = JSON.stringify(req.body);
    if (Buffer.byteLength(rawBody) > 65536) return deny(413, 'Native pipeline request exceeds bound');
    const envelope = parseManagedDeviceEnvelope(req.body);
    if (JSON.stringify(envelope) !== rawBody || envelope.method !== 'POST' || envelope.path !== routePath)
      return deny(403, 'Sealed native pipeline route mismatch');
    const peer = await resolveNativePipelinePeer(container.resolve<FileStorageManager>('StorageManager'), envelope.sourceDeviceId,
      envelope.employeeId === ownerPipelineEmployeeId(envelope.targetDeviceId) ? 'owner-account' : undefined);
    if (peer.targetDeviceId !== envelope.targetDeviceId || peer.targetEmployeeId !== envelope.employeeId)
      return deny(403, 'Sealed native pipeline destination mismatch');
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
    const signed = await verifyThirdPartyDeviceRequest({
      request: new globalThis.Request(new URL(routePath, 'https://native-pipeline.invalid'), { method: 'POST', headers }),
      expectedPath: routePath, bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedSignatureVersion: 'v1', trustedPublicKeys: peer.keys, env: {},
    });
    if (!signed.ok || signed.deviceId !== peer.sourceDeviceId)
      return deny(403, 'Native pipeline endpoint signature denied');
    const opened = openManagedDeviceEnvelope(envelope, peer.privateKey, { method: 'POST', path: routePath });
    prepareRemoteChannelResponse(req, res, { kind: 'managed-device', requestNonce: envelope.requestId,
      sealResponse: (payload, status) => opened.response(payload, status) });
    admitPreparedRemoteChannel(req);
    let payload;
    try { payload = matched[1] === 'authorizations' ? parsePipelineNativeAuthorizationRequest(opened.payload) : (matched[1] === 'admissions' || matched[1] === 'cancellations') ? parsePipelineNativeAdmission(opened.payload) : matched[1] === 'cli-acceptance' ? parsePipelineNativeCliAcceptanceRead(opened.payload) : matched[1] === 'receipt-ready' ? parsePipelineNativeReceiptReady(opened.payload) : parsePipelineNativeReceiptRead(opened.payload); }
    catch { return deny(400, 'Invalid native pipeline request'); }
    principals.set(req, Object.freeze({
      sourceDeviceId: peer.sourceDeviceId, targetDeviceId: peer.targetDeviceId,
      scopeKind: peer.scopeKind, ownerId: peer.ownerId, targetKeyFingerprint: peer.targetKeyFingerprint, sourceKeyFingerprint: peer.sourceKeyFingerprint, targetOwnerEmail: peer.targetOwnerEmail, payload,
    }));
    req.body = payload;
    return true;
  } catch { return deny(403, 'Native pipeline endpoint authorization denied'); }
}

/** Revalidate at actual admission opening, including after a durable queue wait. */
export async function revalidateNativePipelineAuthorization(grant: NativePipelinePeer & { actorEmail: string }): Promise<NativePipelinePeer> {
  const peer = await resolveNativePipelinePeer(container.resolve<FileStorageManager>('StorageManager'), grant.sourceDeviceId, grant.scopeKind);
  if (peer.sourceDeviceId !== grant.sourceDeviceId || peer.targetDeviceId !== grant.targetDeviceId ||
      ('ownerId' in peer ? peer.ownerId : undefined) !== grant.ownerId || ('targetKeyFingerprint' in peer ? peer.targetKeyFingerprint : undefined) !== grant.targetKeyFingerprint || peer.sourceKeyFingerprint !== grant.sourceKeyFingerprint ||
      peer.targetOwnerEmail !== grant.actorEmail)
    throw Error('Native pipeline owner or endpoint authorization changed');
  return { sourceDeviceId: peer.sourceDeviceId, targetDeviceId: peer.targetDeviceId,
    scopeKind: peer.scopeKind, ownerId: peer.ownerId, targetKeyFingerprint: peer.targetKeyFingerprint, sourceKeyFingerprint: peer.sourceKeyFingerprint };
}
