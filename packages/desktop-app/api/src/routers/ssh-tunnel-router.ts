import { Router } from 'express';
import Ajv from 'ajv';
import { container } from 'tsyringe';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { FileStorageManager } from '../services/core/file-storage-manager';
import type { RemoteAccessService } from '../services/remote/remote-access-service';
import { readRemoteDeviceIdentity } from '../services/remote/remote-device-identity';
import { sshTunnels } from '../services/remote/ssh-tunnel-service';

const ajv = new Ajv({ strict: false });
const operations = { open: 'openSshTunnel', close: 'closeSshTunnel' } as const;
const validators = Object.fromEntries(Object.entries(operations).map(([name, operation]) => [name,
  ajv.compile({ ...RUNTIME_API_ROUTE_DEFS[operation].requestBodySchema, components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } })]));
const projectOpenFailures = new Map([
  ['SSH owner access denied', 'owner-access'],
  ['SSH viewer session revoked', 'viewer-session'],
  ['SSH personal device registration revoked', 'device-registration'],
  ['SSH owner registration timed out', 'registration-timeout'],
  ['Authenticated project viewer required', 'viewer-proof'],
  ['Authenticated project stream required', 'viewer-proof'],
  ['Original enrolled account computer required', 'source-enrollment'],
  ['Project is not shared with this computer', 'project-registration'],
  ['Project is unavailable from its registered source', 'project-registration'],
  ['Computer is not enrolled in the project team', 'source-team'],
  ['Project source or requesting device is not enrolled', 'project-membership'],
  ['Original project directory required', 'source-directory'],
  ['Project source directory missing', 'source-directory-missing'],
  ['Project share exited before listening', 'share-startup'],
  ['Project share closed before listening', 'share-startup'],
  ['Project share capacity reached', 'capacity'],
  ['SSH tunnel capacity reached', 'capacity'],
]);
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
      const input = remote.decryptedBody ?? req.body;
      const projectOnly = req.query.projectOnly === '1';
      if (Object.keys(req.query).some(key => key !== 'deviceId' && !(projectOnly && key === 'projectOnly')) || !validators[action](input))
        return res.status(400).json({ error: 'Invalid or unknown SSH inputs' });
      const storage = container.resolve(FileStorageManager);
      const service = sshTunnels(storage);
      const origin = action === 'open'
        ? container.resolve<RemoteAccessService>('RemoteAccessService').getPrivateStreamOrigin() : null;
      const privateStream = origin ? { origin, publicKey: (await readRemoteDeviceIdentity(storage.userDataPath)).publicKey } : undefined;
      const result = await service.remote(action, remote.remoteUser.email, token, input, remote.remoteSession.signingPublicKey, projectOnly).catch((error: unknown) => {
        if (action === 'open' && typeof (input as { project_id?: unknown } | undefined)?.project_id === 'string') {
          const reason = error instanceof Error
            ? projectOpenFailures.get(error.message) ?? (error.name === 'TimeoutError' ? 'timeout' : 'unexpected')
            : 'unexpected';
          // An unlisted failure used to log only 'unexpected', which hid why a
          // Production source refused its Windows followers (2026-12-14).
          console.warn('[SshTunnel] project open failed', reason === 'unexpected'
            ? { reason, error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : typeof error }
            : { reason });
        }
        throw error;
      });
      res.setHeader('Cache-Control', 'no-store');
      if (!('tunnel_id' in result)) return res.json(result);
      const peerRoute = await service.offerStream(result.tunnel_id).catch((error: unknown) => {
        const code = (error as NodeJS.ErrnoException)?.code;
        console.warn('[SshTunnel] Local TLS offer unavailable', code && /^[A-Z_0-9]{1,64}$/.test(code) ? code : 'UNAVAILABLE');
        return undefined;
      });
      if (!peerRoute && !privateStream) {
        await service.remote('close', remote.remoteUser.email, token, {tunnel_id:result.tunnel_id}, null, projectOnly);
        return res.status(503).json({error:'private_device_route_unavailable'});
      }
      return res.json({ ...result, privateStream, peerRoute });
    })().catch(() => { if (res.headersSent) res.destroy(); else res.status(403).json({ error: 'SSH access denied or tunnel closed' }); });
  });
  return router;
}
