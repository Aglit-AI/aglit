import assert from 'node:assert/strict';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { runManagedDeviceGcloud } from './managed-device-gcloud-auth.mjs';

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
