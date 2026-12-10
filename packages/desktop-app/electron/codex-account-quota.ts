import { createHash } from 'node:crypto';

import type { ModelAccountQuotaSnapshot } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

type Entry = {
  available: boolean;
  until: number;
  binding?: string;
  sample?: ModelAccountQuotaSnapshot;
  pending?: Promise<void>;
};

// Native-only admission state and bounded quota aggregates.
const quota = new Map<string, Entry>();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const keyFor = (ownerId: string, accountId: string) => digest(JSON.stringify([ownerId, accountId]));

export function invalidateCodexAccountQuota(ownerId: string, accountId: string, upstreamAccountId?: string): void {
  const key = keyFor(ownerId, accountId);
  const binding = upstreamAccountId === undefined ? undefined : digest(upstreamAccountId);
  const current = quota.get(key);
  if (binding !== undefined && current && current.binding !== binding) return;
  quota.set(key, { available: false, binding, until: Date.now() + 60000 });
}

/** For error messages only: the soonest time an exhausted Codex account on this computer
 * resets, from its last usage sample. Never used for admission. */
export function earliestExhaustedCodexQuotaReset(now = Date.now()): number | undefined {
  let earliest: number | undefined;
  for (const entry of quota.values()) {
    if (entry.available || !entry.sample) continue;
    const resets = entry.sample.windows.filter(window => window.usedPercent >= 100 && window.resetAt !== undefined)
      .map(window => window.resetAt!);
    const reset = resets.length ? Math.max(...resets) : undefined;
    if (reset !== undefined && reset > now && (earliest === undefined || reset < earliest)) earliest = reset;
  }
  return earliest;
}

/** A reset estimate, refreshed token or model catalog never establishes quota. */
export async function codexAccountQuotaAvailable(
  binding: { ownerId: string; accountId: string; apiKey: string; upstreamAccountId?: string },
  assertOwner: () => Promise<unknown>,
  observe?: (sample: ModelAccountQuotaSnapshot) => void,
  refreshRejectedToken?: () => Promise<string>
): Promise<boolean> {
  await assertOwner();
  const key = keyFor(binding.ownerId, binding.accountId);
  const bindingKey = digest(binding.upstreamAccountId ?? '');
  const cached = quota.get(key);
  const current = (entry: Entry) => {
    if (quota.get(key) !== entry) return false;
    if (entry.sample && observe) observe({ checkedAt: entry.sample.checkedAt, windows: entry.sample.windows.map(window => ({ ...window })) });
    return entry.available;
  };
  if (cached && (cached.binding === bindingKey || cached.binding === undefined)) {
    if (cached.pending) {
      await cached.pending;
      await assertOwner();
      return current(cached);
    }
    if (cached.until > Date.now()) return current(cached);
  }
  const entry: Entry = { available: false, until: 0, binding: bindingKey };
  if (quota.size >= 128 && !quota.has(key)) quota.delete(quota.keys().next().value!);
  quota.set(key, entry);
  entry.pending = (async () => {
    let available = false;
    let transient = false;
    let authorizationRejected = false;
    // Availability is telemetry, not account authorization. A failed refresh must
    // not turn a recently verified account into an exhausted account.
    const lastVerified = cached?.binding === bindingKey && cached.available ? cached : undefined;
    try {
      const readUsage = (token: string) => fetch('https://chatgpt.com/backend-api/wham/usage', {
        redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { authorization: 'Bearer ' + token,
          ...(binding.upstreamAccountId ? { 'ChatGPT-Account-ID': binding.upstreamAccountId } : {}) },
      });
      let response = await readUsage(binding.apiKey);
      authorizationRejected = response.status === 401 || response.status === 403;
      if (response.status === 401 && refreshRejectedToken) {
        await response.body?.cancel();
        const renewed = await refreshRejectedToken();
        await assertOwner();
        response = await readUsage(renewed);
      }
      if (!response.ok) {
        transient = response.status >= 500 || response.status === 408;
        await response.body?.cancel();
        return;
      }
      const reader = response.body?.getReader();
      if (!reader) return;
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.byteLength; if (size > 65536) return;
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      const status = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const limit = status?.rate_limit;
      const windows = [limit?.primary_window, limit?.secondary_window].filter(Boolean);
      // OpenAI's allowed/limit_reached flags decide admission. A window can read
      // 100% while the plan still admits requests (a Pro account on 2026-12-09:
      // allowed, not limit_reached, primary window at 100%, and Codex answered);
      // gating on used_percent marked every such account unavailable fleet-wide.
      const planAvailable = limit?.allowed === true && limit.limit_reached === false;
      // The plan window and prepaid credits are separate funding sources.
      const credits = status?.credits;
      const balance = typeof credits?.balance === 'string' && /^\d+(?:\.\d+)?$/.test(credits.balance)
        ? Number(credits.balance) : credits?.balance;
      const creditsAvailable = credits?.has_credits === true && credits.overage_limit_reached !== true &&
        (credits.unlimited === true || (Number.isFinite(balance) && balance > 0));
      available = planAvailable || creditsAvailable;
      const checkedAt = Date.now();
      const sample: ModelAccountQuotaSnapshot['windows'] = [];
      for (const window of windows) {
        const usedPercent = window.used_percent, windowSeconds = window.limit_window_seconds;
        if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 ||
            !Number.isSafeInteger(windowSeconds) || windowSeconds <= 0) continue;
        const rawReset = window.reset_at;
        const resetAt = Number.isSafeInteger(rawReset) && rawReset > 0
          ? rawReset < 10000000000 ? rawReset * 1000 : rawReset : undefined;
        sample.push({ usedPercent, windowSeconds,
          ...(resetAt !== undefined && resetAt <= 8640000000000000 ? { resetAt } : {}) });
      }
      if (sample.length) entry.sample = { checkedAt, windows: sample };
    } catch (error) {
      transient = error instanceof Error && (error.name === 'TimeoutError' ||
        error.name === 'AbortError' || error.message === 'fetch failed');
    }
    finally {
      if (transient && !authorizationRejected && lastVerified) {
        available = true;
        entry.sample = lastVerified.sample;
      }
      entry.available = available;
      entry.until = Date.now() + (transient ? 5000 : available ? 30000 : 60000);
      entry.pending = undefined;
    }
  })();
  await entry.pending;
  await assertOwner();
  // A concurrent quota failure or account switch supersedes an older provider response.
  return current(entry);
}
