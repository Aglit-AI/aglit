'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FolderSyncCore, hash } = require('./folder-sync-core.cjs');

const fetchHead = '.git/FETCH_HEAD';
const projectFile = 'project.txt';

async function fixture(t, extraFiles = 0) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-fetch-head-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'repo');
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.writeFile(path.join(root, fetchHead), 'original ref');
  await fs.writeFile(path.join(root, projectFile), 'original source');
  for (let i = 0; i < extraFiles; i++) await fs.writeFile(path.join(root, `file-${i}.txt`), `source ${i}`);
  if (extraFiles) await fs.symlink('file-0.txt', path.join(root, 'linked.txt'));
  const scope = { deviceId: 'device', employeeId: 'agent', ownerId: 'owner' };
  const folder = { id: 'project', name: 'Project', role: 'share', enabled: true, path: root, excludes: [] };
  const engine = new FolderSyncCore({ profile: 'test', root: path.join(temp, 'state'), authorize: async () => {} });
  await engine.configure(scope, [folder]);
  const record = await engine.shared(scope, folder.id);
  const write = (name, text) => fs.writeFile(path.join(root, name), text);
  const remove = name => fs.unlink(path.join(root, name));
  const capture = () => engine.locked(record, context => engine.capture(record, context));
  const readState = () => engine.locked(record, ({ document, receipt }) => ({
    fetchHead: document.entry(fetchHead)?.entry,
    projectFile: document.entry(projectFile)?.entry,
    receipt,
  }));
  await capture();

  return {
    engine, record, root,
    write,
    remove,
    capture,
    readState,
    async exchange() {
      return engine.exchange(scope, {
        folder_id: folder.id,
        session_id: randomUUID(),
        offset: 0,
        data: '',
        complete: true,
        want_blocks: [],
        blocks: [],
      });
    },
    async apply() {
      return engine.locked(record, context => engine.apply(record, context));
    },
    readFile: name => fs.readFile(path.join(root, name), 'utf8'),
    afterNextScan(change) {
      const scan = engine.scan.bind(engine);
      engine.scan = async (...args) => {
        engine.scan = scan;
        const result = await scan(...args);
        await change();
        return result;
      };
    },
  };
}

test('a new peer can exchange while FETCH_HEAD changes and other source changes are captured', async t => {
  const sync = await fixture(t);
  await sync.write(fetchHead, 'ref observed during scan');
  await sync.write(projectFile, 'updated source');
  sync.afterNextScan(() => sync.write(fetchHead, 'newest ref'));

  await sync.exchange();
  await sync.apply();

  let state = await sync.readState();
  assert.equal(state.fetchHead.hash, hash('original ref'));
  assert.equal(state.receipt.files[fetchHead], hash('original ref'));
  assert.equal(state.projectFile.hash, hash('updated source'));
  assert.equal(state.receipt.fetch_head_capture_pending, true);
  assert.equal(state.receipt.status, 'pending');
  assert.deepEqual(state.receipt.conflict_paths, []);
  assert.equal(await sync.readFile(fetchHead), 'newest ref');

  await sync.capture();
  await sync.apply();
  state = await sync.readState();
  assert.equal(state.fetchHead.hash, hash('newest ref'));
  assert.equal(state.receipt.files[fetchHead], hash('newest ref'));
  assert.equal(state.receipt.fetch_head_capture_pending, undefined);
  assert.equal(state.receipt.status, 'current');
});

test('a watched single-file edit does not reopen the unchanged source tree during apply', async t => {
  const sync = await fixture(t, 100);
  const { engine, record, root } = sync;
  engine.wake = () => {};
  t.after(() => engine.stop());
  await engine.refreshWatches([record]);
  await engine.run(record.scope, record.folder.id);
  await engine.run(record.scope, record.folder.id);
  const watch = engine.watches.get(record.employeeId + '/' + record.folder.id);
  assert.ok(watch?.scanResult, 'a real watcher must have a validated snapshot');
  const generation = watch.generation;
  await sync.write(projectFile, 'updated source');
  for (let i = 0; i < 100 && watch.generation === generation; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(watch.generation > generation, 'the edit must be delivered by the watcher');

  let pathResolutions = 0, stats = 0;
  const realpath = fs.realpath, lstat = fs.lstat;
  t.mock.method(fs, 'realpath', (name, ...args) => {
    if (String(name).startsWith(root + path.sep)) pathResolutions++;
    return realpath(name, ...args);
  });
  t.mock.method(fs, 'lstat', (name, ...args) => {
    if (String(name).startsWith(root + path.sep)) stats++;
    return lstat(name, ...args);
  });
  await engine.run(record.scope, record.folder.id);
  t.diagnostic(`${stats} project lstat calls and ${pathResolutions} realpath calls`);
  assert.ok(pathResolutions < 30, `unexpected full-tree path resolutions: ${pathResolutions}`);
  assert.ok(stats < 45, `unexpected full-tree stats: ${stats}`);
  assert.equal((await sync.readState()).projectFile.hash, hash('updated source'));
  const entries = await engine.locked(record, ({ document }) => document.entries());
  assert.equal(entries.length, 103);
  assert.equal(await fs.readlink(path.join(root, 'linked.txt')), 'file-0.txt');
});

test('FETCH_HEAD disappearing between scan and capture does not immediately publish a delete', async t => {
  const sync = await fixture(t);
  await sync.write(fetchHead, 'new revision being written');
  sync.afterNextScan(() => sync.remove(fetchHead));

  await sync.capture();
  await sync.apply();

  let state = await sync.readState();
  assert.equal(state.fetchHead.hash, hash('original ref'));
  assert.equal(state.receipt.fetch_head_capture_pending, true);
  await assert.rejects(sync.readFile(fetchHead), { code: 'ENOENT' });

  await sync.capture();
  state = await sync.readState();
  assert.equal(state.fetchHead.deleted, true);
  assert.equal(state.receipt.files[fetchHead], undefined);
  assert.equal(state.receipt.fetch_head_capture_pending, undefined);
});

test('an ordinary source file changing between scan and capture still rejects the capture', async t => {
  const sync = await fixture(t);
  await sync.write(projectFile, 'source observed during scan');
  sync.afterNextScan(() => sync.write(projectFile, 'newest source'));

  await assert.rejects(sync.exchange(), /Local file changed while capturing: project\.txt/);
  const state = await sync.readState();
  assert.equal(state.projectFile.hash, hash('original source'));
  assert.equal(state.receipt.fetch_head_capture_pending, undefined);
});

test('a dirty folder remains queued during its failure cooldown', async t => {
  const { engine, record } = await fixture(t);
  const { employeeId, folder } = record;
  const key = employeeId + '/' + folder.id;
  const receipt = engine.locations(employeeId, folder.id).receipt;
  const retryAt = Date.now() + 60_000;
  let runs = 0;
  engine.run = async () => { runs++; };
  engine.now = () => retryAt - 1;
  await fs.writeFile(receipt, JSON.stringify({ status: 'blocked', retry_at: retryAt }));
  engine.dirty.add(key);
  await engine.tick();
  assert.equal(runs, 0);
  assert.ok(engine.dirty.has(key));
  engine.now = () => retryAt;
  await engine.tick();
  assert.equal(runs, 1);
  assert.ok(!engine.dirty.has(key));
});
