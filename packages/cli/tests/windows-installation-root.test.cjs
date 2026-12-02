'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installationRoot } = require('../src/environment.cjs');

function fixture(context) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-install-root-')));
  context.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const legacy = path.join(base, 'Aglit Computer Use');
  const runtime = path.join(base, 'Aglit Computer Use Runtime');
  return { base, legacy, runtime, resolve: () => installationRoot(base, 'production', 'win32') };
}

test('new Windows Production installs use a separate root without changing existing native identity bytes', context => {
  const { base, legacy, runtime, resolve } = fixture(context);
  assert.equal(resolve(), runtime);
  const identities = path.join(legacy, 'native-devices');
  const record = path.join(identities, `${'a'.repeat(64)}.json`);
  fs.mkdirSync(identities, { recursive: true });
  fs.writeFileSync(record, 'fixture identity');
  assert.equal(resolve(), runtime);
  assert.equal(fs.readFileSync(record, 'utf8'), 'fixture identity');
  assert.equal(installationRoot(base, 'staging', 'win32'), path.join(base, 'Aglit Computer Use (Staging)'));
});

test('Windows root selection preserves the legacy guard and fails closed for competing install markers', context => {
  const { legacy, runtime, resolve } = fixture(context);
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'unrelated.txt'), 'unowned');
  assert.equal(resolve(), legacy);
  fs.writeFileSync(path.join(legacy, 'installation.json'), '{}');
  assert.equal(resolve(), legacy);
  fs.mkdirSync(runtime);
  fs.writeFileSync(path.join(runtime, 'installation-attempt.json'), '{}');
  assert.throws(resolve, /Multiple Windows Computer Use installations were preserved/);
});

test('Windows root selection does not treat a linked native identity directory as a shared-only root', context => {
  const { base, legacy, resolve } = fixture(context);
  const target = path.join(base, 'other-identities');
  fs.mkdirSync(target);
  fs.mkdirSync(legacy);
  fs.symlinkSync(target, path.join(legacy, 'native-devices'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(resolve(), legacy);
});
