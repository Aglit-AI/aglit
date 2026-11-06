'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { FolderSyncCore, hash } = require('./folder-sync-core.cjs');
const { FolderDocument } = require('./folder-sync-document.cjs');

for (const scenario of [
  { name: 'unchanged Unix permissions do not echo old content over a remote replacement', baseline: false, local: false, remote: true },
  { name: 'legacy receipts establish a local permission baseline without echoing old content', local: false, remote: true },
  { name: 'a genuine local chmod retains pending remote content', baseline: false, local: true, remote: false },
  { name: 'a remote chmod applies without being undone by capture', baseline: false, local: false, remote: true, same: true },
  { name: 'a genuine local chmod is still published', baseline: false, local: true, remote: false, same: true },
]) {
  test(scenario.name, { skip: process.platform === 'win32' }, async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-mode-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const root = path.join(dir, 'source'); await fs.mkdir(root);
    const original = Buffer.from('old unchanged bytes');
    const remote = scenario.same ? original : Buffer.from('new remote bytes');
    const file = path.join(root, 'run.sh');
    await fs.writeFile(file, original, { mode: scenario.local ? 0o755 : 0o644 });
    const entry = (bytes, executable) => ({ path: 'run.sh', size: bytes.length, hash: hash(bytes), blocks: [hash(bytes)], executable, deleted: false });
    const document = new FolderDocument();
    document.update([{ entry: entry(original, false), bytes: null }]);
    document.update([{ entry: entry(remote, scenario.remote), bytes: null }]);
    const engine = new FolderSyncCore({ root: path.join(dir, 'sync'), profile: 'regression', authorize: async () => {}, request: async () => { throw Error('No network expected'); } });
    const location = engine.locations('employee', 'folder');
    await fs.mkdir(location.state, { recursive: true });
    await fs.mkdir(location.recovery, { recursive: true });
    const receipt = { files: { 'run.sh': hash(original) }, ...(scenario.baseline === undefined ? {} : { executables: { 'run.sh': scenario.baseline } }) };
    const context = { root, location, document, receipt };
    await engine.storeBlock(context, original); await engine.storeBlock(context, remote);
    const record = { scope: {}, folder: { id: 'folder', role: 'share', path: root, excludes: [] } };
    engine.shared = async () => record;
    await engine.capture(record, context);
    const current = document.entries().find(item => item.entry.path === 'run.sh');
    assert.equal(current.entry.hash, hash(remote));
    const executable = scenario.local || scenario.remote;
    assert.equal(current.entry.executable, executable);
    await engine.apply(record, context);
    assert.equal(await fs.readFile(file, 'utf8'), remote.toString());
    assert.equal(Boolean((await fs.stat(file)).mode & 0o111), executable);
    assert.equal(receipt.executables['run.sh'], executable);
    await engine.capture(record, context);
    assert.equal(document.entries()[0].entry.hash, hash(remote));
    assert.equal(document.entries()[0].entry.executable, executable);
  });
}

test('explicit resolution also accepts a retained local writer conflict', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-writer-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'source'); await fs.mkdir(root);
  const original = Buffer.from('remote version'), local = Buffer.from('retained local edit');
  await fs.writeFile(path.join(root, 'file.txt'), local);
  const document = new FolderDocument();
  document.update([{ entry: { path: 'file.txt', hash: hash(original), blocks: [hash(original)], size: original.length, executable: false, deleted: false }, bytes: null }]);
  const engine = new FolderSyncCore({ root: path.join(dir, 'sync'), profile: 'writer', authorize: async () => {}, request: async () => { throw Error('No network expected'); } });
  const location = engine.locations('employee', 'folder'); await fs.mkdir(location.state, { recursive: true });
  const context = { root, location, document, receipt: { files: { 'file.txt': hash(original) }, conflict_paths: ['file.txt'] } };
  const record = { scope: {}, folder: { id: 'folder', role: 'share', path: root, excludes: [] } };
  await engine.capture(record, context, ['file.txt']);
  assert.equal(document.entries()[0].entry.hash, hash(local));
  assert.equal(await fs.readFile(path.join(root, 'file.txt'), 'utf8'), local.toString());
});
