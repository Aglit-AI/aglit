import { Router } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { currentModelOwner } from '../services/provider/user-model-connections';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from '../services/remote/personal-device-enrollment';
import { readNativeMemoryClientEnrollment } from '../services/remote/native-memory-client-enrollment';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { receiveTaskReassignment } from '../services/devices/task-reassignment-receiver';
import { REASSIGNMENT_PROJECT_NOT_READY } from '../services/devices/task-reassignment-project';
import { validateModelOperation } from './model-connections-router';
import { readHandoffChatForPeer } from '../services/devices/task-handoff-chat-read';
import { receiveHandoffMessage } from '../services/devices/task-handoff-message-forward';

/** Transport adapter only. The same canonical service owns tool/UI transfers.
 * Consolidated middleware authenticates/decrypts first and seals all responses. */
export function createTaskReassignmentRouter(storage: FileStorageManager) {
  const router = Router({ caseSensitive: true, strict: true });
  router.post('/task-reassignments', (req, res) => {
    const abort = new AbortController();
    const close = () => { if (!res.writableEnded) abort.abort(); };
    res.once('close', close);
    void (async () => {
      const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
      const token = req.get('x-aglit-remote-session');
      if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey ||
          !remote.remoteSession || !remote.remoteUser?.email || !token)
        return res.status(403).json({ error: 'Encrypted enrolled original computer required' });
      if (Object.keys(req.query).some(key => key !== 'deviceId')) return res.status(400).json({ error: 'Invalid transfer query' });
      const body = remote.decryptedBody ?? req.body;
      try { validateModelOperation('exchangeTaskReassignment', body); }
      catch { return res.status(400).json({ error: 'Invalid task reassignment contract' }); }
      const owner = await currentModelOwner(storage);
      let sourceDeviceId: string | undefined;
      const verifyCurrent = async () => {
        abort.signal.throwIfAborted();
        const current = await currentModelOwner(storage);
        if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
            current.email.trim().toLowerCase() !== remote.remoteUser!.email.trim().toLowerCase())
          throw Error('Task reassignment account changed');
        const session = (await container.resolve(RemoteSessionService).validateSessionToken({
          userEmail: current.email, sessionToken: token,
        })).session;
        if (!session?.signingPublicKey || session.sessionId !== remote.remoteSession!.sessionId ||
            session.signingPublicKey !== remote.remoteSession!.signingPublicKey ||
            session.encryptionPublicKey !== remote.remoteSession!.encryptionPublicKey)
          throw Error('Original encrypted computer session required');
        const fingerprint = createHash('sha256').update(createPublicKey({
          key: Buffer.from(session.signingPublicKey, 'base64'), format: 'der', type: 'spki',
        }).export({ type: 'spki', format: 'der' })).digest('hex');
        const devices = await readEnrolledAccountDevices(storage);
        const team = await personalDeviceEnrollmentTeam(storage, getLocalSessionDeviceId(), devices);
        const peers = devices.filter(device => device.publicKeyFingerprint === fingerprint &&
          team?.computers.some(peer => peer.deviceId === device.deviceId));
        // Computers sign with either their device key or a team client certificate
        // issued by that computer (same admission as employee task create).
        let source = peers.length === 1 ? peers[0].deviceId : undefined;
        if (!source && !peers.length && team) {
          let failure = 'unknown';
          const certificate = await readNativeMemoryClientEnrollment(storage, remote.remoteSession!, reason => { failure = reason; });
          const issuer = certificate && team.computers.find(peer => peer.deviceId === certificate.issuerDeviceId);
          if (issuer) source = issuer.deviceId;
          else console.warn('[TaskReassignment] Source denied: signer is neither a team computer nor an enrolled team client (' + failure + ')');
        }
        if (!source || source === getLocalSessionDeviceId() || sourceDeviceId && sourceDeviceId !== source)
          throw Error('Original enrolled source computer required');
        sourceDeviceId = source;
        abort.signal.throwIfAborted();
      };
      // Identity failures are access denials. Everything else in a transfer is a
      // destination failure and must not be reported to the source as one.
      const assertCurrent = () => verifyCurrent().catch((error: unknown) => {
        throw abort.signal.aborted ? error : Object.assign(error instanceof Error ? error : Error('Access denied'), { access: true });
      });
      await assertCurrent();
      if ((body as { operation?: unknown }).operation === 'read_chat') {
        // Team-wide hand-off view: the signer is an enrolled team computer (checked above);
        // the holder still requires the signer to be in this task's chain and the viewer
        // to be a participant of its chat.
        const read = await readHandoffChatForPeer(storage, body as Record<string, unknown>, sourceDeviceId!);
        await assertCurrent();
        res.setHeader('Cache-Control', 'no-store');
        const payload = read.body as { conversation?: unknown; code?: unknown; error?: unknown };
        if (read.status !== 200) return res.status(read.status).json({ error: payload?.error, code: payload?.code });
        const request = body as { request_id: string; task_id: string; employee_id: string; session_id: string };
        return res.json({ request_id: request.request_id, task_id: request.task_id, employee_id: request.employee_id,
          device_id: getLocalSessionDeviceId(), session_id: request.session_id, status: 'read', conversation: payload.conversation });
      }
      if ((body as { operation?: unknown }).operation === 'deliver_message') {
        // A message held on a computer that handed this task here. The signer must be in
        // this chat's hand-off chain; the message joins the chat as a typed follow-up.
        const delivered = await receiveHandoffMessage(storage, body as Record<string, unknown>, sourceDeviceId!);
        await assertCurrent();
        res.setHeader('Cache-Control', 'no-store');
        if (delivered.status !== 200) return res.status(delivered.status).json(delivered.body);
        const request = body as { request_id: string; task_id: string; employee_id: string; session_id: string };
        return res.json({ request_id: request.request_id, task_id: request.task_id, employee_id: request.employee_id,
          device_id: getLocalSessionDeviceId(), session_id: request.session_id, status: 'delivered' });
      }
      const result = await receiveTaskReassignment(storage, body, { deviceId: sourceDeviceId!, assertCurrent });
      await assertCurrent();
      res.setHeader('Cache-Control', 'no-store');
      return res.json(result);
    })().catch((error: unknown) => {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) {
        const failure = error as { status?: number; code?: string; reason?: string; access?: boolean; name?: string };
        const conflict = failure.status === 409;
        if (!conflict && !failure.access) {
          // Bounded machine code only; the full description stays in this computer's receipt.
          return void res.status(500).json({ error: 'Task reassignment failed on the destination',
            code: failure.name === 'AbortError' ? 'source_disconnected' : 'destination_failed' });
        }
        if (!conflict) console.warn('[TaskReassignment] Access denied: ' + (error instanceof Error ? error.message : String(error)));
        res.status(conflict ? 409 : 403).json({
          error: conflict ? 'Task reassignment conflict or resources unavailable' : 'Task reassignment access denied',
          ...(conflict && failure.code === REASSIGNMENT_PROJECT_NOT_READY ? { code: REASSIGNMENT_PROJECT_NOT_READY } : {}),
          ...(conflict && failure.code === 'TASK_REASSIGNMENT_CONFLICT' &&
            (failure.reason === 'capacity' || failure.reason === 'task_identity' || failure.reason === 'state')
            ? { code: 'TASK_REASSIGNMENT_CONFLICT', reason: failure.reason } : {}),
        });
      }
    }).finally(() => { abort.abort(); res.off('close', close); });
  });
  return router;
}
