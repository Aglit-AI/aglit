import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';

// Saved chats can expose hundreds of preview frames. Leave network capacity for
// employee authentication, chat reads and the live desktop instead of starting
// every encrypted preview download at once.
const assetReads = new IdentityBoundedQueue(3);
const deviceAssetReads = new Map<string, { queue: IdentityBoundedQueue; pending: number }>();
let assetReadSequence = 0;

export function remoteRequestPriority(path: string): { priority?: 'high' | 'low' } {
  const pathname = path.split('?')[0];
  if (pathname.endsWith('/auth')) return { priority: 'high' };
  if (pathname.endsWith('/assets/read')) return { priority: 'low' };
  return {};
}

export function scheduleRemoteAssetRead<T>(
  path: string,
  operation: () => Promise<T>,
  signal?: AbortSignal,
  deviceKey = 'selected'
): Promise<T> {
  if (!path.split('?')[0].endsWith('/assets/read')) return operation();
  // Do not coalesce identities: each request retains its own scoped auth, body
  // and cancellation. Keep the slot until encrypted JSON is read and decoded.
  let device = deviceAssetReads.get(deviceKey);
  if (!device) {
    device = { queue: new IdentityBoundedQueue(1), pending: 0 };
    deviceAssetReads.set(deviceKey, device);
  }
  const lane = device;
  lane.pending += 1;
  const identity = String(++assetReadSequence);
  // Wait outside the shared lanes: a disconnected employee can occupy only one.
  return lane.queue.run(identity, () => assetReads.run(identity, () => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Request cancelled', 'AbortError');
    }
    return operation();
  })).finally(() => {
    if (--lane.pending === 0) deviceAssetReads.delete(deviceKey);
  });
}
