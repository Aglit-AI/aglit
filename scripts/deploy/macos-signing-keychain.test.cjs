const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const signing = require('./macos-signing-keychain.cjs');
const { parseSigningArguments } = require('./macos-signing-native.cjs');
const certificate = '736f7c4a5fd0613affbea1085d3efcd9cd62d005';
const identity = 'Developer ID Application: Allen Wang (JXF6MR68Q8)';

function contextFixture(overrides = {}) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-desktop-signing-test-'));
  fs.chmodSync(directory, 0o700);
  const keychain = path.join(directory, 'signing.keychain-db');
  const file = path.join(directory, 'context.json');
  fs.writeFileSync(keychain, 'test keychain placeholder', { mode: 0o600 });
  const value = { kind: 'aglit-temporary-desktop-signing-v1', ownerPid: process.pid,
    keychain, identity, certificateSha1: certificate, ...overrides };
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return { file, keychain, close: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test('private Desktop context selects Allen’s pinned identity and original temporary keychain', () => {
  const fixture = contextFixture();
  try {
    const env = signing.signingEnvironment(fixture.file);
    assert.equal(env.CSC_NAME, identity);
    assert.equal(env.CSC_KEYCHAIN, fixture.keychain);
    assert.equal(env.CSC_IDENTITY_AUTO_DISCOVERY, 'false');
    assert.equal(env.AGLIT_MAC_SIGNING_CONTEXT, fixture.file);
  } finally { fixture.close(); }
});

test('old publisher, mismatched certificate, and unowned contexts cannot select a signer', () => {
  for (const overrides of [
    { identity: 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)', certificateSha1: '037d572d42c4c78722434cc7d3932889aae140b0' },
    { certificateSha1: '0'.repeat(40) },
    { ownerPid: 2147483647 },
    { keychain: '/tmp/unrelated.keychain-db' },
  ]) {
    const fixture = contextFixture(overrides);
    try {
      assert.throws(() => signing.signingEnvironment(fixture.file), /private Desktop signing context required/);
      assert.equal(fs.existsSync(fixture.keychain), true, 'a failed admission preserves existing files');
    } finally { fixture.close(); }
  }
});

test('native signing arguments accept the pinned new leaf and reject the old leaf', () => {
  const fixture = contextFixture();
  const env = { AGLIT_MAC_SIGNING_CONTEXT: fixture.file, CSC_KEYCHAIN: fixture.keychain, CSC_NAME: identity };
  const args = leaf => ['--sign', leaf, '--keychain', fixture.keychain, '--timestamp', fixture.file];
  try {
    assert.equal(parseSigningArguments(args(certificate), env).identity, certificate);
    assert.throws(() => parseSigningArguments(args('037d572d42c4c78722434cc7d3932889aae140b0'), env), /Exact private Desktop signing operation required/);
    assert.throws(() => parseSigningArguments(['--sign', certificate, '--timestamp', fixture.file], env), /Exact private Desktop signing operation required/);
  } finally { fixture.close(); }
});

test('final native provenance re-seals through the admitted Desktop signer', () => {
  const fixture = contextFixture();
  try {
    const app = path.join(path.dirname(fixture.file), 'Aglit.app');
    const runtime = path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app');
    const entitlements = path.join(path.dirname(fixture.file), 'entitlements.plist');
    const helpers = ['bin/screen-capture-helper', 'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper'];
    for (const helper of helpers) {
      const file = path.join(runtime, helper);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'nested signed bytes');
    }
    const manifest = path.join(runtime, 'build-info.json');
    fs.writeFileSync(manifest, JSON.stringify({ files: helpers.map(path => ({ path })) }));
    const implementation = require.resolve('../../packages/desktop-app/scripts/utils/seal-mac-native-provenance.js');
    const module = { exports: {} };
    const load = require('node:module').createRequire(implementation);
    const checks = [];
    const spawnSync = (executable, args) => {
      assert.equal(executable, '/usr/bin/codesign');
      assert.ok(!args.includes('--sign'), 'private keys must stay inside the admitted signer');
      checks.push(args);
      return { status: 0, stdout: '', stderr: 'Authority=' + identity + '\nTeamIdentifier=JXF6MR68Q8\n' };
    };
    const wrapper = require('node:vm').runInThisContext('(function(require, module) {\n' + fs.readFileSync(implementation, 'utf8') + '\n})');
    wrapper(name => name === 'node:child_process' ? { spawnSync } : load(name), module);
    const sign = args => {
      const env = signing.signingEnvironment(fixture.file);
      const operation = parseSigningArguments(args, env);
      assert.equal(operation.target, app);
      assert.equal(operation.entitlements, entitlements);
      assert.equal(operation.keychain, fixture.keychain);
      const installed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      assert.ok(installed.files.every(x => x.bytes === 19 && /^[a-f0-9]{64}$/.test(x.sha256)));
    };
    assert.equal(module.exports.sealMacNativeProvenance(app, entitlements, fixture.keychain, sign), true);
    assert.equal(checks.length, 3);
    assert.equal(module.exports.sealMacNativeProvenance(app, entitlements, fixture.keychain, () => assert.fail('unchanged manifest unexpectedly re-signed')), false);
  } finally { fixture.close(); }
});
