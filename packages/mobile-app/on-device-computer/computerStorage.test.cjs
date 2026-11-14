'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

async function harness(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-computer-storage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'computer') + path.sep;
  const ref = Object.freeze({ id: 'fixture' });
  let admitted = true, actions = 0, writes = 0;
  const fileSystem = {
    async makeDirectoryAsync(value, settings) {
      await fs.mkdir(value, { recursive: settings.intermediates });
      if (options.invalidateDuringMkdir) admitted = false;
    },
    async getInfoAsync(value) {
      try { const stat = await fs.stat(value); return { exists: true, isDirectory: stat.isDirectory() }; }
      catch (error) { if (error.code === 'ENOENT') return { exists: false }; throw error; }
    },
    readAsStringAsync: value => fs.readFile(value, 'utf8'),
    async writeAsStringAsync(value, contents) { writes++; await fs.writeFile(value, contents); },
  };
  const module = { exports: {} };
  const source = await fs.readFile(path.join(__dirname, 'computerStorage.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(compiled, { module, exports: module.exports, require(id) {
    if (id === 'react-native') return { Platform: { OS: 'ios' } };
    if (id === 'expo-file-system/legacy') return fileSystem;
    if (id === './computerRegistry') return { computerStorageBinding(value) {
      if (value !== ref || !admitted) throw Error('Select a computer through the native registry');
      return { directory, cacheKey: 'fixture' };
    } };
    throw Error('Unexpected dependency: ' + id);
  } }, { filename: 'computerStorage.ts' });
  return { directory, file: directory + 'storage-keys.json', ref,
    write: key => module.exports.writeComputerRecord(ref, key, async () => { actions++; }),
    invalidate: () => { admitted = false; }, counts: () => ({ actions, writes }) };
}

test('first key write recreates a missing bound computer directory', async t => {
  const h = await harness(t);
  await h.write('device_id');
  assert.deepEqual(JSON.parse(await fs.readFile(h.file, 'utf8')), ['device_id']);
  assert.deepEqual(h.counts(), { actions: 1, writes: 1 });
});
test('existing key names are preserved and serialized without duplicate entries', async t => {
  const h = await harness(t); await fs.mkdir(h.directory);
  await fs.writeFile(h.file, JSON.stringify(['configuration']));
  await Promise.all([h.write('device_id'), h.write('device_id')]);
  assert.deepEqual(JSON.parse(await fs.readFile(h.file, 'utf8')), ['configuration', 'device_id']);
  assert.deepEqual(h.counts(), { actions: 2, writes: 1 });
});
test('invalidated native ownership blocks directory and credential writes', async t => {
  const h = await harness(t); h.invalidate();
  assert.throws(() => h.write('device_id'), /native registry/);
  await assert.rejects(fs.stat(h.directory), { code: 'ENOENT' });
  assert.deepEqual(h.counts(), { actions: 0, writes: 0 });
});
test('ownership invalidation during directory creation blocks the key index and action', async t => {
  const h = await harness(t, { invalidateDuringMkdir: true });
  await assert.rejects(h.write('device_id'), /native registry/);
  await assert.rejects(fs.stat(h.file), { code: 'ENOENT' });
  assert.deepEqual(h.counts(), { actions: 0, writes: 0 });
});
test('a malformed existing key index remains untouched', async t => {
  const h = await harness(t); await fs.mkdir(h.directory); await fs.writeFile(h.file, '{}');
  await assert.rejects(h.write('device_id'), /Invalid computer storage index/);
  assert.equal(await fs.readFile(h.file, 'utf8'), '{}');
  assert.deepEqual(h.counts(), { actions: 0, writes: 0 });
});
