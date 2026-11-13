import type { Request, Response } from 'express';

import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  ParticipantViewedUpdates,
  ViewedUpdateConflict,
  participantReceiptKey,
} from '../services/chat/participant-viewed-updates';

/** Requires the capability minted by consolidated remote authorization. */
export const createChatViewedUpdateHandler = (storage: FileStorageManager) => {
  const updates = new ParticipantViewedUpdates(storage);
  return async (req: Request, res: Response) => {
    const scope = (req as RemoteAccessRequest).authorizedViewedUpdate;
    if (!scope) return res.status(403).json({ error: 'Authorized participant scope required' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (
        req.method !== 'GET' &&
        req.body.expectedParticipantKey !== participantReceiptKey(scope.participantEmail)
      ) {
        throw new ViewedUpdateConflict('Authenticated participant changed');
      }
      const nativeUpdate = await scope.readNativeUpdate?.();
      if (nativeUpdate) {
        const current = await updates.read(scope, scope.participantEmail);
        // Native catalogue timestamps have second precision. Preserve existing
        // message journals and their acknowledgments for the same or newer second.
        if (!current.latestRevision ||
            Math.floor(Number(current.latestRevision.slice(0, 16)) / 1000) <
              Math.floor(Date.parse(nativeUpdate.occurredAt) / 1000)) {
          await updates.recordUpdate(scope, nativeUpdate);
        }
      }
      const result =
        req.method === 'GET'
          ? await updates.read(scope, scope.participantEmail)
          : await updates.interact(
              scope,
              scope.participantEmail,
              req.body.action,
              req.body.revision
            );
      return res.json(result);
    } catch (error) {
      if (error instanceof ViewedUpdateConflict) {
        return res.status(409).json({ error: error.message });
      }
      console.error('[ChatViewedUpdate] Receipt persistence failed', error);
      return res.status(503).json({ error: 'Viewed state is unavailable' });
    }
  };
};
