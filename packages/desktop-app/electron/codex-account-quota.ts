import { createHash } from 'node:crypto';

// Native-only admission state. No credentials or upstream payloads are retained.
const quota = new Map<string, { available: boolean; until: number; pending?: Promise<boolean> }>();
const keyFor = (ownerId: string, accountId: string) => createHash('sha256').update(JSON.stringify([ownerId, accountId])).digest('hex');

export function invalidateCodexAccountQuota(ownerId: string, accountId: string): void {
  quota.set(keyFor(ownerId, accountId), { available: false, until: Date.now() + 60000 });
}

/** A reset estimate, refreshed token or model catalog never establishes quota. */
export async function codexAccountQuotaAvailable(binding: { ownerId: string; accountId: string; apiKey: string; upstreamAccountId?: string }, assertOwner: () => Promise<unknown>): Promise<boolean> {
  await assertOwner();
  const key = keyFor(binding.ownerId, binding.accountId), cached = quota.get(key);
  if (cached?.pending) {
    const available = await cached.pending; await assertOwner();
    return quota.get(key) === cached && available;
  }
  if (cached && cached.until > Date.now()) return cached.available;
  const entry = { available: false, until: 0, pending: undefined as Promise<boolean> | undefined };
  if (quota.size >= 128 && !quota.has(key)) quota.delete(quota.keys().next().value!);
  quota.set(key, entry);
  entry.pending = (async () => {
    let available = false;
    try {
      const response = await fetch('https://chatgpt.com/backend-api/wham/usage', {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Bearer ' + binding.apiKey,
          ...(binding.upstreamAccountId ? { 'ChatGPT-Account-ID': binding.upstreamAccountId } : {}) },
      });
      if (!response.ok) { await response.body?.cancel(); return false; }
      const reader = response.body?.getReader();
      if (!reader) return false;
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.byteLength; if (size > 65536) return false;
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      const status = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const limit = status?.rate_limit;
      const windows = [limit?.primary_window, limit?.secondary_window].filter(Boolean);
      available = limit?.allowed === true && limit.limit_reached === false && windows.length > 0 &&
        windows.every(window => typeof window.used_percent === 'number' && Number.isFinite(window.used_percent) && window.used_percent >= 0 && window.used_percent < 100);
    } catch { /* Unknown quota stays out of rotation; never probe with inference. */ }
    finally {
      entry.available = available;
      entry.until = Date.now() + (available ? 30000 : 60000);
      entry.pending = undefined;
    }
    return available;
  })();
  const available = await entry.pending;
  await assertOwner();
  // A concurrent quota failure supersedes an older successful status request.
  return quota.get(key) === entry && available;
}
