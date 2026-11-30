import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { isReusedProviderPid } from './provider-process-identity';

test('a live unrelated process cannot retain an older provider PID registration', async () => {
  const staleObservation = Date.now() - 60_000;
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    await once(child, 'spawn');
    const { pid } = child;
    assert.ok(pid);
    const liveObservation = Date.now();
    assert.equal(await isReusedProviderPid(pid, staleObservation), true);
    assert.equal(await isReusedProviderPid(pid, liveObservation), false);
    assert.equal(await isReusedProviderPid(pid, Number.NaN), false);
  } finally {
    child.kill();
  }
});
