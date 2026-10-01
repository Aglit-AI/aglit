const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pruneDevGenerations } = require('./prune-dev-generations');

test('collects unused builds but preserves open runtimes, rollback builds and embedded session data', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const dirs = [1, 2, 3, 4].map(i => {
      const dir = path.join(root, `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
      fs.mkdirSync(path.join(dir, 'desktop-app'), { recursive: true });
      fs.utimesSync(dir, i, i);
      return dir;
    });
    fs.mkdirSync(path.join(dirs[1], 'desktop-app', '.hermes-home'));
    const results = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: 10000000,
      getReferences: () => dirs[2] + '/desktop-app/main.js',
    });
    assert.equal(results.filter(result => result.action === 'removed').length, 1);
    assert.equal(fs.existsSync(dirs[0]), false);
    for (const dir of dirs.slice(1)) assert.equal(fs.existsSync(dir), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a new runtime reference between inventory and deletion prevents collection', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const old = path.join(root, '00000000-0000-0000-0000-000000000001');
    const recent = path.join(root, '00000000-0000-0000-0000-000000000002');
    for (const dir of [old, recent]) fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true });
    fs.utimesSync(old, 1, 1);
    let scans = 0;
    const result = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: Date.now(),
      getReferences: () => (++scans === 1 ? '' : old + '/runtime/node'),
    });
    assert.equal(result[1].reason, 'runtime-reference-recheck');
    assert.equal(fs.existsSync(old), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preserves an adopted controller referenced by the active launcher', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const old = path.join(root, '00000000-0000-0000-0000-000000000001');
    const recent = path.join(root, '00000000-0000-0000-0000-000000000002');
    for (const dir of [old, recent]) fs.mkdirSync(path.join(dir, 'desktop-app'), { recursive: true });
    fs.utimesSync(old, 1, 1);
    const result = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: Date.now(),
      getReferences: () => '',
      getControllerReference: () => path.join(old, 'desktop-app', 'electron', 'runtime-supervisor.js'),
    });
    assert.equal(result[1].reason, 'runtime-reference');
    assert.equal(fs.existsSync(old), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
