import type { Context } from 'hono';
import { getAuthorizedRemoteContext } from './authorized-context';

/** Short-lived Cloudflare TURN credentials for one authorized desktop viewer. */
export const REMOTE_DESKTOP_TURN_CREDENTIALS_PATH = '/remote-access/api/webrtc/turn-credentials';

const TURN_CREDENTIAL_TTL_SECONDS = 600;
const TURN_PROVIDER_TIMEOUT_MS = 5_000;
const TURN_KEY_ID_PATTERN = /^[a-f0-9]{32}$/;

export type RemoteDesktopTurnEnv = {
  /** Cloudflare Realtime TURN key id. The key secret never leaves the Public API. */
  AGLIT_REALTIME_TURN_KEY_ID?: string;
  AGLIT_REALTIME_TURN_KEY_SECRET?: string;
};

export type RemoteDesktopTurnServer = { urls: string[]; username: string; credential: string };

/** Keep only authenticated TURN relays; STUN is already supplied by the session. */
export const normalizeIssuedTurnServers = (value: unknown): RemoteDesktopTurnServer[] => {
  const servers = (value as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(servers)) return [];
  return servers.flatMap(server => {
    if (typeof server?.username !== 'string' || !server.username ||
        typeof server?.credential !== 'string' || !server.credential) return [];
    const rawUrls: unknown[] = Array.isArray(server.urls) ? server.urls : [server.urls];
    const urls = rawUrls
      .filter((url): url is string => typeof url === 'string')
      .map(url => url.trim())
      .filter(url => /^turns?:[a-z0-9.-]+\.cloudflare\.com(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url));
    return urls.length ? [{ urls, username: server.username, credential: server.credential }] : [];
  });
};

export const issueRemoteDesktopTurnServers = async (
  env: RemoteDesktopTurnEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteDesktopTurnServer[] | null> => {
  const keyId = env.AGLIT_REALTIME_TURN_KEY_ID?.trim();
  const secret = env.AGLIT_REALTIME_TURN_KEY_SECRET?.trim();
  if (!keyId || !secret || !TURN_KEY_ID_PATTERN.test(keyId)) return null;
  const response = await fetchImpl(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SECONDS }),
      signal: AbortSignal.timeout(TURN_PROVIDER_TIMEOUT_MS),
    },
  );
  if (!response.ok) throw Error(`TURN credential provider returned ${response.status}`);
  return normalizeIssuedTurnServers(await response.json());
};

export const handleRemoteDesktopTurnCredentials = async (
  c: Context,
  env: RemoteDesktopTurnEnv,
): Promise<Response> => {
  c.header('Cache-Control', 'private, no-store');
  const context = getAuthorizedRemoteContext(c);
  const deviceId = new URL(c.req.url).searchParams.get('deviceId');
  // The shared middleware already rejected devices this user cannot open.
  if (context.principal.kind !== 'human') return c.json({ error: 'Human authentication required' }, 403);
  if (!deviceId || !context.inputs.target.explicitDevice || context.deviceId !== deviceId || !context.selectedDevice) {
    return c.json({ error: 'device_forbidden' }, 403);
  }
  try {
    const iceServers = await issueRemoteDesktopTurnServers(env);
    if (iceServers === null) return c.json({ iceServers: [], configured: false });
    // Relay use is billed to Aglit; this line attributes each credential to a viewer and computer.
    console.log('[RemoteDesktopTurn] Credential issued', {
      userId: context.principal.user.id, deviceId, ttlSeconds: TURN_CREDENTIAL_TTL_SECONDS,
    });
    return c.json({ iceServers, ttlSeconds: TURN_CREDENTIAL_TTL_SECONDS, configured: true });
  } catch (error) {
    console.error('[RemoteDesktopTurn] Credential issue failed', {
      userId: context.principal.user.id, deviceId, status: 503,
      error: error instanceof Error ? error.message : String(error),
    });
    // Viewers keep their direct and host routes; a relay outage must not block them.
    return c.json({ iceServers: [], configured: true, error: 'turn_unavailable' }, 503);
  }
};
