import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders, createDesktopPublicApiClient } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import type { EnrolledAccountDevice } from './personal-device-enrollment';
import type { RemoteAccessService } from './remote-access-service';

type TeamPeer = { deviceId: string; publicKey: string };
export type TeamPeerOrigin = {
  (peer: TeamPeer): string;
  privateRoutes?: true;
};

type PrivateTeamPeer = EnrolledAccountDevice & { privateTailscaleOrigin?: string };

/** Routing is discovered through the account API; security messages and ACKs
 * travel directly to the enrolled peer through its private HTTPS listener. */
export async function teamPeerOrigins(storage: FileStorageManager, teamId: string): Promise<TeamPeerOrigin> {
  const gateway = getPublicApiBaseUrl();
  const access = container.resolve<RemoteAccessService>('RemoteAccessService');
  const policy = access.getTeamPeerTailscalePolicy();
  const currentPolicy = () => {
    if (gateway !== getPublicApiBaseUrl() || access.getTeamPeerTailscalePolicy() !== policy)
      throw Error('Team peer transport changed');
  };
  const viaGateway = () => { currentPolicy(); return gateway; };
  if (!policy || policy.origin !== new URL(gateway).origin) return viaGateway;

  const owner = await currentModelOwner(storage);
  const url = createDesktopPublicApiClient(gateway).resolveUrl('/users/me/devices', {
    view: 'enrollment', includePeerRoutes: true,
  });
  const response = await fetch(url, {
    headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Private team peer routes are unavailable');
  }
  const { devices, privatePeerRoutes } = await response.json() as {
    devices?: PrivateTeamPeer[]; privatePeerRoutes?: boolean;
  };
  const current = await currentModelOwner(storage);
  currentPolicy();
  if (owner.ownerId !== current.ownerId || owner.sessionId !== current.sessionId)
    throw Error('Team peer account changed');
  // Keep the existing private gateway while an older account server is rolling forward.
  if (privatePeerRoutes !== true) return viaGateway;
  if (!Array.isArray(devices) || devices.length > 256) throw Error('Invalid private team peer routes');

  const privateOrigin: TeamPeerOrigin = peer => {
    currentPolicy();
    const fingerprint = createHash('sha256').update(createPublicKey(peer.publicKey)
      .export({ type: 'spki', format: 'der' })).digest('hex');
    const entry = devices.find(row => row.deviceId === peer.deviceId && row.enabled === true &&
      row.employeeTeam?.id === teamId && row.publicKeyFingerprint === fingerprint);
    if (!entry?.privateTailscaleOrigin) throw Error('Enrolled team peer has no current private route');
    const route = new URL(entry.privateTailscaleOrigin);
    const suffix = '.' + policy.tailnet;
    if (route.protocol !== 'https:' || route.origin !== entry.privateTailscaleOrigin ||
        route.port !== String(policy.port) || !route.hostname.endsWith(suffix) ||
        !/^[a-z0-9-]+$/.test(route.hostname.slice(0, -suffix.length)))
      throw Error('Invalid private team peer origin');
    return route.origin;
  };
  privateOrigin.privateRoutes = true;
  return privateOrigin;
}
