'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FolderSyncCore } = require('./folder-sync-core.cjs');

async function fixture(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-initial-peer-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const scope = { deviceId: 'follower', employeeId: 'agent', ownerId: 'owner' };
  const alias = device_id => ({ device_id, employee_id: device_id, folder_id: 'project',
    identity_fingerprint: 'a'.repeat(64) });
  const primary = alias('source');
  const peers = [primary, ...['one', 'two', 'three', 'four', 'five'].map(alias)];
  let time = 1_000_000, sourceOnline = true, alternateOnline = true;
  const calls = [];
  const engine = new FolderSyncCore({ profile: 'test', root: path.join(temp, 'state'), authorize: async () => {},
    now: () => time, selectPeers: async () => peers,
    request: async ({ folder }, _method, input) => {
      const peer = folder.source.device_id;
      calls.push({ peer, input });
      if (peer === 'source' ? !sourceOnline : !alternateOnline) throw Error('Peer offline');
      time += 6_000; // Make the real protocol yield with an unfinished frame.
      return { data: '', complete: false, idle: false, blocks: [], want_blocks: [] };
    },
  });
  const folderId = 'project';
  await engine.configure(scope, [{ id: folderId, name: 'Project', role: 'follow', enabled: true,
    excludes: [], source: primary, account_group_id: '11111111-1111-4111-8111-111111111111' }]);

  return {
    engine, calls,
    run: () => engine.run(scope, folderId),
    async holdAlternate(deviceId) {
      const record = await engine.shared(scope, folderId);
      return engine.synchronize(record, peers.find(peer => peer.device_id === deviceId));
    },
    sourceOnline(value) { sourceOnline = value; },
    alternateOnline(value) { alternateOnline = value; },
    async receipt() {
      return JSON.parse(await fs.readFile(engine.locations(scope.employeeId, folderId).receipt, 'utf8'));
    },
  };
}

test('initial clone leaves alternates untouched while the pinned source makes progress', async t => {
  const sync = await fixture(t);
  for (let pass = 0; pass < 3; pass++) await sync.run();

  assert.deepEqual(sync.calls.map(call => call.peer), ['source', 'source', 'source']);
  assert.equal(sync.engine.outbound.size, 1);
  const session = sync.calls[0].input.session_id;
  assert.ok(sync.calls.every(call => call.input.session_id === session));

  sync.sourceOnline(false);
  await sync.run();
  assert.deepEqual(sync.calls.slice(-2).map(call => call.peer), ['source', 'one']);
  sync.sourceOnline(true);
  const before = sync.calls.length;
  await sync.run();
  assert.deepEqual(sync.calls.slice(before).map(call => call.peer), ['source']);
  assert.equal(sync.calls.at(-1).input.replaces_session_id, session);
  assert.equal(sync.calls.at(-1).input.offset, 0);
  assert.equal((await sync.receipt()).initializing, true);
});

test('an offline source can resume its alternate and rotate if that alternate fails', async t => {
  const sync = await fixture(t);
  sync.sourceOnline(false);
  await sync.run();
  await sync.run();
  assert.deepEqual(sync.calls.map(call => call.peer), ['source', 'one', 'source', 'one']);
  assert.equal(sync.engine.outbound.size, 1);
  assert.equal(sync.calls[1].input.session_id, sync.calls[3].input.session_id);

  sync.alternateOnline(false);
  await sync.run();
  assert.equal(sync.engine.outbound.size, 0);
  sync.alternateOnline(true);
  await sync.run();
  assert.deepEqual(sync.calls.slice(-2).map(call => call.peer), ['source', 'two']);
});

test('a held alternate can release capacity for the pinned source without evicting other slots', async t => {
  const sync = await fixture(t);
  for (const peer of ['two', 'three', 'four', 'five']) await sync.holdAlternate(peer);
  assert.equal(sync.engine.outbound.size, 4);

  sync.alternateOnline(false);
  const beforeFallback = sync.calls.length;
  await sync.run();
  assert.deepEqual(sync.calls.slice(beforeFallback).map(call => call.peer), ['two']);
  assert.equal(sync.engine.outbound.size, 3);

  const beforeSource = sync.calls.length;
  await sync.run();
  assert.deepEqual(sync.calls.slice(beforeSource).map(call => call.peer), ['source']);
  assert.equal(sync.engine.outbound.size, 4);
});
