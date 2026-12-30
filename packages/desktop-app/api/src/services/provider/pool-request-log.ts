import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PathManager } from '../../utils/path-manager';
import type { PoolRequestEvent } from '@aglit-ai/runtime-api/node/providers/model-account-pool';

// Independent of the desktop warning threshold. Never wait on disk in the inference path.
let writes = Promise.resolve();
let queued = 0;
let nextWarning = 0;
function warn() {
  if (Date.now() < nextWarning) return;
  nextWarning = Date.now() + 60_000;
  console.warn('[ModelAccountPool] Some request diagnostics could not be saved');
}

export function logPoolRequest(event: PoolRequestEvent): void {
  if (queued >= 1024) { warn(); return; }
  const line = JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n';
  queued++;
  writes = writes.then(async () => {
    const dir = join(PathManager.getUserDataPath(), 'logs');
    const file = join(dir, 'pool-requests.jsonl');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const size = await stat(file).then(s => s.size, error => {
      if (error.code === 'ENOENT') return 0;
      throw error;
    });
    if (size + Buffer.byteLength(line) > 16 * 1024 * 1024) await rename(file, file + '.1');
    await appendFile(file, line, { mode: 0o600 });
  }).catch(warn).finally(() => { queued--; });
}
