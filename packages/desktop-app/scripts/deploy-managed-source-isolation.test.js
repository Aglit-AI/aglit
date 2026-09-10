const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { verifyManagedBundleIsolation } = require('./deploy');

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
