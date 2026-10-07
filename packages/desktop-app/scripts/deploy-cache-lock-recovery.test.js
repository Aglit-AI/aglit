const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pruneCommittedSourceCacheForDiskPressure } = require('./deploy');

for (const [label, owner, protectedSource] of [
  ['dead owner', { pid: 2147483647 }, false],
  ['live owner', { pid: process.pid }, true],
  ['initializing owner', null, true],
  ['unknown owner', { pid: null }, true],
]) {
  test(`disk cleanup handles ${label} safely`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cache-lock-'));
    try {
      const stage = path.join(root, 'cache-test');
      fs.mkdirSync(path.join(stage, 'source'), { recursive: true });
      fs.writeFileSync(path.join(stage, 'source', 'input'), 'build input');
      fs.mkdirSync(`${stage}.lock`);
      if (owner) fs.writeFileSync(path.join(`${stage}.lock`, 'owner.json'), JSON.stringify(owner));
      const result = pruneCommittedSourceCacheForDiskPressure(root, 0);
      assert.equal(fs.existsSync(path.join(stage, 'source')), protectedSource);
      assert.equal(fs.existsSync(`${stage}.lock`), protectedSource);
      assert.equal(result.skippedLocked, protectedSource ? 1 : 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}
