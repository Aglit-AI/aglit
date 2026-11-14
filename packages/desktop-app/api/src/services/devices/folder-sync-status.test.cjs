'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { FolderSyncCore } = require('./folder-sync-core.cjs');

async function mesh(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-status-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ids = ['original', 'replica', 'peer'];
  const scopes = new Map(), engines = new Map();
  let now = Date.parse('2026-01-01T00:00:00Z'), unavailable = false, requests = 0; const errors = [];
  const endpoint = device_id => ({ device_id, employee_id: device_id, folder_id: 'folder', identity_fingerprint: 'a'.repeat(64) });
  const original = path.join(dir, 'original-source');
  await fs.mkdir(original);
  await fs.writeFile(path.join(original, 'shared.txt'), 'original snapshot');
  for (const id of ids) {
    const scope = { ownerId: 'owner', employeeId: id, deviceId: id };
    scopes.set(id, scope);
    const engine = new FolderSyncCore({ root: path.join(dir, id), profile: id, now: () => now,
      authorize: async () => {}, connection: async () => endpoint(id),
      selectPeers: async () => ids.filter(peer => peer !== id).map(endpoint),
      request: async (record, _operation, input) => {
        assert.ok(++requests < 300, 'The existing peer protocol must converge');
        const target = record.folder.source.device_id;
        if (target === 'original' && unavailable)
          throw Error('Private device authentication denied (HTTP 403: anywhere_access_disabled)');
        try { return await engines.get(target).exchange(scopes.get(target), { ...input, folder_id: 'folder' }, 'a'.repeat(64)); } catch (error) { errors.push({target,message:error.message}); throw error; }
      } });
    engines.set(id, engine);
    const folder = { id: 'folder', name: 'Project', enabled: true, excludes: [],
      account_group_id: '11111111-1111-4111-a111-111111111111' };
    await engine.configure(scope, [{ ...folder, ...(id === 'original'
      ? { role: 'share', path: original } : { role: 'follow', source: endpoint('original') }) }]);
  }
  const run = id => engines.get(id).run(scopes.get(id), 'folder');
  await run('peer'); await run('replica');
  const engine = engines.get('replica'), scope = scopes.get('replica');
  const location = engine.locations('replica', 'folder');
  return { engine, scope, location, errors, run: () => run('replica'),
    offline() { unavailable = true; now += 1000; }, online() { unavailable = false; now += 1000; },
    advance() { now += 1000; },
    receipt: async () => JSON.parse(await fs.readFile(location.receipt, 'utf8')),
    applyLocal: async () => {
      const record = await engine.shared(scope, 'folder');
      await engine.locked(record, context => engine.apply(record, context));
    } };
}

test('a prior peer confirmation cannot mark an unavailable configured source current', async t => {
  const replica = await mesh(t);
  const seeded = await replica.receipt();
  assert.ok(seeded.source_confirmed_at); assert.ok(seeded.peer_confirmed_at);
  replica.offline(); await replica.run();
  const denied = await replica.receipt();
  assert.equal(denied.source_unavailable, true);
  assert.equal(denied.source_confirmed_at, seeded.source_confirmed_at);
  assert.equal(denied.status, 'pending');
  const successful = { source: denied.source_confirmed_at, peer: denied.peer_confirmed_at, last: denied.last_synced_at };
  replica.advance(); await replica.applyLocal();
  const unchanged = await replica.receipt();
  assert.equal(unchanged.revision, denied.revision, 'The local manifest did not change');
  assert.equal(unchanged.status, 'pending', 'An unchanged local manifest is not proof of source catch-up');
  assert.equal(unchanged.source_unavailable, true);
  assert.deepEqual({ source: unchanged.source_confirmed_at, peer: unchanged.peer_confirmed_at, last: unchanged.last_synced_at }, successful);
});

test('a completed original-source exchange clears unavailable state and restores current', async t => {
  const replica = await mesh(t);
  const seeded = await replica.receipt();
  replica.offline(); await replica.run();
  assert.equal((await replica.receipt()).source_unavailable, true);
  replica.online(); await replica.run();
  const recovered = await replica.receipt();
  assert.equal(recovered.source_unavailable, undefined, JSON.stringify({status:recovered.status,message:recovered.message,errors:replica.errors}));
  assert.equal(recovered.status, 'current');
  assert.ok(recovered.source_confirmed_at > seeded.source_confirmed_at);
  assert.equal((await replica.engine.list(replica.scope))[0].status, 'current');
  assert.equal(await fs.readFile(path.join(replica.location.source, 'shared.txt'), 'utf8'), 'original snapshot');
});

test('canonical readback corrects a legacy current receipt without changing its saved evidence', async t => {
  const replica = await mesh(t);
  const receipt = { ...await replica.receipt(), status: 'current', source_unavailable: true };
  const saved = JSON.stringify(receipt);
  await fs.writeFile(replica.location.receipt, saved);
  const view = (await replica.engine.list(replica.scope))[0];
  assert.equal(view.status, 'pending');
  assert.match(view.message, /configured source/);
  assert.equal(view.last_synced_at, receipt.last_synced_at);
  assert.equal(await fs.readFile(replica.location.receipt, 'utf8'), saved);
});

test('canonical readback preserves a blocked peer-authentication handoff and conflicts', async t => {
  const replica = await mesh(t);
  for (const status of ['blocked', 'conflict']) {
    const receipt = { ...await replica.receipt(), status, source_unavailable: true,
      message: 'Complete the existing peer verification.', auth_challenge_id: 'existing-challenge',
      console_url: 'https://example.invalid/existing-verification', conflict_paths: status === 'conflict' ? ['shared.txt'] : [] };
    await fs.writeFile(replica.location.receipt, JSON.stringify(receipt));
    const view = (await replica.engine.list(replica.scope))[0];
    assert.equal(view.status, status); assert.equal(view.message, receipt.message);
    assert.equal(view.auth_challenge_id, receipt.auth_challenge_id);
    assert.equal(view.console_url, receipt.console_url);
    assert.deepEqual(view.conflict_paths, receipt.conflict_paths);
  }
});
