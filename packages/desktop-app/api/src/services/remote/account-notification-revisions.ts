import { setTimeout as sleep } from 'node:timers/promises';
import { createBearerAuthHeaders, createDesktopPublicApiClient } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';

type Owner = Awaited<ReturnType<typeof currentModelOwner>>;
type Topic = 'devices' | 'folders' | 'providers';
type Revision = { topic: Topic; phase: 'ready' | 'changed'; revision: number };
type Notice = { scope: string; revision?: Revision; reconnected?: boolean };
type Listener = (notice: Notice) => void;
type Follower = { abort: AbortController; listeners: Set<Listener>; scope?: string; revisions: Map<Topic, Revision> };
// Keep ephemeral banners separate from roster listeners. A chat event must
// neither invalidate the device cache nor be replayed to a new subscriber.
type BannerListener = (data: unknown, scope: string) => void;
const banners = new WeakMap<FileStorageManager, BannerListener>();
const followers = new WeakMap<FileStorageManager, Follower>();

/**
 * Whether this computer would have heard about a change to its account's computers or
 * teams. While the account stream is connected and has reported its devices revision,
 * `live` is true and `epoch` only moves when that revision or the account changes, so a
 * roster read at the same epoch is still current. While the stream is down `live` is
 * false and readers fall back to their short time limits. A reconnect on the same
 * revision missed nothing and keeps the epoch.
 */
type DevicesWatch = { live: boolean; epoch: number; revision?: number };
const devicesWatches = new WeakMap<FileStorageManager, DevicesWatch>();
export function accountDevicesWatch(storage: FileStorageManager): Readonly<DevicesWatch> {
  let watch = devicesWatches.get(storage);
  if (!watch) {
    watch = { live: false, epoch: 0 };
    devicesWatches.set(storage, watch);
    const state = watch;
    // Kept for the life of the process, like the folder-sync follower it shares a stream with.
    followAccountRevisions(storage, notice => {
      if (!notice.revision) { state.live = false; state.revision = undefined; state.epoch += 1; return; }
      if (notice.revision.topic !== 'devices') return;
      if (state.revision !== notice.revision.revision) state.epoch += 1;
      state.revision = notice.revision.revision;
      state.live = true;
    });
  }
  return watch;
}
function streamEnded(storage: FileStorageManager): void {
  const watch = devicesWatches.get(storage);
  if (watch) watch.live = false;
}
// One minute past the server's 15 minute stream lifetime: the server ends a
// healthy stream first, and this only catches one that went silent.
const STREAM_SESSION_MS = 16 * 60_000;
// The server writes a keepalive every 25 seconds, so three missed ones mean the
// connection is dead and a change could go unheard.
const STREAM_SILENT_MS = 90_000;
const streamUrl = () => createDesktopPublicApiClient().resolveUrl('/users/me/push/notifications/stream', {});
const accountScope = (owner: Owner, url: string) => JSON.stringify([url, owner.ownerId, owner.sessionId]);

export async function isCurrentNotificationScope(storage: FileStorageManager, scope: string) {
  return accountScope(await currentModelOwner(storage), streamUrl()) === scope;
}

export function followDesktopBanners(storage: FileStorageManager, listener: BannerListener) {
  const release = followAccountRevisions(storage, () => {});
  banners.set(storage, listener);
  return () => {
    if (banners.get(storage) === listener) banners.delete(storage);
    release();
  };
}

export function followAccountRevisions(storage: FileStorageManager, listener: Listener): () => void {
  let follower = followers.get(storage);
  if (!follower) {
    follower = { abort: new AbortController(), listeners: new Set([listener]), revisions: new Map() };
    followers.set(storage, follower);
    void follow(storage, follower);
  } else {
    const existing = follower;
    existing.listeners.add(listener);
    const { scope } = existing;
    if (scope !== undefined) {
      const revisions = [...existing.revisions.values()];
      queueMicrotask(() => {
        if (!existing.listeners.has(listener) || existing.scope !== scope) return;
        listener({ scope });
        for (const revision of revisions) {
          if (existing.revisions.get(revision.topic) === revision) listener({ scope, revision });
        }
      });
    }
  }
  const subscription = follower;
  return () => {
    if (!subscription.listeners.delete(listener)) return;
    if (!subscription.listeners.size) {
      followers.delete(storage);
      subscription.abort.abort();
    }
  };
}

async function follow(storage: FileStorageManager, follower: Follower): Promise<void> {
  const signal = follower.abort.signal;
  let failures = 0;
  let lastConnectedScope: string | undefined;
  const emit = (notice: Notice) => {
    for (const listener of follower.listeners) listener(notice);
  };
  while (!signal.aborted) {
    let connectedAt: number | undefined;
    try {
      const owner = await currentModelOwner(storage);
      const url = streamUrl();
      const scope = accountScope(owner, url);
      signal.throwIfAborted();
      if (scope !== follower.scope) {
        follower.scope = scope;
        follower.revisions.clear();
        emit({ scope });
      }
      const silent = new AbortController();
      let silence: ReturnType<typeof setTimeout> | undefined;
      const heard = () => {
        clearTimeout(silence);
        silence = setTimeout(() => silent.abort(), STREAM_SILENT_MS);
        silence.unref?.();
      };
      const sessionSignal = AbortSignal.any([signal, silent.signal, AbortSignal.timeout(STREAM_SESSION_MS)]);
      sessionSignal.addEventListener('abort', () => clearTimeout(silence), { once: true });
      heard();
      const response = await fetch(url, {
        headers: { ...createBearerAuthHeaders(owner.token), Accept: 'text/event-stream' },
        redirect: 'error', cache: 'no-store', signal: sessionSignal,
      });
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        throw Error(`Account stream unavailable (HTTP ${response.status})`);
      }
      connectedAt = Date.now();
      if (lastConnectedScope === scope) {
        follower.revisions.clear();
        emit({ scope, reconnected: true });
      }
      lastConnectedScope = scope;
      await readRevisions(response.body, async revision => {
        sessionSignal.throwIfAborted();
        if (accountScope(await currentModelOwner(storage), streamUrl()) !== scope) throw Error('Account stream scope changed');
        sessionSignal.throwIfAborted();
        follower.revisions.set(revision.topic, revision);
        emit({ scope, revision });
      }, heard, data => {
        if (!sessionSignal.aborted && follower.scope === scope) banners.get(storage)?.(data, scope);
      });
    } catch {
      if (signal.aborted) return;
    }
    // Until the next connection reports its revision, a change could go unheard.
    streamEnded(storage);
    const healthy = connectedAt !== undefined && Date.now() - connectedAt >= 25_000;
    failures = healthy ? 0 : Math.min(7, failures + 1);
    const delay = Math.min(60_000, 500 * 2 ** failures) + Math.random() * 500;
    await sleep(delay, undefined, { signal, ref: false }).catch(() => undefined);
  }
}

async function readRevisions(body: ReadableStream<Uint8Array>, onRevision: (revision: Revision) => Promise<void>,
  heard: () => void, onBanner: (data: unknown) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      heard();
      buffer += decoder.decode(chunk.value, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const lines = buffer.slice(0, separator.index).split(/\r?\n/);
        buffer = buffer.slice(separator.index + separator[0].length);
        if (lines.includes('event: desktop_notification')) {
          const data = lines.find(line => line.startsWith('data:'))?.slice(5);
          if (data && data.length <= 4096) {
            try { onBanner(JSON.parse(data)); } catch { /* Ignore malformed frames. */ }
          }
          continue;
        }
        const match = /^event: *(devices|folders|providers)_(ready|changed)$/.exec(lines.find(line => line.startsWith('event:')) ?? '');
        if (!match) continue;
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data.length > 128) continue;
        let payload: unknown;
        try { payload = JSON.parse(data); } catch { continue; }
        const revision = (payload as { revision?: unknown } | null)?.revision;
        if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0)
          await onRevision({ topic: match[1] as Topic, phase: match[2] as Revision['phase'], revision });
      }
      if (buffer.length > 256 * 1024) throw Error('Account event exceeded its size bound');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
