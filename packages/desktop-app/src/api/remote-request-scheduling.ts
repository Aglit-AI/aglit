import { IdentityBoundedQueue } from '../components/chat/multi-chat/identityBoundedQueue';

// Saved chats can expose hundreds of preview frames. Leave network capacity for
// employee authentication, chat reads and the live desktop instead of starting
// every encrypted preview download at once.
const assetReads = new IdentityBoundedQueue(3);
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
  signal?: AbortSignal
): Promise<T> {
  if (!path.split('?')[0].endsWith('/assets/read')) return operation();
  // Do not coalesce identities: each request retains its own scoped auth, body
  // and cancellation. Keep the slot until encrypted JSON is read and decoded.
  return assetReads.run(String(++assetReadSequence), () => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Request cancelled', 'AbortError');
    }
    return operation();
  });
}
