'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { exportCodexHistory, importCodexHistory } = require('./codex-history-transfer.cjs');
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-transfer-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'source'); fs.mkdirSync(home);
  const scope = { originalDeviceId: 'device-one', employeeId: 'source', accountNamespace: 'owner-one',
    originalCodexHome: home, assertCurrent: async () => {} };
  const threadId = randomUUID(), file = path.join(home, 'rollout.jsonl');
  const tail = Buffer.from(JSON.stringify({ type: 'response_item', payload: { type: 'message',
    role: 'user', content: [{ type: 'input_text', text: 'Keep the entire history 📱' }] } }) + '\n' +
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'original-call',
      output: 'original device result and ' + threadId } }) + '\n');
  const header = { timestamp: '2026-11-14T18:00:00.000Z', type: 'session_meta',
    payload: { id: threadId, timestamp: '2026-11-14T18:00:00.000Z', cwd: '/original/workspace' } };
  const bytes = Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), tail]); fs.writeFileSync(file, bytes);
  const binding = { version: 1, ...scope, threadId, rolloutPath: file }; delete binding.assertCurrent;
  const destination = { ...scope, originalDeviceId: 'device-two', employeeId: 'destination',
    originalCodexHome: path.join(root, 'destination'), accountNamespace: 'owner-two' };
  return { scope, destination, binding, bytes, tail, file };
}
test('fork preserves every body byte and leaves the source untouched', async t => {
  const f = fixture(t), snapshot = await exportCodexHistory(f.scope, f.binding);
  const fork = await importCodexHistory(f.destination, snapshot, randomUUID());
  assert.deepEqual(fs.readFileSync(f.file), f.bytes);
  const bytes = fs.readFileSync(fork.rolloutPath);
  assert.deepEqual(bytes.subarray(bytes.indexOf(10) + 1), f.tail);
  assert.equal(fork.employeeId, 'destination'); assert.equal(fork.originalDeviceId, 'device-two');
  assert.notEqual(fork.threadId, f.binding.threadId);
  assert.deepEqual(fs.readdirSync(f.destination.originalCodexHome), ['sessions']);
});
test('retry preserves destination continuation and rejects another snapshot', async t => {
  const f = fixture(t), snapshot = await exportCodexHistory(f.scope, f.binding), id = randomUUID();
  const fork = await importCodexHistory(f.destination, snapshot, id);
  fs.appendFileSync(fork.rolloutPath, '{"type":"new-turn"}\n');
  const before = fs.readFileSync(fork.rolloutPath);
  await importCodexHistory(f.destination, snapshot, id);
  assert.deepEqual(fs.readFileSync(fork.rolloutPath), before);
  await assert.rejects(importCodexHistory(f.destination, { ...snapshot, sha256: '0'.repeat(64) }, id), /integrity/);
});
test('rejects revoked authority, wrong thread, traversal and symlinks', async t => {
  const f = fixture(t);
  await assert.rejects(exportCodexHistory({ ...f.scope, assertCurrent: async () => { throw Error('revoked'); } }, f.binding), /revoked/);
  await assert.rejects(exportCodexHistory(f.scope, { ...f.binding, threadId: randomUUID() }), /identity/);
  const linked = path.join(f.scope.originalCodexHome, 'linked.jsonl'); fs.symlinkSync(f.file, linked);
  await assert.rejects(exportCodexHistory(f.scope, { ...f.binding, rolloutPath: linked }), /path/);
  const snapshot = await exportCodexHistory(f.scope, f.binding);
  await assert.rejects(importCodexHistory(f.destination, snapshot, '../escape'), /Invalid/);
  fs.mkdirSync(f.destination.originalCodexHome);
  fs.symlinkSync(f.scope.originalCodexHome, path.join(f.destination.originalCodexHome, 'sessions'));
  await assert.rejects(importCodexHistory(f.destination, snapshot, randomUUID()), /Canonical/);
});
