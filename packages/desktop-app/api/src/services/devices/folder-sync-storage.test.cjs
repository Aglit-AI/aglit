'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { folderSyncRoot, migrateFolderSyncStorage } = require('./folder-sync-storage.cjs');
const { ignored } = require('./project-share-registry.cjs');
async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-sync-storage-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, '.aglit-ai', 'folder-sync'), root = folderSyncRoot(dir);
  await fs.mkdir(legacy, { recursive: true, mode: 0o700 });
  return { dir, legacy, root };
}
test('the reserved source root is visible under aglit-ai', () => {
  assert.equal(folderSyncRoot('/home/employee'), path.join('/home/employee', 'aglit-ai', 'folder-sync'));
});
test('migration moves the existing data and blocks hidden-tree recreation', async t => {
  const { legacy, root } = await fixture(t);
  const file = path.join(legacy, 'document.automerge'); await fs.writeFile(file, 'retained history');
  const before = await fs.stat(file);
  await migrateFolderSyncStorage(root, legacy);
  assert.equal(await fs.readFile(path.join(root, 'document.automerge'), 'utf8'), 'retained history');
  const after = await fs.stat(path.join(root, 'document.automerge'));
  assert.equal(after.ino, before.ino); assert.equal(after.dev, before.dev);
  assert.ok((await fs.stat(legacy)).isFile());
  await assert.rejects(fs.mkdir(path.join(legacy, '.profiles'), { recursive: true }));
  await migrateFolderSyncStorage(root, legacy);
  assert.equal(await fs.readFile(path.join(root, 'document.automerge'), 'utf8'), 'retained history');
});
test('two existing data directories are never combined or overwritten', async t => {
  const { legacy, root } = await fixture(t);
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(legacy, 'file'), 'legacy'); await fs.writeFile(path.join(root, 'file'), 'visible');
  await assert.rejects(migrateFolderSyncStorage(root, legacy), /Both sync directories exist/);
  assert.equal(await fs.readFile(path.join(legacy, 'file'), 'utf8'), 'legacy');
  assert.equal(await fs.readFile(path.join(root, 'file'), 'utf8'), 'visible');
});
test('legacy directory links cannot move unrelated data', { skip: process.platform === 'win32' }, async t => {
  const { dir, legacy, root } = await fixture(t);
  await fs.rmdir(legacy); const other = path.join(dir, 'other'); await fs.mkdir(other);
  await fs.symlink(other, legacy);
  await assert.rejects(migrateFolderSyncStorage(root, legacy), /Original owned sync directory required/);
  assert.ok((await fs.stat(other)).isDirectory());
});
test('machine-local Host profiles and worker secrets never enter folder sync', () => {
  assert.ok(ignored('packages/host-app/.dev/profiles/employee/disk.vhdx'));
  assert.ok(ignored('packages/public-api/.dev.vars'));
  assert.ok(ignored('packages/public-api/.dev.vars.production'));
  assert.ok(ignored('packages/host-app/.DEV/', ['!**/.DEV/**']));
  assert.ok(ignored('packages/public-api/.dev.vars', ['!**/.dev.vars']));
  assert.equal(ignored('packages/host-app/src/dev-helper.ts'), false);
});

test('a transient migration failure can recover in the same runtime', async t => {
  const { legacy, root } = await fixture(t);
  const { ProjectShareRegistry } = require('./project-share-registry.cjs');
  const engine = new ProjectShareRegistry({ root, profile: 'migration-retry', authorize: async () => {}, request: async () => {} });
  engine.legacyRoot = legacy;
  const rename = fs.rename; let blocked = true;
  fs.rename = async (...args) => {
    if (args[0] === legacy && blocked) { blocked = false; throw Object.assign(Error('Temporary open directory'), { code: 'EPERM' }); }
    return rename(...args);
  };
  t.after(() => { fs.rename = rename; });
  await assert.rejects(engine.records(), { code: 'EPERM' });
  assert.deepEqual(await engine.records(), []);
  assert.ok((await fs.stat(root)).isDirectory());
});
test('a profile completing migration during another profile ownership check is accepted', async t => {
  const { legacy, root } = await fixture(t);
  const lstat = fs.lstat; let checks = 0, completedByPeer = false;
  fs.lstat = async (...args) => {
    if (args[0] === legacy && !completedByPeer && ++checks === 3) {
      completedByPeer = true;
      await migrateFolderSyncStorage(root, legacy);
    }
    return lstat(...args);
  };
  t.after(() => { fs.lstat = lstat; });
  await migrateFolderSyncStorage(root, legacy);
  assert.ok(completedByPeer);
  assert.ok((await fs.stat(root)).isDirectory());
});
