import type { AuthorizedRemoteContext } from './authorized-context';
import { permitsPrivateSshTransport, type PrivateDeviceTransportEnv } from './private-device-transport';

export const isPrivateSshStream = (path: string) => {
  const normalized = path.split('?')[0].replace(/\/+$/, '');
  return normalized === '/ssh/stream' || normalized === '/remote-access/api/ssh/stream';
};

export const isPrivateSshOperation = (path: string) =>
  /^\/(?:remote-access\/api\/)?ssh\/(?:open|close|stream|access)$/i.test(path.split('?')[0].replace(/\/+$/, ''));

/** The context is minted by consolidated authentication; identity is the current
 * enrolled computer record. IDs/roles supplied in a request are not inputs. */
export function mayOpenPrivateSsh(
  env: PrivateDeviceTransportEnv,
  context: AuthorizedRemoteContext,
  identity: { ownerUserId: string } | null | undefined,
  deviceId: string,
): boolean {
  try {
    const principal = context.principal;
    return permitsPrivateSshTransport(env, deviceId) && principal.kind === 'human' && principal.mechanism !== 'impersonation' &&
      identity != null && identity.ownerUserId === (principal.user.registeredUserId || principal.user.id);
  } catch { return false; }
}
