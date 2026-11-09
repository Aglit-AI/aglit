import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
// Exercise actual native peers in the same disposable-process boundary as production.
test('real WebRTC audio and Codex data travel in both directions', { timeout: 20000 }, async () => {
  const result = await promisify(execFile)(process.execPath,
    ['--import', require.resolve('tsx'), path.join(__dirname, 'codex-peer.probe.cjs')],
    { timeout: 18000, windowsHide: true });
  assert.match(result.stdout, /Bidirectional WebRTC audio and data verified/);
});
