'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { FolderSyncCore, hash } = require('./folder-sync-core.cjs');
const { FolderDocument } = require('./folder-sync-document.cjs');

for (const edited of [false, true]) {
  test(edited ? 'a genuine local edit survives a pending remote deletion' : 'an unchanged file does not resurrect a pending remote deletion', async t => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-deletion-')));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const root = path.join(dir, 'source');
    await fs.mkdir(root);
    const original = Buffer.from('original content');
    const bytes = edited ? Buffer.from('new local content') : original;
    await fs.writeFile(path.join(root, 'example.txt'), bytes);
    const document = new FolderDocument();
    document.update([{ entry: { path: 'example.txt', size: original.length, hash: hash(original), blocks: [hash(original)], executable: false, deleted: false }, bytes: null }]);
    document.update([{ entry: { path: 'example.txt', size: 0, hash: '', blocks: [], executable: false, deleted: true }, bytes: null }]);
    const engine = new FolderSyncCore({ root: path.join(dir, 'sync'), profile: 'regression', authorize: async () => {}, request: async () => { throw Error('No network expected'); } });
    const location = engine.locations('employee', 'folder');
    await fs.mkdir(location.state, { recursive: true });
    await fs.mkdir(location.recovery, { recursive: true });
    const context = { root, location, document, receipt: { files: { 'example.txt': hash(original) } } };
    const record = { scope: {}, folder: { id: 'folder', role: 'share', path: root, excludes: [] } };
    await engine.capture(record, context);
    const entry = document.entries().find(item => item.entry.path === 'example.txt').entry;
    assert.equal(entry.deleted, !edited);
    if (edited) assert.equal(entry.hash, hash(bytes));
    else {
      engine.shared = async () => record;
      await engine.apply(record, context);
      await assert.rejects(fs.access(path.join(root, 'example.txt')), { code: 'ENOENT' });
    }
  });
}
