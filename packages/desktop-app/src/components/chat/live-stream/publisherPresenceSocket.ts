import type {
  CloudflareRealtimeScope,
  CloudflareRealtimeSource,
} from './cloudflareRealtimeProtocol';

type PresenceSocketEntry = {
  socket: WebSocket;
  publishers: CloudflareRealtimeSource[];
  waiters: Array<(source: CloudflareRealtimeSource | null) => void>;
};

const sockets = new Map<string, PresenceSocketEntry>();

const socketKey = (origin: string, deviceId: string, streamId: string): string =>
  `${origin}\u001f${deviceId}\u001f${streamId}`;

const asSource = (
  item: Record<string, unknown>,
  deviceId: string
): CloudflareRealtimeSource | null => {
  const publisherSessionId =
    typeof item.realtimeSessionId === 'string' ? item.realtimeSessionId.trim() : '';
  const videoTrackName = typeof item.videoTrackName === 'string' ? item.videoTrackName.trim() : '';
  if (!publisherSessionId || !videoTrackName || item.deviceId !== deviceId) return null;
  return {
    publisherSessionId,
    videoTrackName,
    ...(item.inputChannelMode === 'per-viewer' ? { inputChannelMode: 'per-viewer' } : {}),
  };
};

const notifyWaiters = (entry: PresenceSocketEntry, source: CloudflareRealtimeSource | null) => {
  const waiters = entry.waiters.splice(0, entry.waiters.length);
  for (const waiter of waiters) waiter(source);
};

export const peekPublisherPresence = (
  origin: string,
  scope: Pick<CloudflareRealtimeScope, 'deviceId' | 'streamId'>
): CloudflareRealtimeSource | null =>
  sockets.get(socketKey(origin, scope.deviceId, scope.streamId))?.publishers[0] ?? null;

export const waitForSharedPublisherPresence = (
  origin: string,
  scope: Pick<CloudflareRealtimeScope, 'deviceId' | 'streamId'>,
  timeoutMs = 8_000
): Promise<CloudflareRealtimeSource | null> => {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    return Promise.resolve(null);
  }
  const key = socketKey(origin, scope.deviceId, scope.streamId);
  const cached = peekPublisherPresence(origin, scope);
  if (cached) return Promise.resolve(cached);

  let entry = sockets.get(key);
  if (
    !entry ||
    entry.socket.readyState === WebSocket.CLOSING ||
    entry.socket.readyState === WebSocket.CLOSED
  ) {
    const wsUrl = new URL(
      '/remote-access/api/system/remote-desktop/realtime/publisher/presence',
      origin
    );
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.searchParams.set('deviceId', scope.deviceId);
    wsUrl.searchParams.set('streamId', scope.streamId);
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl.toString());
    } catch {
      return Promise.resolve(null);
    }
    entry = { socket, publishers: [], waiters: [] };
    sockets.set(key, entry);
    socket.addEventListener('message', event => {
      const current = sockets.get(key);
      if (!current) return;
      try {
        const payload = JSON.parse(String(event.data)) as {
          publishers?: Array<Record<string, unknown>>;
        };
        const publishers = (Array.isArray(payload.publishers) ? payload.publishers : [])
          .map(item => asSource(item, scope.deviceId))
          .filter((item): item is CloudflareRealtimeSource => Boolean(item));
        current.publishers = publishers;
        if (publishers[0]) notifyWaiters(current, publishers[0]);
      } catch {
        // ignore malformed frames
      }
    });
    socket.addEventListener('close', () => {
      const current = sockets.get(key);
      if (current?.socket === socket) {
        notifyWaiters(current, null);
        sockets.delete(key);
      }
    });
    socket.addEventListener('error', () => {
      const current = sockets.get(key);
      if (current?.socket === socket) notifyWaiters(current, null);
    });
  }

  return new Promise(resolve => {
    const current = sockets.get(key);
    if (!current) {
      resolve(null);
      return;
    }
    if (current.publishers[0]) {
      resolve(current.publishers[0]);
      return;
    }
    const timer = globalThis.setTimeout(() => {
      current.waiters = current.waiters.filter(waiter => waiter !== onReady);
      resolve(null);
    }, timeoutMs);
    const onReady = (source: CloudflareRealtimeSource | null) => {
      globalThis.clearTimeout(timer);
      resolve(source);
    };
    current.waiters.push(onReady);
  });
};
