const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { verifyManagedBundleIsolation, pruneCommittedSourcePayloads } = require('./deploy');

test('local deploy gate rejects raw workspace source until staged stripping preserves runtime', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-source-isolation-'));
  try {
    const app = path.join(root, 'Aglit AI.app');
    const pkg = path.join(app, 'Contents/Resources/app/node_modules/@aglit-ai/sdk');
    fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pkg, 'dist'));
    const raw = path.join(pkg, 'src/client.ts');
    const runtime = path.join(pkg, 'dist/index.js');
    fs.writeFileSync(raw, 'private source');
    fs.writeFileSync(runtime, 'module.exports = { ready: true };');
    assert.throws(() => verifyManagedBundleIsolation(app));
    assert.ok(fs.existsSync(raw), 'Read-only upload gate must not modify rejected payloads');
    assert.equal(verifyManagedBundleIsolation(app, { stripSource: true }).removedFiles, 1);
    assert.equal(verifyManagedBundleIsolation(app).bundleIsolationVerified, true);
    assert.equal(fs.readFileSync(runtime, 'utf8'), 'module.exports = { ready: true };');
    assert.equal(fs.existsSync(raw), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cache pruning preserves a concurrent rollout source and archive until its stage unlocks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-active-source-'));
  try {
    const active = path.join(root, 'cache-concurrent');
    const unused = path.join(root, 'cache-unused');
    for (const stage of [active, unused]) {
      fs.mkdirSync(path.join(stage, 'source'), { recursive: true });
      fs.writeFileSync(path.join(stage, 'source', 'build-input.js'), 'needed for build');
      fs.writeFileSync(path.join(stage, 'source.tar'), 'archive');
    }
    fs.mkdirSync(`${active}.lock`);
    pruneCommittedSourcePayloads(root, 'cache-current');
    assert.ok(fs.existsSync(path.join(active, 'source', 'build-input.js')));
    assert.ok(fs.existsSync(path.join(active, 'source.tar')));
    assert.equal(fs.existsSync(path.join(unused, 'source')), false);
    fs.rmSync(`${active}.lock`, { recursive: true });
    pruneCommittedSourcePayloads(root, 'cache-current');
    assert.equal(fs.existsSync(path.join(active, 'source')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cache pruning surfaces deletion failure and releases its claim instead of silently detaching', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-source-delete-error-'));
  const stage = path.join(root, 'cache-unused');
  const source = path.join(stage, 'source');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'payload'), 'preserve until cleanup succeeds');
  const remove = fs.rmSync;
  const failure = Object.assign(new Error(`EACCES: cleanup denied for ${source}`), {
    code: 'EACCES',
    path: source,
  });
  try {
    fs.rmSync = (target, options) => {
      if (target === source) throw failure;
      return remove(target, options);
    };
    assert.throws(
      () => pruneCommittedSourcePayloads(root, 'cache-current'),
      error => error === failure
    );
    assert.equal(fs.existsSync(path.join(source, 'payload')), true);
    assert.equal(fs.existsSync(`${stage}.lock`), false);
  } finally {
    fs.rmSync = remove;
    remove(root, { recursive: true, force: true });
  }
});
