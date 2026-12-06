import { getApiBaseUrl, getRemotePublicApiAuthHeaders } from '../../../config/api';
import { resolveCloudflareRealtimePublicApiTransportBaseUrl } from './cloudflareRealtimePublicApi';
import { normalizeWebRtcViewerTurnServers } from './webRtcLiveStreamShared';

export const REMOTE_DESKTOP_TURN_CREDENTIALS_PATH = '/remote-access/api/webrtc/turn-credentials';

const REQUEST_TIMEOUT_MS = 4_000;
const REFRESH_MARGIN_MS = 120_000;
const RETRY_AFTER_EMPTY_MS = 30_000;

type CacheEntry = { expiresAt: number; servers: Promise<RTCIceServer[]> };
const cache = new Map<string, CacheEntry>();

const turnCredentialsUrl = (deviceId: string): URL => {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const base = new URL(resolveCloudflareRealtimePublicApiTransportBaseUrl(getApiBaseUrl()), origin);
  const url = new URL(REMOTE_DESKTOP_TURN_CREDENTIALS_PATH, base.origin);
  url.searchParams.set('deviceId', deviceId);
  return url;
};

/**
 * Short-lived relay credentials issued by the Public API for one authorized device.
 * The relay key never reaches this client. Failures resolve to no servers so the
 * direct and host-provided routes still run.
 */
export const fetchRemoteDesktopCloudTurnServers = (
  deviceId: string | null | undefined
): Promise<RTCIceServer[]> => {
  if (!deviceId) return Promise.resolve([]);
  const now = Date.now();
  const cached = cache.get(deviceId);
  if (cached && cached.expiresAt > now) return cached.servers;
  const entry: CacheEntry = { expiresAt: now + RETRY_AFTER_EMPTY_MS, servers: Promise.resolve([]) };
  entry.servers = (async () => {
    try {
      const response = await fetch(turnCredentialsUrl(deviceId), {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: 'application/json', ...getRemotePublicApiAuthHeaders() },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return [];
      const body = (await response.json()) as { iceServers?: unknown; ttlSeconds?: unknown };
      const servers = normalizeWebRtcViewerTurnServers(body.iceServers);
      const ttlMs = typeof body.ttlSeconds === 'number' ? body.ttlSeconds * 1000 : 0;
      if (servers.length && ttlMs > REFRESH_MARGIN_MS) entry.expiresAt = Date.now() + ttlMs - REFRESH_MARGIN_MS;
      return servers;
    } catch {
      return [];
    }
  })();
  cache.set(deviceId, entry);
  return entry.servers;
};
