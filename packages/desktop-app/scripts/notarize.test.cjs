'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(process.env.AGLIT_NOTARIZE_TEST_SOURCE || path.join(__dirname, 'notarize.js'), 'utf8');
function fixture(options = {}) {
  const calls = [];
  const env = {
    AGLIT_GITHUB_RELEASE: '1', AGLIT_GITHUB_RELEASE_PACKAGE: 'desktop-app',
    APPLE_NOTARY_PROFILE: 'existing-profile', ...options.env,
  };
  const exports = {};
  const requireMock = name => {
    if (name === 'path') return path;
    if (name.endsWith('seal-mac-native-provenance')) return { sealMacNativeProvenance: () => calls.push(['seal']) };
    if (name.endsWith('managed-macos-signing-keychain')) return { prepareManagedMacSigningKeychain: () => calls.push(['keychain']) };
    if (name.endsWith('release-timings.cjs')) return { measureSync: (_, fn) => fn(), measure: (_, fn) => fn() };
    if (name === 'child_process') return {
      execFileSync: (...args) => calls.push(['cleanup', ...args]),
      spawnSync: (program, args) => {
        calls.push([program, ...args]);
        return program === '/usr/bin/xcrun' ? { status: options.ticketStatus ?? 0 } :
          { status: options.assessmentStatus ?? 0, stderr: options.assessmentSource ?? 'accepted\nsource=Notarized Developer ID\n' };
      },
    };
    throw Error('Unexpected dependency: ' + name);
  };
  // Substitute only the dynamic-import boundary; all hook/control flow is real.
  assert.equal(source.split("await import('@electron/notarize')").length, 2);
  vm.runInNewContext(source.replace("await import('@electron/notarize')", 'await loadNotarizer()'), {
    exports, require: requireMock, process: { env }, __dirname,
    console: { log() {}, warn() {}, error() {} }, setTimeout,
    loadNotarizer: async () => ({ notarize: async value => {
      calls.push(['notarize', value]);
      if (options.submissionError) throw Error(options.submissionError);
    } }),
  }, { filename: 'notarize.js' });
  return { calls, exports };
}
const context = { electronPlatformName: 'darwin', appOutDir: '/fixture',
  packager: { appInfo: { productFilename: 'Aglit AI' } } };

test('public Desktop submits, validates the app ticket and requires notarized Gatekeeper acceptance', async () => {
  const f = fixture();
  await f.exports.default(context);
  assert.equal(f.calls.filter(c => c[0] === 'notarize').length, 1);
  assert.equal(f.calls.find(c => c[0] === 'notarize')[1].keychainProfile, 'existing-profile');
  assert.deepEqual(f.calls.filter(c => c[0] === '/usr/bin/xcrun'), [
    ['/usr/bin/xcrun', 'stapler', 'validate', '/fixture/Aglit AI.app'],
  ]);
  assert.equal(f.calls.find(c => c[0] === '/usr/sbin/spctl')[3], 'execute');
  assert.equal(f.calls.at(-1)[0], 'keychain');
});
for (const [name, value] of [['APPLE_SKIP_NOTARIZE', '1'], ['CSC_IDENTITY_AUTO_DISCOVERY', 'false'], ['SKIP_CODE_SIGNING', '1']]) {
  test('public Desktop rejects ' + name, async () => {
    const f = fixture({ env: { [name]: value } });
    await assert.rejects(f.exports.default(context), /require signing and notarization/);
    assert.equal(f.calls.length, 0);
  });
}
test('public Desktop rejects missing profile before submission', async () => {
  const f = fixture({ env: { APPLE_NOTARY_PROFILE: '' } });
  await assert.rejects(f.exports.default(context), /profile missing or invalid/);
  assert.equal(f.calls.filter(c => c[0] === 'notarize').length, 0);
});
for (const [label, options, message] of [
  ['submission', { submissionError: 'Invalid signing' }, /signing-rejected/],
  ['stapling', { submissionError: 'staple failed code: 65' }, /could not be stapled/],
  ['ticket', { ticketStatus: 1 }, /ticket validation failed/],
  ['Gatekeeper rejection', { assessmentStatus: 3 }, /Gatekeeper/],
  ['local Gatekeeper allow rule', { assessmentSource: 'source=local rule\n' }, /Gatekeeper/],
]) {
  test('public Desktop fails closed on ' + label, async () => {
    const f = fixture(options);
    await assert.rejects(f.exports.default(context), message);
    assert.equal(f.calls.filter(c => c[0] === 'keychain').length, 0);
  });
}
test('local signed development may explicitly skip submission', async () => {
  const f = fixture({ env: { AGLIT_GITHUB_RELEASE: '0', APPLE_SKIP_NOTARIZE: '1' } });
  await f.exports.default(context);
  assert.deepEqual(f.calls.map(c => c[0]), ['seal']);
});
test('non-Mac hook does not sign or submit', async () => {
  const f = fixture();
  await f.exports.default({ ...context, electronPlatformName: 'win32' });
  assert.equal(f.calls.length, 0);
});
test('final DMG submits and requires its own ticket and open assessment', async () => {
  const f = fixture();
  await f.exports.notarizeDmg('/fixture/installer.dmg');
  assert.equal(f.calls.find(c => c[0] === 'notarize')[1].appPath, '/fixture/installer.dmg');
  const gate = f.calls.find(c => c[0] === '/usr/sbin/spctl');
  assert.equal(gate[3], 'open');
  assert.ok(gate.includes('context:primary-signature'));
  const failed = fixture({ ticketStatus: 1 });
  await assert.rejects(failed.exports.notarizeDmg('/fixture/installer.dmg'), /ticket validation failed/);
});
test('public Mac builder awaits final DMG notarization and preserves prior hook', async () => {
  const configSource = fs.readFileSync(path.join(__dirname, '../electron-builder.config.cjs'), 'utf8');
  const start = configSource.indexOf("if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {");
  const end = configSource.indexOf('\n// Factory qualification', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const config = { artifactBuildCompleted: async event => calls.push(['previous', event.file]) };
  vm.runInNewContext(configSource.slice(start, end), {
    config, path, __dirname: path.resolve(__dirname, '..'),
    process: { platform: 'darwin', env: { AGLIT_GITHUB_RELEASE: '1', AGLIT_GITHUB_RELEASE_PACKAGE: 'desktop-app', AGLIT_PACKAGE_RELEASE_VERSION: '1.2.3' } },
    require: name => {
      if (name === 'node:child_process') return { execFileSync: () => 'a'.repeat(40) };
      if (name.endsWith('package-release-version.cjs')) return { packageVersion: () => '1.2.3', continuousSource: () => true };
      if (name === './scripts/notarize.js') return { notarizeDmg: async file => calls.push(['notarize', file]) };
      throw Error('Unexpected config dependency: ' + name);
    },
  });
  assert.equal(config.dmg.writeUpdateInfo, false);
  await config.artifactBuildCompleted({ file: '/fixture/installer.dmg' });
  await config.artifactBuildCompleted({ file: '/fixture/app.zip' });
  assert.deepEqual(calls, [['previous', '/fixture/installer.dmg'], ['notarize', '/fixture/installer.dmg'], ['previous', '/fixture/app.zip']]);
});
