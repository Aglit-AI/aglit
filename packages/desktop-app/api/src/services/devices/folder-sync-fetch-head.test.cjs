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

async function fixture(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-fetch-head-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'repo');
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.writeFile(path.join(root, fetchHead), 'original ref');
  await fs.writeFile(path.join(root, projectFile), 'original source');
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
