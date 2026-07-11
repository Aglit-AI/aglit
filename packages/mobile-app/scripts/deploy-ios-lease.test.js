'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { buildHeavyDeployLeaseInvocation, shouldCleanIosBuild } = require('./deploy-ios');

test('direct iOS deploys re-enter through the shared heavy-deploy lease', () => {
  const invocation = buildHeavyDeployLeaseInvocation(['--skip-version-bump'], {
    env: {},
    leaseScriptExists: () => true,
  });

  assert.ok(invocation);
  assert.equal(path.basename(invocation.args[0]), 'with-heavy-deploy-lease.js');
  assert.deepEqual(invocation.args.slice(1, 5), [
    '--label',
    'ios-testflight',
    '--',
    process.execPath,
  ]);
  assert.equal(path.basename(invocation.args[5]), 'deploy-ios.js');
  assert.deepEqual(invocation.args.slice(6), ['--skip-version-bump']);
});

test('lease-owned iOS deploy child does not recursively re-enter the lease', () => {
  const invocation = buildHeavyDeployLeaseInvocation([], {
    env: { AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID: '4242' },
    leaseScriptExists: () => true,
  });

  assert.equal(invocation, null);
});

test('interrupted iOS build resume preserves Xcode intermediates with --skip-clean', () => {
  assert.equal(shouldCleanIosBuild(['--skip-version-bump', '--skip-clean']), false);
  assert.equal(shouldCleanIosBuild(['--skip-version-bump']), true);
});
