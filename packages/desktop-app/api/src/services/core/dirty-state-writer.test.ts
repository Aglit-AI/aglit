import assert from 'node:assert/strict';
import test from 'node:test';
import { DirtyStateWriter } from './dirty-state-writer.ts';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('concurrent security updates take one snapshot and await its durable write', async () => {
  const saved = deferred();
  const snapshots: string[] = [];
  const sessions: Record<string, { tokenHash: string }> = {};
  const writer = new DirtyStateWriter(async () => {
    snapshots.push(JSON.stringify(sessions));
    await saved.promise;
  });
  let completed = 0;
  const writes = Array.from({ length: 100 }, (_, index) => {
    sessions[String(index)] = { tokenHash: `synthetic-${index}` };
    writer.markDirty();
    return writer.flush().then(() => { completed++; });
  });
  await Promise.resolve();
  assert.equal(snapshots.length, 1);
  assert.equal(Object.keys(JSON.parse(snapshots[0])).length, 100);
  assert.equal(completed, 0);
  saved.resolve();
  await Promise.all(writes);
  assert.equal(completed, 100);
});

test('changes during a blocked write are coalesced into one trailing durable snapshot', async () => {
  const firstWrite = deferred();
  const trailingWrite = deferred();
  const snapshots: number[] = [];
  let state = 1;
  const writer = new DirtyStateWriter(async () => {
    snapshots.push(state);
    await (snapshots.length === 1 ? firstWrite.promise : trailingWrite.promise);
  });
  writer.markDirty();
  let completed = false;
  const first = writer.flush().then(() => { completed = true; });
  await Promise.resolve();
  const writes = Array.from({ length: 100 }, (_, index) => {
    state = index + 2;
    writer.markDirty();
    return writer.flush();
  });
  assert.deepEqual(snapshots, [1]);
  firstWrite.resolve();
  await first;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(snapshots, [1, 101]);
  assert.equal(completed, true);
  trailingWrite.resolve();
  await Promise.all([first, ...writes]);
  await writer.flush();
  assert.deepEqual(snapshots, [1, 101]);
});

test('persistence failure rejects every waiter and preserves changes for a later retry', async () => {
  const blocked = deferred();
  let writes = 0;
  let state = 'initial';
  const saved: string[] = [];
  const writer = new DirtyStateWriter(async () => {
    writes++;
    if (writes === 1) await blocked.promise;
    saved.push(state);
  });
  writer.markDirty();
  const first = writer.flush();
  await Promise.resolve();
  state = 'revoked';
  writer.markDirty();
  const second = writer.flush();
  const failures = Promise.all([
    assert.rejects(first, /database is locked/),
    assert.rejects(second, /database is locked/),
  ]);
  blocked.reject(new Error('database is locked'));
  await failures;
  await writer.flush();
  assert.equal(writes, 2);
  assert.deepEqual(saved, ['revoked']);
});
