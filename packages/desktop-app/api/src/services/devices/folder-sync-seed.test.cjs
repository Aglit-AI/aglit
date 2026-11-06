'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { FolderSyncCore } = require('./folder-sync-core.cjs');

function windowsCore() {
  const filename = require.resolve('./folder-sync-core.cjs');
  const module = { exports: {} };
  vm.runInNewContext(syncFs.readFileSync(filename, 'utf8'), {
    module, require: createRequire(filename), Buffer, process: { platform: 'win32' },
    setTimeout, clearTimeout, setInterval, clearInterval,
  }, { filename });
  return module.exports.FolderSyncCore;
}
async function pair(t, windows = false) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-seed-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'canonical'); await fs.mkdir(root);
  const scope = deviceId => ({ employeeId: 'employee', agentId: 'root-agent', ownerId: 'owner', deviceId });
  const sourceScope = scope('source-device'), followerScope = scope('follower-device');
  const endpoint = device_id => ({ device_id, agent_id: 'root-agent', folder_id: 'folder', identity_fingerprint: 'a'.repeat(64) });
  let source, follower, requests = 0;
  const sentToFollower = [];
  const options = (name, own, other) => ({
    root: path.join(dir, name), profile: name, authorize: async () => {},
    connection: async () => endpoint(own.deviceId),
    request: async (_record, _operation, input) => {
      assert.ok(++requests < 200, 'Peer protocol must converge');
      const response = await other().exchange(own === sourceScope ? followerScope : sourceScope, input);
      if (own === followerScope) sentToFollower.push(...(response.blocks || []).map(block => block.hash));
      return response;
    },
  });
  source = new FolderSyncCore(options('source-state', sourceScope, () => follower));
  const Follower = windows ? windowsCore() : FolderSyncCore;
  follower = new Follower(options('follower-state', followerScope, () => source));
  await source.configure(sourceScope, [{ id: 'folder', name: 'Project', role: 'share', enabled: true, excludes: [], path: root }]);
  const location = follower.locations('employee', 'folder');
  await fs.mkdir(location.source, { recursive: true });
  return { root, source, follower, sourceScope, followerScope, location, endpoint, sentToFollower };
}
async function enroll(p) {
  await p.follower.configure(p.followerScope, [{ id: 'folder', name: 'Project', role: 'follow', enabled: true, excludes: [], source: p.endpoint('source-device') }]);
  await p.follower.run(p.followerScope, 'folder');
}
async function recoveryContents(dir) {
  const result = [];
  async function walk(p) {
    for (const item of await fs.readdir(p, { withFileTypes: true })) {
      const child = path.join(p, item.name);
      if (item.isDirectory()) await walk(child); else result.push(await fs.readFile(child, 'utf8'));
    }
  }
  await walk(dir); return result;
}

test('a prefilled follower catches up without publishing stale or obsolete files', async t => {
  const p = await pair(t);
  await fs.writeFile(path.join(p.root, 'current.txt'), 'canonical content');
  const unchanged = Buffer.alloc(128 * 1024, 42);
  await fs.writeFile(path.join(p.root, 'unchanged.bin'), unchanged);
  await fs.writeFile(path.join(p.location.source, 'unchanged.bin'), unchanged);
  await fs.writeFile(path.join(p.location.source, 'current.txt'), 'old seed');
  await fs.writeFile(path.join(p.location.source, 'obsolete.txt'), 'old local content');
  await enroll(p);
  assert.equal(await fs.readFile(path.join(p.root, 'current.txt'), 'utf8'), 'canonical content');
  assert.equal(await fs.readFile(path.join(p.location.source, 'current.txt'), 'utf8'), 'canonical content');
  await assert.rejects(fs.access(path.join(p.location.source, 'obsolete.txt')), { code: 'ENOENT' });
  const blockHash = require('node:crypto').createHash('sha256').update(unchanged.subarray(0, 65536)).digest('hex');
  assert.ok(!p.sentToFollower.includes(blockHash), 'Existing seed blocks must not be downloaded');
  const recovered = await recoveryContents(p.location.recovery);
  assert.ok(recovered.includes('old seed')); assert.ok(recovered.includes('old local content'));
  const entries = p.source.documents.get('employee/folder').entries();
  assert.ok(!entries.some(item => item.entry.path === 'obsolete.txt'));
  await fs.writeFile(path.join(p.location.source, 'current.txt'), 'new collaborative edit');
  await p.follower.run(p.followerScope, 'folder');
  assert.equal(await fs.readFile(path.join(p.root, 'current.txt'), 'utf8'), 'new collaborative edit');
});

test('a Windows follower preserves executable metadata from the Unix source', { skip: process.platform === 'win32' }, async t => {
  const p = await pair(t, true);
  const file = path.join(p.root, 'run.sh');
  await fs.writeFile(file, '#!/bin/sh\necho ready\n', { mode: 0o755 });
  await enroll(p);
  await fs.chmod(path.join(p.location.source, 'run.sh'), 0o644);
  await p.follower.run(p.followerScope, 'folder');
  assert.ok((await fs.stat(file)).mode & 0o111);
  const state = p.source.documents.get('employee/folder').entries().find(item => item.entry.path === 'run.sh');
  assert.equal(state.entry.executable, true); assert.equal(state.versions.length, 0);
});


test('an empty canonical folder does not receive obsolete seed files', async t => {
  const p = await pair(t);
  await fs.writeFile(path.join(p.location.source, 'obsolete.txt'), 'retained in recovery');
  await enroll(p);
  await assert.rejects(fs.access(path.join(p.location.source, 'obsolete.txt')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readdir(p.root), []);
  assert.ok((await recoveryContents(p.location.recovery)).includes('retained in recovery'));
});
