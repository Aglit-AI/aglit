import { createPublicKey } from 'crypto';
import type { Response } from 'express';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  revokeTrustedNotificationRecipient,
  storeTrustedNotificationRecipient,
} from '../services/remote/trusted-notification-recipient';

/** Mounted behind the consolidated signed, encrypted viewer channel boundary. */
export function notificationRecipientHandler(storage: () => FileStorageManager) {
  return async (req: RemoteAccessRequest, res: Response) => {
    const startedAt = Date.now();
    let stage = 'viewer_validation';
    console.info('[NotificationEnrollment]', { stage, outcome: 'handler_received' });
    res.once('finish', () => {
      console.info('[NotificationEnrollment]', {
        stage, status: res.statusCode, elapsedMs: Date.now() - startedAt,
        outcome: res.statusCode === 200 ? 'persisted' : 'rejected',
      });
    });
    const session = req.remoteSession;
    const userEmail = req.remoteUser?.email?.trim().toLowerCase();
    if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !session || !userEmail) {
      return res.status(401).json({ error: 'Authenticated encrypted viewer session required' });
    }
    if (session.status !== 'active' || session.userEmail.trim().toLowerCase() !== userEmail) {
      return res.status(403).json({ error: 'Account-bound viewer session required' });
    }
    stage = 'input_validation';
    const body = req.body;
    const allowed = new Set([
      'action', 'pushDeviceId', 'pushToken', 'encryptionPublicKey', 'platform', 'service',
    ]);
    const text = (value: unknown, maximum: number): value is string =>
      typeof value === 'string' && value.length > 0 && value === value.trim() &&
      value.length <= maximum;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => !allowed.has(key)) ||
        !['enroll', 'revoke'].includes(body.action) || !text(body.pushDeviceId, 200)) {
      return res.status(400).json({ error: 'Invalid or unknown notification recipient inputs' });
    }
    if (body.action === 'enroll') {
      if (!text(body.pushToken, 4096) || !text(body.encryptionPublicKey, 512) ||
          !((body.platform === 'ios' && body.service === 'apns') ||
            (body.platform === 'android' && body.service === 'fcm'))) {
        return res.status(400).json({ error: 'Incomplete notification recipient binding' });
      }
      try {
        const publicKey = createPublicKey({
          key: Buffer.from(body.encryptionPublicKey, 'base64'), format: 'der', type: 'spki',
        });
        if (publicKey.asymmetricKeyType !== 'ec' ||
            publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error();
      } catch {
        return res.status(400).json({ error: 'Notification encryption requires a P-256 key' });
      }
    } else if (Object.keys(body).some(key => key !== 'action' && key !== 'pushDeviceId')) {
      return res.status(400).json({ error: 'Revocation accepts only action and pushDeviceId' });
    }
    try {
      stage = 'persistence';
      if (body.action === 'revoke') {
        await revokeTrustedNotificationRecipient(storage(), userEmail, body.pushDeviceId);
      } else {
        await storeTrustedNotificationRecipient(storage(), {
          userEmail,
          remoteSessionId: session.sessionId,
          pushDeviceId: body.pushDeviceId,
          pushToken: body.pushToken,
          encryptionPublicKey: body.encryptionPublicKey,
          platform: body.platform,
          service: body.service,
        });
      }
      return res.json({ success: true });
    } catch {
      return res.status(503).json({ error: 'Notification recipient persistence unavailable' });
    }
  };
}
