import { getRuntimeAPI } from '../api/runtime-api';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';

type ChatResponse = Awaited<ReturnType<ReturnType<typeof getRuntimeAPI>['getChat']>>;
type Ref = { deviceId: string; employeeId: string; sessionId: string };

// Star buttons and the starred-chat list only need a chat's metadata (title, default star).
// Every header, dock chat and list refresh used to read it again, which flooded the device
// and queued images and notifications behind those reads. Share one read per chat briefly.
// Each read still goes through the device's normal authorization; a failure is never cached
// as access, and the cache is per signed-in account so another account never reuses it.
const METADATA_REUSE_MS = 60_000;
const FAILED_READ_REUSE_MS = 10_000;
const MAX_ENTRIES = 500;
const reads = new Map<string, { at: number; ttl: number; promise: Promise<ChatResponse> }>();

export function readChatStarMetadata(ref: Ref): Promise<ChatResponse> {
  const account = useRemoteBootstrapStore.getState().remoteAccountLabel?.trim().toLowerCase() ?? '';
  const key = JSON.stringify([account, ref.deviceId, ref.employeeId, ref.sessionId]);
  const now = Date.now();
  const cached = reads.get(key);
  if (cached && now - cached.at < cached.ttl) return cached.promise;
  if (reads.size >= MAX_ENTRIES) {
    for (const [entryKey, entry] of reads) if (now - entry.at >= entry.ttl) reads.delete(entryKey);
    if (reads.size >= MAX_ENTRIES) reads.delete(reads.keys().next().value as string);
  }
  const promise = getRuntimeAPI().getChat(
    ref.sessionId,
    ref.employeeId,
    { includeMessages: false, includeToolExecutions: false },
    ref.deviceId
  );
  const entry = { at: now, ttl: METADATA_REUSE_MS, promise };
  reads.set(key, entry);
  promise.catch(() => {
    if (reads.get(key) === entry) entry.ttl = FAILED_READ_REUSE_MS;
  });
  return promise;
}

/** A star change or revocation should be read fresh next time. */
export function clearChatStarMetadata(): void {
  reads.clear();
}
