import * as fs from 'fs';
import * as path from 'path';

/**
 * In-memory read model of per-chat files: session-config.json and the session timeline
 * (manifest and chunks).
 *
 * Chats, notifications and history admission re-read every chat's files on each request
 * (thousands of filesystem calls per page load). This keeps the raw text of each file
 * after its first read and serves later reads from memory. Callers still parse the text,
 * so a returned object is never shared or mutated across callers.
 *
 * Freshness:
 * - In-process writers (session-config-utils, session-timeline-log and its codec) call
 *   invalidateSessionFile after each write completes.
 * - One recursive watcher per storage root ("…/agents" or "…/sessions") drops entries
 *   changed by any other writer, including other processes.
 * - A read that started before an invalidation never stores its (possibly stale) text.
 * - Without a healthy watcher (unsupported platform, watcher error), nothing is cached
 *   and every read goes to the file, exactly as before.
 */
const SESSION_CONFIG_FILENAME = 'session-config.json';
const MAX_ENTRIES = 16384;
const MAX_FILE_CHARS = 2 * 1024 * 1024;
// Strings with any non-Latin-1 character take two bytes per character, so this bounds
// retained text at about 48 MB. At 96M characters the cache alone held 160+ MB of
// cold timeline chunks after half an hour (heap profile, Staging main).
const MAX_TOTAL_CHARS = 24 * 1024 * 1024;
const MAX_WATCH_RETRY_MS = 30_000;
const watchSupported = process.platform === 'darwin' || process.platform === 'win32';

type Entry = { text: string | null };
type Read = { stale: boolean };
const entries = new Map<string, Entry>();
// Reads in progress per file; an invalidation marks them stale so they never store.
const inflight = new Map<string, Set<Read>>();
const roots = new Map<string, fs.FSWatcher | null>();
type FileSubscription = { key: string; listener: () => void };
type RootSubscriptions = {
  files: Set<FileSubscription>;
  retry?: ReturnType<typeof setTimeout>;
  retryMs: number;
};
const subscriptions = new Map<string, RootSubscriptions>();
let totalChars = 0;

const storageRootOf = (filePath: string): string | null => {
  const parts = filePath.split(path.sep);
  const index = parts.lastIndexOf('sessions');
  if (index < 1 || index >= parts.length - 2) return null;
  // agents/<employee>/sessions/<id>/… → watch "…/agents".
  // sessions/<id>/… → watch "…/sessions".
  const agentsIndex = index >= 2 && parts[index - 2] === 'agents' ? index - 2 : -1;
  const rootParts = parts.slice(0, agentsIndex >= 0 ? agentsIndex + 1 : index + 1);
  return rootParts.join(path.sep) || null;
};

const forget = (key: string): void => {
  const entry = entries.get(key);
  if (!entry) return;
  totalChars -= entry.text?.length ?? 0;
  entries.delete(key);
};

const bump = (key: string): void => {
  const reads = inflight.get(key);
  if (reads) for (const read of reads) read.stale = true;
  forget(key);
};

const bumpPrefix = (directory: string): void => {
  const prefix = directory + path.sep;
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) bump(key);
  for (const key of inflight.keys()) if (key.startsWith(prefix)) bump(key);
};

const beginRead = (key: string): Read => {
  const read = { stale: false };
  let reads = inflight.get(key);
  if (!reads) inflight.set(key, reads = new Set());
  reads.add(read);
  return read;
};

const endRead = (key: string, read: Read): void => {
  const reads = inflight.get(key);
  if (!reads) return;
  reads.delete(read);
  if (reads.size === 0) inflight.delete(key);
};

function notifyFileSubscribers(root: string, changed: string): void {
  const listeners = subscriptions.get(root);
  if (!listeners) return;
  const prefix = changed + path.sep;
  for (const { key, listener } of listeners.files) {
    if (key !== changed && !key.startsWith(prefix)) continue;
    try { listener(); } catch (error) {
      console.warn('[SessionConfigCache] File change listener failed', error);
    }
  }
}

function retryRootWatch(root: string): void {
  const listeners = subscriptions.get(root);
  if (!listeners || listeners.retry) return;
  listeners.retry = setTimeout(() => {
    listeners.retry = undefined;
    if (subscriptions.get(root) !== listeners) return;
    roots.delete(root);
    if (watchRoot(root)) {
      listeners.retryMs = 1_000;
      bumpPrefix(root);
      notifyFileSubscribers(root, root);
    } else {
      listeners.retryMs = Math.min(listeners.retryMs * 2, MAX_WATCH_RETRY_MS);
      retryRootWatch(root);
    }
  }, listeners.retryMs);
  listeners.retry.unref();
}

function watchRoot(root: string): boolean {
  if (!watchSupported) return false;
  if (roots.has(root)) return roots.get(root) !== null;
  let watcher: fs.FSWatcher;
  try {
    watcher = fs.watch(root, { recursive: true, persistent: false }, (_event, name) => {
      const changed = name ? path.join(root, String(name)) : root;
      bump(changed);
      // A directory event (rename, removal) can replace files without a file event.
      // Per-chat files all have extensions; only extensionless paths are directories.
      if (!name || !path.extname(changed)) bumpPrefix(changed);
      notifyFileSubscribers(root, changed);
    });
  } catch {
    roots.set(root, null);
    return false;
  }
  const detached = () => {
    if (roots.get(root) !== watcher) return;
    roots.set(root, null);
    try { watcher.close(); } catch { /* already closed */ }
    bumpPrefix(root);
    retryRootWatch(root);
  };
  watcher.on('error', detached);
  watcher.on('close', detached);
  roots.set(root, watcher);
  return true;
}

export function subscribeToSessionFileChanges(filePath: string, listener: () => void): () => void {
  const key = path.resolve(filePath);
  const root = storageRootOf(key);
  if (!watchSupported || !root) return () => {};
  let listeners = subscriptions.get(root);
  if (!listeners) {
    listeners = { files: new Set(), retryMs: 1_000 };
    subscriptions.set(root, listeners);
  }
  const subscription = { key, listener };
  listeners.files.add(subscription);
  if (!watchRoot(root)) retryRootWatch(root);
  return () => {
    if (subscriptions.get(root) !== listeners) return;
    listeners.files.delete(subscription);
    if (listeners.files.size > 0) return;
    if (listeners.retry) clearTimeout(listeners.retry);
    subscriptions.delete(root);
  };
}

function remember(key: string, text: string | null): void {
  if (text !== null && text.length > MAX_FILE_CHARS) return;
  forget(key);
  while (entries.size > 0 && (entries.size >= MAX_ENTRIES || totalChars + (text?.length ?? 0) > MAX_TOTAL_CHARS)) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    forget(oldest);
  }
  entries.set(key, { text });
  totalChars += text?.length ?? 0;
}

const lookup = (key: string): Entry | undefined => {
  const cached = entries.get(key);
  if (cached) { entries.delete(key); entries.set(key, cached); }
  return cached;
};

/** Called by in-process writers after a per-chat file changes on disk. */
export function invalidateSessionFile(filePath: string): void {
  bump(path.resolve(filePath));
}

/** Called by in-process writers after removing or replacing a per-chat directory. */
export function invalidateSessionDirectory(directory: string): void {
  const key = path.resolve(directory);
  bump(key);
  bumpPrefix(key);
}

/**
 * Read a per-chat file's text, or null when it does not exist.
 * Other read errors are rethrown and never cached.
 */
export function readSessionFileText(filePath: string): string | null {
  const key = path.resolve(filePath);
  const cached = lookup(key);
  if (cached) return cached.text;
  const root = storageRootOf(key);
  const cacheable = root !== null && watchRoot(root);
  const read = beginRead(key);
  let text: string | null;
  try {
    text = fs.readFileSync(key, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { endRead(key, read); throw error; }
    text = null;
  }
  endRead(key, read);
  if (cacheable && !read.stale) remember(key, text);
  return text;
}

/** Async variant with the same caching and freshness rules. */
export async function readSessionFileTextAsync(filePath: string): Promise<string | null> {
  const key = path.resolve(filePath);
  const cached = lookup(key);
  if (cached) return cached.text;
  const root = storageRootOf(key);
  const cacheable = root !== null && watchRoot(root);
  const read = beginRead(key);
  let text: string | null;
  try {
    text = await fs.promises.readFile(key, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { endRead(key, read); throw error; }
    text = null;
  }
  endRead(key, read);
  if (cacheable && !read.stale) remember(key, text);
  return text;
}

const configFileOf = (configPath: string): string =>
  path.basename(configPath) === SESSION_CONFIG_FILENAME ? configPath : path.join(configPath, SESSION_CONFIG_FILENAME);

export const invalidateSessionConfigText = invalidateSessionFile;
export const readSessionConfigText = (configPath: string): string | null =>
  readSessionFileText(configFileOf(configPath));
export const readSessionConfigTextAsync = (configPath: string): Promise<string | null> =>
  readSessionFileTextAsync(configFileOf(configPath));

/** Test and shutdown hook: forget cached text and close watchers. */
export function resetSessionConfigCache(): void {
  entries.clear();
  inflight.clear();
  totalChars = 0;
  for (const listeners of subscriptions.values()) if (listeners.retry) clearTimeout(listeners.retry);
  subscriptions.clear();
  for (const watcher of roots.values()) { try { watcher?.close(); } catch { /* closed */ } }
  roots.clear();
}
