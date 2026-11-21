// Short-lived, in-memory reuse of completed chat reads. About twenty UI surfaces
// read the same chat independently; without this each one costs the device a
// full decrypt -> load -> encrypt round trip. Nothing is persisted here, entries
// are scoped to the signed-in account, and a chat is dropped as soon as one of
// its live events arrives or a write to it is sent.
const TTL_MS = 10_000;
const MAX_ENTRIES = 64;

type Entry = { sessionId: string; value: unknown; expiresAt: number };
const entries = new Map<string, Entry>();
const generations = new Map<string, number>();
let cacheAccount: string | null = null;

const scoped = (account: string | null): void => {
  if (account === cacheAccount) return;
  entries.clear();
  generations.clear();
  cacheAccount = account;
};

/** Increments whenever a chat is invalidated, so a read that started earlier is not stored. */
export function chatReadGeneration(account: string | null, sessionId: string): number {
  scoped(account);
  return generations.get(sessionId) ?? 0;
}

export function readCachedChat<T>(account: string | null, key: string): T | undefined {
  scoped(account);
  const entry = entries.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    entries.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function rememberChatRead(
  account: string | null, key: string, sessionId: string, value: unknown, generation: number
): void {
  scoped(account);
  if (!account || (generations.get(sessionId) ?? 0) !== generation) return;
  entries.delete(key);
  entries.set(key, { sessionId, value, expiresAt: Date.now() + TTL_MS });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}

export function invalidateChatReads(sessionId: string): void {
  generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1);
  for (const [key, entry] of entries) if (entry.sessionId === sessionId) entries.delete(key);
}

const SESSION_ID_IN_PATH = /\/(?:chats|sessions)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
/** Any write that names a chat in its path makes that chat's cached reads stale. */
export function invalidateChatReadsForWrite(method: string, path: string): void {
  if (method === 'GET' || method === 'HEAD') return;
  for (const match of path.matchAll(SESSION_ID_IN_PATH)) invalidateChatReads(match[1].toLowerCase());
}
