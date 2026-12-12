import type { Response } from 'express';

/**
 * Responses that are still open for a remote (Worker-verified) user: streamed chat
 * events, long reads, downloads. Authorization is checked when a request starts, so
 * revoking an account must also end the responses it already has open.
 */
type Entry = { res: Response; startedAt: number };
const live = new Map<string, Set<Entry>>();

export function trackRemoteResponse(email: string, res: Response): void {
  const key = email.trim().toLowerCase();
  if (!key || res.writableEnded || res.destroyed) return;
  const entry: Entry = { res, startedAt: Date.now() };
  let set = live.get(key);
  if (!set) live.set(key, set = new Set());
  set.add(entry);
  const remove = () => {
    set!.delete(entry);
    if (!set!.size && live.get(key) === set) live.delete(key);
  };
  res.once('close', remove);
  res.once('finish', remove);
}

export function hasLiveRemoteResponses(otherThan?: string): boolean {
  for (const [account, entries] of live) {
    if (account !== otherThan && entries.size) return true;
  }
  return false;
}

/** Ends every open response of that account that started at or before the cutoff. */
export function closeRemoteResponses(email: string, cutoffMs = Date.now()): { closed: number; failed: number } {
  const set = live.get(email.trim().toLowerCase());
  if (!set) return { closed: 0, failed: 0 };
  let closed = 0;
  let failed = 0;
  for (const entry of [...set]) {
    if (entry.startedAt > cutoffMs) continue;
    try {
      entry.res.destroy();
    } catch {
      if (!entry.res.destroyed && !entry.res.writableEnded) {
        // Leave an open response tracked for the next reconciliation.
        failed += 1;
        continue;
      }
    }
    set.delete(entry);
    closed += 1;
  }
  return { closed, failed };
}
