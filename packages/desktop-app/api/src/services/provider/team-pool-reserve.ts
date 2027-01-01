import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

// Apply on the account host, before pool routing or issuing another lease.
// Never edit membership or the shared provider availability cache.
export async function poolEligibleAccounts(root: string, accounts: LocalModelConnection[]) {
  if (!accounts.length) return accounts;
  let reserve: number;
  try {
    reserve = JSON.parse(await readFile(join(root, 'team-pool-reserve.json'), 'utf8')).remainingPercent;
    if (!Number.isInteger(reserve) || reserve < 1 || reserve > 99) throw Error('Invalid reserve');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return accounts;
    console.warn('[TeamModelAccountPool] Cannot read reserve. Holding pooled accounts.');
    return [];
  }
  const now = Date.now();
  return accounts.filter(account => {
    // Never latch a low reading until resetAt. Providers can reset early.
    const sample = account.quota;
    return sample && sample.checkedAt <= now && sample.checkedAt >= now - 120_000 && sample.windows.length > 0 &&
      sample.windows.every(window => Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent < 100 - reserve);
  });
}
