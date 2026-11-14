import { Router, type Request, type Response } from 'express';
import { container } from 'tsyringe';
import { parsePipelineNativeAdmission, parsePipelineNativeAuthorizationRequest, parsePipelineNativeReceiptRead, parsePipelineNativeBindingRequest, parsePipelineNativeAuthorizationRevokeRequest, parsePipelineNativeCliAcceptanceRead } from '@aglit-ai/types/pipeline-native-execution';
import { getAuthenticatedNativePipelineRequest, resolveNativePipelinePeer } from '../middleware/native-pipeline-channel-auth';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { createHash, createPublicKey } from 'node:crypto';
import { readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveLocalAttentionOwner } from '../services/remote/notification-session-scope';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getDevicePipelineRuntime } from '../services/core/device-pipeline-runtime';
import { resolveOwnerPipelineEndpoints } from '../services/core/native-pipeline-owner-scope';

export function createNativePipelinesRouter(): Router {
  const router = Router();
  const handle = (action: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response) => { void action(req, res).catch(error => {
      if (/^(Invalid |Unsupported |Unknown )/.test(error?.message || '')) return res.status(400).json({ error: 'Invalid native pipeline input' });
      if (/(conflict|binding changed)/i.test(error?.message || '')) return res.status(409).json({ error: 'Native pipeline admission binding changed' });
      if (error?.code === 'PIPELINE_CONTROLLER_HANDOFF') {
        return res.set('Retry-After', '5').status(503).json({ error: 'Pipeline controller is recovering its execution state' });
      }
      console.error('[NativePipelines] Protected operation denied', error);
      return res.status(403).json({ error: 'Native pipeline authorization or custody denied' });
    }); };
  router.use((req, res, next) => {
    const allowed = ['/authorizations','/authorizations/revoke','/bindings'].includes(req.path) ? ['deviceId'] : [];
    if (Object.keys(req.query).some(key => !allowed.includes(key)) || Object.values(req.query).some(value => typeof value !== 'string'))
      return res.status(400).json({ error: 'Invalid native pipeline query' });
    next();
  });
  router.post('/bindings', handle(async (req, res) => {
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated source-owner management permission required' });
    const body = parsePipelineNativeBindingRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const storage = container.resolve<FileStorageManager>('StorageManager'), sourceDeviceId = getLocalSessionDeviceId();
    const actorEmail = owner.actorEmail.trim().toLowerCase();
    if (body.scopeKind === 'owner-account') {
      const account = await resolveOwnerPipelineEndpoints(storage, [sourceDeviceId, body.targetDeviceId]);
      const identity = readManagedDeviceIdentity(storage.userDataPath, sourceDeviceId);
      if (sourceDeviceId !== owner.deviceId || sourceDeviceId === body.targetDeviceId || account.email !== actorEmail ||
          createHash('sha256').update(createPublicKey(account.keys.get(sourceDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== identity.keyFingerprint)
        return res.status(403).json({ error: 'Native pipeline personal source identity denied' });
      return res.json(await getDevicePipelineRuntime().setNativeBinding({ ...body, ownerId: account.ownerId, targetKeyFingerprint: createHash('sha256').update(createPublicKey(account.keys.get(body.targetDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex'),
        sourceDeviceId, sourceKeyFingerprint: identity.keyFingerprint, actorEmail }));
    }
    return res.status(403).json({ error: 'Account-owned native pipeline binding required' });
  }));
  router.post('/authorizations/revoke', handle(async (req, res) => {
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated target-owner management permission required' });
    const body = parsePipelineNativeAuthorizationRevokeRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const storage = container.resolve<FileStorageManager>('StorageManager'), targetDeviceId = getLocalSessionDeviceId();
    const actorEmail = owner.actorEmail.trim().toLowerCase();
    const grant = await getDevicePipelineRuntime().getNativeAuthorization(body.authorizationId);
    if (grant.scopeKind === 'owner-account') {
      const account = await resolveOwnerPipelineEndpoints(storage, [targetDeviceId]);
      if (owner.deviceId !== targetDeviceId || grant.targetDeviceId !== targetDeviceId || account.ownerId !== grant.ownerId || account.email !== actorEmail || grant.actorEmail !== actorEmail)
        return res.status(403).json({ error: 'Native pipeline personal target owner mismatch' });
      return res.json(await getDevicePipelineRuntime().revokeNativeAuthorization(body.authorizationId));
    }
    if (targetDeviceId !== owner.deviceId || (await resolveLocalAttentionOwner(storage, targetDeviceId))?.trim().toLowerCase() !== actorEmail)
      return res.status(403).json({ error: 'Native pipeline target owner mismatch' });
    return res.json(await getDevicePipelineRuntime().revokeNativeAuthorization(body.authorizationId));
  }));
  router.post('/authorizations', handle(async (req, res) => {
    const principal = getAuthenticatedNativePipelineRequest(req);
    if (principal) {
      const body = parsePipelineNativeAuthorizationRequest(principal.payload);
      if (body.sourceDeviceId !== principal.sourceDeviceId || body.scopeKind !== principal.scopeKind)
        return res.status(403).json({ error: 'Native pipeline repository source mismatch' });
      return res.json(await getDevicePipelineRuntime().createNativeAuthorization({
        ...body, ownerId: principal.ownerId, targetKeyFingerprint: principal.targetKeyFingerprint,
        actorEmail: principal.targetOwnerEmail, sourceKeyFingerprint: principal.sourceKeyFingerprint,
        targetDeviceId: principal.targetDeviceId,
      }, { automatic: true }));
    }
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated target-owner management permission required' });
    const body = parsePipelineNativeAuthorizationRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const peer = await resolveNativePipelinePeer(container.resolve<FileStorageManager>('StorageManager'), body.sourceDeviceId, body.scopeKind);
    if (peer.targetDeviceId !== owner.deviceId || peer.targetOwnerEmail !== owner.actorEmail.trim().toLowerCase()) return res.status(403).json({ error: 'Native pipeline target owner mismatch' });
    return res.json(await getDevicePipelineRuntime().createNativeAuthorization({
      ...body, ownerId: peer.ownerId, targetKeyFingerprint: peer.targetKeyFingerprint, actorEmail: owner.actorEmail.trim().toLowerCase(),
      sourceKeyFingerprint: peer.sourceKeyFingerprint, targetDeviceId: peer.targetDeviceId,
    }));
  }));
  router.post('/cli-acceptance', handle(async (req,res)=>{
    const principal=getAuthenticatedNativePipelineRequest(req);
    if(!principal)return res.status(403).json({error:'Authenticated sealed native pipeline capability required'});
    const storage=container.resolve<FileStorageManager>('StorageManager');
    const identity=readManagedDeviceIdentity(storage.userDataPath,getLocalSessionDeviceId());
    return res.json(await getDevicePipelineRuntime().readCliAcceptanceProjection(parsePipelineNativeCliAcceptanceRead(principal.payload),{
      sourceDeviceId:principal.sourceDeviceId,targetDeviceId:principal.targetDeviceId,
      scopeKind:principal.scopeKind,ownerId:principal.ownerId,targetKeyFingerprint:principal.targetKeyFingerprint,sourceKeyFingerprint:principal.sourceKeyFingerprint,
      localKeyFingerprint:identity.keyFingerprint,actorEmail:principal.targetOwnerEmail,
    }));
  }));
  for (const operation of ['admissions', 'cancellations', 'receipts', 'logs'] as const) router.post('/' + operation, handle(async (req, res) => {
    const principal = getAuthenticatedNativePipelineRequest(req);
    if (!principal) return res.status(403).json({ error: 'Authenticated sealed native pipeline capability required' });
    const { payload } = principal;
    const verified = { sourceDeviceId: principal.sourceDeviceId, targetDeviceId: principal.targetDeviceId,
      scopeKind: principal.scopeKind, ownerId: principal.ownerId, targetKeyFingerprint: principal.targetKeyFingerprint, sourceKeyFingerprint: principal.sourceKeyFingerprint };
    const service = getDevicePipelineRuntime();
    const request = operation === 'admissions' || operation === 'cancellations'
      ? { kind: 'admission' as const, input: parsePipelineNativeAdmission(payload) }
      : { kind: 'receipt' as const, input: parsePipelineNativeReceiptRead(payload) };
    const grant = await service.getNativeAuthorization(request.input.authorizationId);
    if (grant.sourceDeviceId !== verified.sourceDeviceId || grant.targetDeviceId !== verified.targetDeviceId ||
        grant.ownerId !== verified.ownerId || grant.targetKeyFingerprint !== verified.targetKeyFingerprint || (grant.scopeKind === 'owner-account') !== (verified.scopeKind === 'owner-account') || grant.sourceKeyFingerprint !== verified.sourceKeyFingerprint ||
        grant.actorEmail !== principal.targetOwnerEmail)
      return res.status(403).json({ error: 'Native pipeline authorization denied' });
    if (request.kind === 'admission') return res.json(await (operation === 'cancellations'
      ? service.cancelExternalNode(request.input, verified) : service.admitExternalNode(request.input, verified)));
    const selector = request.input;
    return res.json(operation === 'receipts'
      ? await service.getExternalNodeReceipt('receiptId' in selector ? selector.receiptId : selector, { ...verified, authorizationId: selector.authorizationId })
      : await service.getExternalNodeLog('receiptId' in selector ? selector.receiptId : selector, { ...verified, authorizationId: selector.authorizationId }));
  }));
  return router;
}
