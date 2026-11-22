import { Router } from 'express';
import Ajv from 'ajv';
import { container } from 'tsyringe';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { sshTunnels } from '../services/remote/ssh-tunnel-service';

const ajv = new Ajv({ strict: false });
const operations = { open: 'openSshTunnel', close: 'closeSshTunnel' } as const;
const validators = Object.fromEntries(Object.entries(operations).map(([name, operation]) => [name,
  ajv.compile({ ...RUNTIME_API_ROUTE_DEFS[operation].requestBodySchema, components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } })]));
export function createSshTunnelRouter() {
  const router = Router({ caseSensitive: true, strict: true });
  router.get('/access', (req, res) => {
    void (async () => {
      const remote = req as RemoteAccessRequest;
      if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey || !remote.remoteUser?.email)
        return res.status(403).json({ error: 'Encrypted owner viewer required' });
      if (Object.keys(req.query).some(key => key !== 'deviceId')) return res.status(400).json({ error: 'Invalid SSH discovery input' });
      const result = await sshTunnels(container.resolve(FileStorageManager)).discovery(remote.remoteUser.email);
      res.setHeader('Cache-Control', 'no-store'); return res.json(result);
    })().catch(() => { if (res.headersSent) res.destroy(); else res.status(403).json({ error: 'SSH discovery denied' }); });
  });
  // The parent owns consolidated auth, signed request replay protection and the
  // sole encrypted response writer. Employee/team/public channels are insufficient.
  for (const action of ['open', 'close'] as const) router.post('/' + action, (req, res) => {
    void (async () => {
      const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
      const token = req.get('x-aglit-remote-session');
      if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey || !remote.remoteSession || !remote.remoteUser?.email || !token)
        return res.status(403).json({ error: 'Encrypted owner viewer channel required' });
      if (Object.keys(req.query).some(key => key !== 'deviceId') || !validators[action](remote.decryptedBody ?? req.body))
        return res.status(400).json({ error: 'Invalid or unknown SSH inputs' });
      const service = sshTunnels(container.resolve(FileStorageManager));
      const result = await service.remote(action, remote.remoteUser.email, token, remote.decryptedBody ?? req.body, remote.remoteSession.signingPublicKey);
      res.setHeader('Cache-Control', 'no-store'); return res.json(result);
    })().catch(() => { if (res.headersSent) res.destroy(); else res.status(403).json({ error: 'SSH access denied or tunnel closed' }); });
  });
  return router;
}
