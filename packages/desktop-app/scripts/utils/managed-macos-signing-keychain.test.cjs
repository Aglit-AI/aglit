const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'managed-macos-signing-keychain.js'), 'utf8');

function harness(env = {}, failLogin = false, keychainName = 'aglit-signing.keychain-db') {
  const calls = [],
    warnings = [];
  const login = '/Users/admin/Library/Keychains/login.keychain-db';
  const dedicated = '/Users/admin/Library/Keychains/' + keychainName;
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    console,
    process: { env: { CSC_KEYCHAIN: dedicated, ...env } },
    require(name) {
      if (name === 'fs') return { existsSync: value => [login, dedicated].includes(value) };
      if (name === 'os') return { homedir: () => '/Users/admin' };
      if (name === 'path') return path;
      if (name === 'child_process')
        return {
          spawnSync(command, args) {
            calls.push({ command, args: Array.from(args) });
            return { status: failLogin && args.at(-1) === login ? 1 : 0, stdout: '', stderr: '' };
          },
        };
      throw new Error('Unexpected module ' + name);
    },
    __dirname,
  });
  return {
    calls,
    warnings,
    login,
    dedicated,
    prepare() {
      return module.exports.prepareManagedMacSigningKeychain({
        log: () => {},
        warn: message => warnings.push(message),
      });
    },
  };
}

test('unlocks the existing login keychain before preparing the scoped signing identity', () => {
  const h = harness({
    AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD: 'signing-pass',
    ADMIN_PASSWORD: 'login-pass',
  });
  assert.equal(h.prepare(), h.dedicated);
  assert.deepEqual(
    h.calls.slice(0, 2).map(c => c.args),
    [
      ['unlock-keychain', '-p', 'login-pass', h.login],
      ['unlock-keychain', '-p', 'signing-pass', h.dedicated],
    ]
  );
  assert.ok(
    h.calls.every(
      c =>
        !['list-keychains', 'default-keychain', 'create-keychain', 'delete-keychain'].includes(
          c.args[0]
        )
    )
  );
});

test('does not fail or expose credentials when the configured login credential is unavailable', () => {
  const h = harness({ ADMIN_PASSWORD: 'private-login-password' }, true);
  assert.equal(h.prepare(), h.dedicated);
  assert.equal(h.warnings.length, 1);
  assert.ok(!h.warnings[0].includes('private-login-password'));
  assert.ok(h.calls.some(c => c.args[0] === 'set-key-partition-list'));
});

test('does not guess login credentials for unrelated custom signing keychains', () => {
  const h = harness({ KEYCHAIN_PASSWORD: 'custom-pass' }, false, 'custom.keychain-db');
  h.prepare();
  assert.ok(h.calls.every(c => c.args.at(-1) !== h.login));
});

test('supports an explicitly configured managed login keychain credential', () => {
  const h = harness({
    AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD: 'explicit-login',
    KEYCHAIN_PASSWORD: 'signing-pass',
  });
  h.prepare();
  assert.equal(h.calls[0].args[2], 'explicit-login');
});
