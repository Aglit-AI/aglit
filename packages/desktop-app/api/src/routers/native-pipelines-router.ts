import { Router, type Request, type Response } from 'express';
import { container } from 'tsyringe';
import { parsePipelineNativeAdmission, parsePipelineNativeAuthorizationRequest, parsePipelineNativeReceiptRead, parsePipelineNativeBindingRequest, parsePipelineNativeCliAcceptanceRead, parsePipelineNativeReceiptReady } from '@aglit-ai/types/pipeline-native-execution';
import { getAuthenticatedNativePipelineRequest } from '../middleware/native-pipeline-channel-auth';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { createHash, createPublicKey } from 'node:crypto';
import { readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getDevicePipelineRuntime } from '../services/core/device-pipeline-runtime';
import { resolveOwnerPipelineEndpoints } from '../services/core/native-pipeline-owner-scope';

export function createNativePipelinesRouter(): Router {
  const router = Router();
  const handle = (action: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response) => { void action(req, res).catch(error => {
      if (req.path === '/cli-acceptance' && (error?.pipelineOriginReadDeferred === true || error?.pipelineControllerRequestNotSent === true))
        return res.status(503).json({ error: 'Original controller is draining', code: 'PIPELINE_ORIGIN_READ_DEFERRED' });
      if (/^(Invalid |Unsupported |Unknown )/.test(error?.message || '')) return res.status(400).json({ error: 'Invalid native pipeline input' });
      if (/(conflict|binding changed)/i.test(error?.message || '')) return res.status(409).json({ error: 'Native pipeline admission binding changed' });
      // Its own controller is still activating or handing off: the caller should wait, not treat this as a denial.
      if (error?.message === 'Pipeline controller unavailable during verified handoff; inspect durable execution evidence') {
        console.warn('[NativePipelines] Runner controller is not active yet', error.message);
        return res.status(503).json({ error: 'The runner Pipeline controller is starting' });
      }
      // Activation has failed repeatedly: tell the waiting run why, in the controller's own fixed wording.
      if (typeof error?.message === 'string' && /^Pipeline controller cannot start on [^:]{1,63}: /.test(error.message) && error.message.length <= 320) {
        console.warn('[NativePipelines] Runner controller cannot start', error.message);
        return res.status(503).json({ error: error.message });
      }
      // One line: the stack is always the controller IPC peer, which keeps the real cause in its own log.
      console.error('[NativePipelines] Protected operation denied', { route: req.path, status: 403, reason: String(error?.message || error) });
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
  router.post('/authorizations/revoke', (_req, res) =>
    res.status(410).json({ error: 'Manage device access in Anywhere Access' }));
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
      }));
    }
    return res.status(403).json({ error: 'Authenticated Anywhere Access device required' });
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
  router.post('/receipt-ready', handle(async (req, res) => {
    const principal = getAuthenticatedNativePipelineRequest(req);
    if (!principal) return res.status(403).json({ error: 'Authenticated runner receipt event required' });
    const service = getDevicePipelineRuntime();
    const accepted = await service.receiveNativeReceiptReady(parsePipelineNativeReceiptReady(principal.payload), {
      sourceDeviceId: principal.sourceDeviceId, targetDeviceId: principal.targetDeviceId,
      ownerId: principal.ownerId, sourceKeyFingerprint: principal.sourceKeyFingerprint,
      targetKeyFingerprint: principal.targetKeyFingerprint, actorEmail: principal.targetOwnerEmail,
    });
    if (!accepted) return res.status(409).json({ error: 'Original native receipt binding unavailable' });
    void service.tick().catch(() => {});
    return res.json({ accepted: true });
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
