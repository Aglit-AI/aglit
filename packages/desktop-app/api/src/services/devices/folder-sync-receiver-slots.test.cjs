'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FolderSyncCore, hash } = require('./folder-sync-core.cjs');

const sender = 'a'.repeat(64);
const anotherSender = 'b'.repeat(64);
const partialFrame = Buffer.from('partial message').toString('base64');
const continuedOffset = Buffer.from(partialFrame, 'base64').length;

async function fixture(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-receiver-slots-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const folderId = 'project';
  const scope = { deviceId: 'device', employeeId: 'agent', ownerId: 'owner' };
  const root = path.join(temp, 'repo');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'source.txt'), 'durable source');
  let time = 1_000_000;
  const engine = new FolderSyncCore({ profile: 'test', root: path.join(temp, 'state'),
    authorize: async () => {}, now: () => time });
  await engine.configure(scope, [{ id: folderId, name: 'Project', role: 'share', enabled: true, path: root, excludes: [] }]);
  const record = await engine.shared(scope, folderId);

  return {
    advance(ms) { time += ms; },
    exchange(sessionId, input = {}, fingerprint = sender) {
      return engine.exchange(scope, { folder_id: folderId, session_id: sessionId,
        offset: 0, data: partialFrame, complete: false, want_blocks: [], blocks: [], ...input }, fingerprint);
    },
    continue(sessionId) {
      return this.exchange(sessionId, { offset: continuedOffset, data: '' });
    },
    durableHash() {
      return engine.locked(record, ({ document }) => document.entry('source.txt').entry.hash);
    },
    holdNextLock() {
      const lock = engine.locked.bind(engine);
      let started, release;
      const ready = new Promise(resolve => { started = resolve; });
      const held = new Promise(resolve => { release = resolve; });
      t.after(release);
      engine.locked = async (...args) => {
        engine.locked = lock;
        started();
        await held;
        return lock(...args);
      };
      return { ready, release };
    },
  };
}

test('a verified fresh exchange at capacity reclaims the oldest stalled receiver only', async t => {
  const sync = await fixture(t);
  const sessions = Array.from({ length: 5 }, () => randomUUID());
  for (const id of sessions.slice(0, 4)) { await sync.exchange(id); sync.advance(1); }

  sync.advance(119_995);
  await sync.continue(sessions[3]);
  await assert.rejects(sync.exchange(sessions[4]), /Synchronization/);
  sync.advance(4);
  const digest = hash('durable source');
  const admitted = await sync.exchange(sessions[4], { want_blocks: [digest] }, anotherSender);
  assert.equal(admitted.blocks[0].hash, digest);

  await assert.rejects(sync.continue(sessions[0]), /resume offset has no active session/);
  for (const id of sessions.slice(1, 4)) await sync.continue(id);
  assert.equal(await sync.durableHash(), hash('durable source'));
  await assert.rejects(sync.exchange(randomUUID()), /receiver is at capacity/);
});

test('unauthenticated, malformed and nonzero-offset frames cannot reclaim a stalled receiver', async t => {
  const sync = await fixture(t);
  const sessions = Array.from({ length: 4 }, () => randomUUID());
  for (const id of sessions) await sync.exchange(id);
  sync.advance(120_001);

  await assert.rejects(sync.exchange(randomUUID(), {}, null), /receiver is at capacity/);
  await assert.rejects(sync.exchange(randomUUID(), { data: '*' }), /message exceeds limits/);
  await assert.rejects(sync.continue(randomUUID()), /resume offset has no active session/);
  await assert.rejects(sync.exchange(sessions[0], {}, anotherSender), /belongs to another connection/);
  for (const id of sessions) await sync.continue(id);
});

test('in-flight and initializing receivers retain their slots past both idle limits', async t => {
  const sync = await fixture(t);
  const sessions = Array.from({ length: 5 }, () => randomUUID());
  await sync.exchange(sessions[0]);
  const busyLock = sync.holdNextLock();
  const busy = sync.continue(sessions[0]);
  await busyLock.ready;
  const initializingLock = sync.holdNextLock();
  const initializing = sync.exchange(sessions[1]);
  await initializingLock.ready;
  try {
    await sync.exchange(sessions[2]);
    await sync.exchange(sessions[3]);
    sync.advance(119_999);
    await sync.continue(sessions[2]);
    await sync.continue(sessions[3]);
    sync.advance(2);
    await assert.rejects(sync.exchange(sessions[4]), /receiver is at capacity/);

    sync.advance(480_000);
    await sync.exchange(sessions[4]);
    await assert.rejects(sync.continue(sessions[0]), /session is busy/);
    await assert.rejects(sync.exchange(sessions[1]), /session is busy/);
  } finally {
    busyLock.release();
    initializingLock.release();
    await Promise.all([busy, initializing]);
  }
});
