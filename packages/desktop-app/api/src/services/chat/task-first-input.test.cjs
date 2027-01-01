const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('tsx/cjs');
const { PathManager } = require('../../utils/path-manager.ts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-first-'));
const original = PathManager.getUserDataPath;
PathManager.getUserDataPath = () => root;
after(() => {
  PathManager.getUserDataPath = original;
  fs.rmSync(root, { recursive: true });
});
const { saveFirstInput, appendFirstInput } = require('./task-first-input.ts');
const entry = id => ({ id, message: id, author: { kind: 'user', id }, attachments: [] });
const idle = () => false;

test('ordered admission, immutable attachments, isolation and retries across launch', () => {
  const first = entry('A');
  first.attachments.push({ resolvedPath: 'a.txt', textContent: 'attached' });
  const save = value => saveFirstInput('draft', 'owner', value, idle);
  assert.equal(save(first), true);
  assert.equal(save(entry('B')), true);
  assert.equal(save(first), true);
  assert.throws(() => save({ ...first, message: 'changed' }), /already used/);
  assert.equal(saveFirstInput('draft', 'other', entry('C'), idle), true);
  const entries = appendFirstInput('draft', 'owner', 'session', idle, rows => rows);
  assert.deepEqual(entries.map(e => [e.message, e.author.id]), [['A', 'A'], ['B', 'B']]);
  assert.equal(fs.readFileSync(entries[0].attachments[0].resolvedPath, 'utf8'), 'attached');
  assert.equal(save(first), true);
  assert.equal(save(entry('live')), false);
  assert.throws(() => appendFirstInput('draft', 'owner', 'session', idle, assert.fail), /already saved/);
  appendFirstInput('draft', 'owner', 'later', idle, rows => assert.deepEqual(rows, []));
});

test('concurrent senders either join the initial turn or fall through to live delivery', async () => {
  const { Worker } = require('node:worker_threads');
  const operations = ['one', 'launch', 'two'];
  const workers = operations.map(id => new Worker(`
    const { workerData: data, parentPort } = require('node:worker_threads');
    require('tsx/cjs');
    require(data.paths).PathManager.getUserDataPath = () => data.root;
    const { saveFirstInput, appendFirstInput } = require(data.module);
    parentPort.once('message', () => {
      const result = data.entry.id === 'launch'
        ? appendFirstInput('race', 'owner', 'first', () => false, rows => rows.map(row => row.id))
        : saveFirstInput('race', 'owner', data.entry, () => false);
      parentPort.postMessage(result);
    });
    parentPort.postMessage('ready');
  `, { eval: true, workerData: { entry: entry(id), root,
    paths: require.resolve('../../utils/path-manager.ts'), module: require.resolve('./task-first-input.ts') } }));
  const receive = () => Promise.all(workers.map(worker => require('node:events').once(worker, 'message').then(([v]) => v)));
  try {
    await receive();
    const results = receive();
    workers.forEach(worker => worker.postMessage('go'));
    const [one, initial, two] = await results;
    const live = [!one && 'one', !two && 'two'].filter(Boolean);
    assert.deepEqual([...initial, ...live].sort(), ['one', 'two']);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
});

for (const written of [false, true]) {
  test('restart ' + (written ? 'after' : 'before') + ' timeline append', () => {
    const task = 'restart-' + written;
    const started = session => session === 'old' && written;
    saveFirstInput(task, 'owner', entry('first'), idle);
    assert.throws(() => appendFirstInput(task, 'owner', 'old', idle, rows => {
      assert.deepEqual(rows, [entry('first')]);
      throw Error('interrupted');
    }), /interrupted/);
    assert.equal(saveFirstInput(task, 'owner', entry('second'), started), !written);
    appendFirstInput(task, 'owner', 'replacement', started, rows =>
      assert.deepEqual(rows, written ? [] : [entry('first'), entry('second')]));
  });
}
