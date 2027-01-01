import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

// Apply on the account host, before pool routing or issuing another lease.
// Never edit membership or the shared provider availability cache.
export async function poolEligibleAccounts(root: string, accounts: LocalModelConnection[]) {
  const codex = (account: LocalModelConnection) => /^local:codex(?::|$)/.test(account.id);
  if (!accounts.some(codex)) return accounts;
  let reserve: number;
  try {
    reserve = JSON.parse(await readFile(join(root, 'team-pool-reserve.json'), 'utf8')).remainingPercent;
    if (!Number.isInteger(reserve) || reserve < 1 || reserve > 99) throw Error('Invalid reserve');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return accounts;
    console.warn('[TeamModelAccountPool] Cannot read reserve. Holding pooled Codex accounts.');
    return accounts.filter(account => !codex(account));
  }
  return accounts.filter(account => {
    if (!codex(account)) return true;
    const sample = account.quota;
    return sample && sample.checkedAt >= Date.now() - 120_000 && sample.windows.length > 0 &&
      sample.windows.every(window => window.usedPercent >= 0 && window.usedPercent < 100 - reserve);
  });
}
