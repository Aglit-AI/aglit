import { Router, type Request, type Response } from 'express';
import { container } from 'tsyringe';
import { parsePipelineNativeAdmission, parsePipelineNativeAuthorizationRequest, parsePipelineNativeReceiptRead, parsePipelineNativeBindingRequest, parsePipelineNativeAuthorizationRevokeRequest } from '@aglit-ai/types/pipeline-native-execution';
import { getAuthenticatedNativePipelineRequest, resolveNativePipelinePeer } from '../middleware/native-pipeline-channel-auth';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { createHash, createPublicKey } from 'node:crypto';
import { readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { employeeTeamPublicKeys } from '@aglit-ai/types/employee-task-delegation';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveWorkspaceScope } from '../services/tool/first-party-providers/system/tools/workspace-scope';
import { resolveLocalAttentionOwner } from '../services/remote/notification-session-scope';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getDevicePipelineRuntime } from '../services/core/device-pipeline-runtime';

export function createNativePipelinesRouter(): Router {
  const router = Router();
  const handle = (action: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response) => { void action(req, res).catch(error => {
      if (/^(Invalid |Unsupported |Unknown )/.test(error?.message || '')) return res.status(400).json({ error: 'Invalid native pipeline input' });
      if (/(conflict|binding changed)/i.test(error?.message || '')) return res.status(409).json({ error: 'Native pipeline admission binding changed' });
      console.error('[NativePipelines] Protected operation denied', error);
      return res.status(403).json({ error: 'Native pipeline authorization or custody denied' });
    }); };
  router.use((req, res, next) => {
    const allowed = ['/authorizations','/authorizations/revoke','/bindings'].includes(req.path) ? ['deviceId', 'workspaceId'] : [];
    if (Object.keys(req.query).some(key => !allowed.includes(key)) || Object.values(req.query).some(value => typeof value !== 'string'))
      return res.status(400).json({ error: 'Invalid native pipeline query' });
    next();
  });
  router.post('/bindings', handle(async (req, res) => {
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated source-owner management permission required' });
    const body = parsePipelineNativeBindingRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const storage = container.resolve<FileStorageManager>('StorageManager'), sourceDeviceId = getLocalSessionDeviceId();
    const scope = await resolveWorkspaceScope(storage, {});
    const actorEmail = owner.actorEmail.trim().toLowerCase();
    if (sourceDeviceId !== owner.deviceId || body.targetDeviceId === sourceDeviceId ||
        scope.workspaceId !== body.workspaceId || (await resolveLocalAttentionOwner(storage, sourceDeviceId))?.trim().toLowerCase() !== actorEmail)
      return res.status(403).json({ error: 'Native pipeline source owner mismatch' });
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, body.workspaceId, sourceDeviceId);
    const keys = employeeTeamPublicKeys(assignments), sourceKey = keys.get(sourceDeviceId);
    const identity = readManagedDeviceIdentity(storage.userDataPath, sourceDeviceId);
    if (!keys.has(body.targetDeviceId) || !sourceKey || createHash('sha256').update(createPublicKey(sourceKey).export({ type: 'spki', format: 'der' })).digest('hex') !== identity.keyFingerprint)
      return res.status(403).json({ error: 'Native pipeline enrolled endpoint identity denied' });
    return res.json(await getDevicePipelineRuntime().setNativeBinding({
      ...body, sourceDeviceId, sourceKeyFingerprint: identity.keyFingerprint, actorEmail,
    }));
  }));
  router.post('/authorizations/revoke', handle(async (req, res) => {
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated target-owner management permission required' });
    const body = parsePipelineNativeAuthorizationRevokeRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const storage = container.resolve<FileStorageManager>('StorageManager'), targetDeviceId = getLocalSessionDeviceId();
    const actorEmail = owner.actorEmail.trim().toLowerCase();
    if (targetDeviceId !== owner.deviceId || (await resolveLocalAttentionOwner(storage, targetDeviceId))?.trim().toLowerCase() !== actorEmail)
      return res.status(403).json({ error: 'Native pipeline target owner mismatch' });
    return res.json(await getDevicePipelineRuntime().revokeNativeAuthorization(body.authorizationId));
  }));
  router.post('/authorizations', handle(async (req, res) => {
    const owner = (req as RemoteAccessRequest).authorizedPipelineScope;
    if (!owner?.canManage) return res.status(403).json({ error: 'Authenticated target-owner management permission required' });
    const body = parsePipelineNativeAuthorizationRequest((req as Request & { decryptedBody?: unknown }).decryptedBody ?? req.body);
    const peer = await resolveNativePipelinePeer(container.resolve<FileStorageManager>('StorageManager'), body.sourceDeviceId);
    if (peer.targetDeviceId !== owner.deviceId || peer.targetOwnerEmail !== owner.actorEmail.trim().toLowerCase()) return res.status(403).json({ error: 'Native pipeline target owner mismatch' });
    return res.json(await getDevicePipelineRuntime().createNativeAuthorization({
      ...body, workspaceId: peer.workspaceId, actorEmail: owner.actorEmail,
      sourceKeyFingerprint: peer.sourceKeyFingerprint, targetDeviceId: peer.targetDeviceId,
    }));
  }));
  for (const operation of ['admissions', 'receipts', 'logs'] as const) router.post('/' + operation, handle(async (req, res) => {
    const principal = getAuthenticatedNativePipelineRequest(req);
    if (!principal) return res.status(403).json({ error: 'Authenticated sealed native pipeline capability required' });
    const { payload } = principal;
    const verified = { sourceDeviceId: principal.sourceDeviceId, targetDeviceId: principal.targetDeviceId,
      workspaceId: principal.workspaceId, sourceKeyFingerprint: principal.sourceKeyFingerprint };
    const service = getDevicePipelineRuntime();
    const selected = operation === 'admissions' ? parsePipelineNativeAdmission(payload) : parsePipelineNativeReceiptRead(payload);
    const grant = await service.getNativeAuthorization(selected.authorizationId);
    if (grant.sourceDeviceId !== verified.sourceDeviceId || grant.targetDeviceId !== verified.targetDeviceId ||
        grant.workspaceId !== verified.workspaceId || grant.sourceKeyFingerprint !== verified.sourceKeyFingerprint ||
        grant.actorEmail !== principal.targetOwnerEmail)
      return res.status(403).json({ error: 'Native pipeline authorization denied' });
    if (operation === 'admissions') return res.json(await service.admitExternalNode(parsePipelineNativeAdmission(payload), verified));
    const selector = parsePipelineNativeReceiptRead(payload);
    return res.json(operation === 'receipts'
      ? await service.getExternalNodeReceipt(selector.receiptId, { ...verified, authorizationId: selector.authorizationId })
      : await service.getExternalNodeLog(selector.receiptId, { ...verified, authorizationId: selector.authorizationId }));
  }));
  return router;
}
