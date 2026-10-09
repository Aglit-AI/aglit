import assert from 'node:assert/strict';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { runManagedDeviceGcloud } from './managed-device-gcloud-auth.mjs';

test('native unlock has a bounded interaction window and still uses only the configured identity', { skip: process.platform !== 'darwin' }, t => {
  const email = 'managed-test@example.invalid';
  const privateValue = JSON.stringify({ type: 'service_account', client_email: email, private_key: 'test-private-value' });
  t.mock.method(fs, 'existsSync', () => true);
  t.mock.method(fs, 'readFileSync', () => JSON.stringify({ version: 1, serviceAccountEmail: email }));
  t.mock.method(fs, 'mkdtempSync', () => '/tmp/aglit-test-scoped-credential');
  t.mock.method(fs, 'chmodSync', () => {});
  const writes = [];
  const removals = [];
  t.mock.method(fs, 'writeFileSync', (...args) => writes.push(args));
  t.mock.method(fs, 'rmSync', (...args) => removals.push(args));
  const executions = [];
  t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    executions.push({ command, args, options });
    if (executions.length === 1) {
      assert.equal(command, process.execPath);
      assert.deepEqual(args.slice(1), ['read-keychain', email]);
      assert.ok(options.timeout >= 180_000 && options.timeout <= 300_000);
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      return privateValue;
    }
    assert.equal(options.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE, '/tmp/aglit-test-scoped-credential/credential.json');
    assert.equal(options.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
    assert.equal(options.env.CLOUDSDK_AUTH_ACCESS_TOKEN, undefined);
    return 'scoped-operation-result';
  });
  syncBuiltinESMExports();
  try {
    assert.equal(runManagedDeviceGcloud(['secrets', 'versions', 'access', 'latest']), 'scoped-operation-result');
    assert.equal(executions.length, 2);
    assert.deepEqual(writes, [['/tmp/aglit-test-scoped-credential/credential.json', privateValue, { mode: 0o600 }]]);
    assert.deepEqual(removals, [['/tmp/aglit-test-scoped-credential', { recursive: true, force: true }]]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('an unanswered native unlock still fails closed without leaking captured credentials', { skip: process.platform !== 'darwin' }, t => {
  t.mock.method(fs, 'existsSync', () => true);
  t.mock.method(fs, 'readFileSync', () => JSON.stringify({ version: 1, serviceAccountEmail: 'managed-test@example.invalid' }));
  let executions = 0;
  t.mock.method(childProcess, 'execFileSync', () => {
    executions++;
    throw Object.assign(new Error('test-secret-must-not-leak'), { code: 'ETIMEDOUT', stdout: 'test-secret-must-not-leak' });
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => runManagedDeviceGcloud(['secrets', 'versions', 'access', 'latest']), error => {
      assert.equal(error.code, 'MANAGED_DEVICE_KEYCHAIN_TIMEOUT');
      assert.match(error.message, /No personal-login fallback/);
      assert.doesNotMatch(String(error), /test-secret-must-not-leak/);
      return true;
    });
    assert.equal(executions, 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('missing machine configuration never executes gcloud with the ambient account', t => {
  t.mock.method(fs, 'existsSync', () => false);
  let executions = 0;
  t.mock.method(childProcess, 'execFileSync', () => {
    executions++;
    throw new Error('must not run');
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => runManagedDeviceGcloud(['secrets', 'versions', 'access', 'latest']),
      /configure durable authentication/
    );
    assert.equal(executions, 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
