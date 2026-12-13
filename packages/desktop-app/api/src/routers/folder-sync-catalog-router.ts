import { Router, type Request, type Response } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { folderSync } from '../services/devices/folder-sync-service';
import { currentModelOwner } from '../services/provider/user-model-connections';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { readEnrolledAccountDevices } from '../services/remote/personal-device-enrollment';
import { BaseRouter } from '../utils/base-router';
import { isDesktopRendererRequest } from '../utils/desktop-renderer-request';
import { validateModelOperation } from './model-connections-router';

const sameEmail = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

const accountCatalogHandler = (storage: FileStorageManager) => async (req: Request, res: Response): Promise<void> => {
  try {
    const remote = req as RemoteAccessRequest;
    const owner = await currentModelOwner(storage);
    const channel = getAuthenticatedRemoteChannel(req);
    if (channel && (!remote.remoteUser?.email || !sameEmail(owner.email, remote.remoteUser.email))) {
      res.status(403).json({ error: 'Original owner required' });
      return;
    }
    const catalog = await folderSync(storage).account.catalog();
    res.setHeader('Cache-Control', 'no-store');
    res.json(catalog);
  } catch {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) res.status(403).json({ error: 'Account projects unavailable on this computer' });
  }
};

export function registerLocalFolderSyncCatalogRoute(storage: FileStorageManager): void {
  const router = new BaseRouter({ prefix: 'folder-sync', mode: 'ipc' });
  const handler = accountCatalogHandler(storage);
  router.registerRoute({ method: 'GET', path: '/account', handler: async (req, res) => {
    if (!isDesktopRendererRequest(req)) {
      res.status(403).json({ error: 'Original Desktop renderer required' });
      return;
    }
    await handler(req, res);
  } });
}

/** Account project definitions are exchanged only between this account's enrolled
 * computers, inside the encrypted private device channel. The account service
 * relays ciphertext and keeps no project metadata. Consolidated middleware
 * authenticates and decrypts first and seals every response. */
export function createFolderSyncCatalogRouter(storage: FileStorageManager) {
  const router = Router({ caseSensitive: true, strict: true });

  router.post('/catalog', (req, res) => {
    let keyFingerprint: string | undefined;
    void (async () => {
      const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
      const token = req.get('x-aglit-remote-session');
      if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey ||
          !remote.remoteSession || !remote.remoteUser?.email || !token)
        return res.status(403).json({ error: 'Encrypted enrolled original computer required' });
      if (Object.keys(req.query).some(key => key !== 'deviceId')) return res.status(400).json({ error: 'Invalid catalog query' });
      const body = remote.decryptedBody ?? req.body;
      try { validateModelOperation('listFolderSyncCatalog', body); }
      catch { return res.status(400).json({ error: 'Invalid folder catalog request' }); }
      const owner = await currentModelOwner(storage);
      if (!sameEmail(owner.email, remote.remoteUser.email)) throw Error('Same account required');
      // The session's signing key is the requesting computer's enrolled identity.
      const session = (await container.resolve(RemoteSessionService).validateSessionToken({
        userEmail: owner.email, sessionToken: token,
      })).session;
      if (!session?.signingPublicKey || session.sessionId !== remote.remoteSession.sessionId ||
          session.signingPublicKey !== remote.remoteSession.signingPublicKey ||
          session.encryptionPublicKey !== remote.remoteSession.encryptionPublicKey)
        throw Error('Original encrypted computer session required');
      const fingerprint = createHash('sha256').update(createPublicKey({
        key: Buffer.from(session.signingPublicKey, 'base64'), format: 'der', type: 'spki',
      }).export({ type: 'spki', format: 'der' })).digest('hex');
      const peers = (await readEnrolledAccountDevices(storage, undefined, { view: 'enrollment' }))
        .filter(device => device.owned === true && device.publicKeyFingerprint === fingerprint);
      keyFingerprint = fingerprint.slice(0, 16);
      if (peers.length !== 1) throw Error('Original enrolled computer required');
      const projectId = body?.version === 2 ? body.project_id as string : undefined;
      const catalog = await folderSync(storage).account.catalogFor({ deviceId: peers[0].deviceId, fingerprint }, projectId);
      const current = await currentModelOwner(storage);
      if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Account changed');
      res.setHeader('Cache-Control', 'no-store');
      return res.json(catalog);
    })().catch(error => {
      console.warn('[folder-sync-catalog] peer catalog request denied',
        { reason: error instanceof Error ? error.message : String(error), status: 403, keyFingerprint });
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) res.status(403).json({ error: 'Folder catalog access denied' });
    });
  });

  // Owner settings view. Locally the API's own authentication applies; remotely only
  // the original account owner may read it.
  router.get('/account', accountCatalogHandler(storage));
  return router;
}
