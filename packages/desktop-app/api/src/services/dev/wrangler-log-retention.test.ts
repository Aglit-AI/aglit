import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { pruneWranglerLogs } from './wrangler-log-retention';

describe('Wrangler diagnostic retention', () => {
  let directory: string;
  const now = Date.now();
  const old = new Date(now - 2 * 86400_000);
  beforeEach(async () => { directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'wrangler-retention-'))); });
  afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  async function file(name: string, aged = true) {
    const target = path.join(directory, name);
    await fs.writeFile(target, 'diagnostic');
    if (aged) await fs.utimes(target, old, old);
    return target;
  }

  it('removes old diagnostics while preserving open, recent, and unrelated records', async () => {
    const retired = await file('wrangler-2026-09-01_00-00-00_000.log');
    const active = await file('wrangler-2026-09-02_00-00-00_000.log');
    const recent = await file('wrangler-2026-09-09_00-00-00_000.log', false);
    const history = await file('history.jsonl');
    const result = await pruneWranglerLogs(directory, { now, budgetBytes: 1, listOpenFiles: async () => new Set([active]) });
    expect(result.deleted).toBe(1);
    await expect(fs.stat(retired)).rejects.toMatchObject({ code: 'ENOENT' });
    for (const target of [active, recent, history]) expect((await fs.stat(target)).isFile()).toBe(true);
  });

  it('fails closed if the open-file inventory fails', async () => {
    const target = await file('wrangler-2026-09-01_00-00-00_000.log');
    expect(await pruneWranglerLogs(directory, { now, budgetBytes: 1, listOpenFiles: async () => { throw new Error('denied'); } })).toEqual({ deleted: 0, freedBytes: 0 });
    expect((await fs.stat(target)).size).toBeGreaterThan(0);
  });

  it('does not follow a diagnostic symlink', async () => {
    const history = await file('history.jsonl');
    await fs.symlink(history, path.join(directory, 'wrangler-2026-09-01_00-00-00_000.log'));
    expect(await pruneWranglerLogs(directory, { now, budgetBytes: 1, listOpenFiles: async () => new Set() })).toEqual({ deleted: 0, freedBytes: 0 });
    expect(await fs.readFile(history, 'utf8')).toBe('diagnostic');
  });
});
