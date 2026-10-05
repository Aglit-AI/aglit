import type {
  CloudflareRealtimeScope,
  CloudflareRealtimeSource,
} from './cloudflareRealtimeProtocol';

type PresenceScope = Pick<CloudflareRealtimeScope, 'deviceId' | 'streamId' | 'workspaceId'>;
const discoveries = new Map<string, Promise<CloudflareRealtimeSource | null>>();

const sourceFromSnapshot = (
  payload: unknown,
  scope: PresenceScope
): CloudflareRealtimeSource | null => {
  const publishers = (payload as { publishers?: unknown })?.publishers;
  if (!Array.isArray(publishers)) return null;
  for (const item of publishers) {
    if (!item || item.deviceId !== scope.deviceId || item.streamId !== scope.streamId) continue;
    if (
      typeof item.realtimeSessionId !== 'string' ||
      !item.realtimeSessionId.trim() ||
      typeof item.videoTrackName !== 'string' ||
      !item.videoTrackName.trim() ||
      typeof item.leaseExpiresAt !== 'string' ||
      !(Date.parse(item.leaseExpiresAt) > Date.now())
    )
      continue;
    return {
      publisherSessionId: item.realtimeSessionId,
      videoTrackName: item.videoTrackName,
      ...(item.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
    };
  }
  return null;
};

/** Share in-flight discovery, not stale publisher leases or long-lived idle subscriptions. */
export const waitForSharedPublisherPresence = (
  origin: string,
  scope: PresenceScope,
  timeoutMs = 12_000,
  headers: Record<string, string> = {}
): Promise<CloudflareRealtimeSource | null> => {
  // Auth is part of the cache scope; another account must perform its own authorized request.
  const key = JSON.stringify([origin, scope, Object.entries(headers).sort()]);
  const existing = discoveries.get(key);
  if (existing) return existing;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const discovery = (async () => {
    const url = new URL(
      '/remote-access/api/system/remote-desktop/realtime/publisher/presence',
      origin
    );
    url.searchParams.set('deviceId', scope.deviceId);
    url.searchParams.set('workspaceId', scope.workspaceId);
    url.searchParams.set('streamId', scope.streamId);
    const response = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      headers: { ...headers, Accept: 'text/event-stream' },
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Publisher discovery unavailable (${response.status})`), {
        status: response.status,
        code:
          response.status === 401 || response.status === 403
            ? 'publisher_auth_required'
            : 'publisher_discovery_failed',
      });
    }
    // Older devices can still supply an authorized initial JSON snapshot.
    if (response.headers.get('content-type')?.includes('application/json')) {
      return sourceFromSnapshot(await response.json(), scope);
    }
    if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
      throw new Error('Publisher discovery returned an unsupported response');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 256 * 1024) throw new Error('Publisher discovery frame too large');
        let match: RegExpExecArray | null;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          const lines = frame.split(/\r?\n/);
          if (!lines.includes('event: snapshot')) continue;
          const data = lines
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
          const source = sourceFromSnapshot(JSON.parse(data), scope);
          if (source) return source;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  })()
    .catch((error) => {
      if (controller.signal.aborted) return null;
      throw error;
    })
    .finally(() => {
      clearTimeout(timer);
      controller.abort();
      discoveries.delete(key);
    });
  discoveries.set(key, discovery);
  return discovery;
};
