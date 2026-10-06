'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildHeavyDeployLeaseInvocation,
  loadEnvFile,
  requestHeavyDeployLeaseRelease,
  resolveSubmitForReview,
  shouldCleanIosBuild,
  isRecoverableArchiveSigningFailure,
} = require('./deploy-ios');

test('direct iOS deploys re-enter through the shared heavy-deploy lease', () => {
  const invocation = buildHeavyDeployLeaseInvocation(['--skip-version-bump'], {
    env: {},
    leaseScriptExists: () => true,
  });

  assert.ok(invocation);
  assert.equal(path.basename(invocation.args[0]), 'with-heavy-deploy-lease.js');
  assert.deepEqual(invocation.args.slice(1, 5), ['--label', 'ios-review', '--', process.execPath]);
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

test('iOS deploy can release the shared heavy slot before external review polling', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-lease-release-'));
  const signalPath = path.join(root, 'release.signal');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(
    requestHeavyDeployLeaseRelease('upload complete', {
      AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH: signalPath,
    }),
    true
  );
  assert.equal(fs.readFileSync(signalPath, 'utf8'), 'upload complete\n');
});

test('iOS deploy submits for public App Review by default', () => {
  assert.equal(resolveSubmitForReview([], {}), true);
  assert.equal(resolveSubmitForReview(['--submit-for-review'], {}), true);
});

test('iOS deploy supports explicit TestFlight-only review opt-out', () => {
  assert.equal(resolveSubmitForReview(['--no-submit-for-review'], {}), false);
  assert.equal(resolveSubmitForReview([], { IOS_SUBMIT_FOR_REVIEW: 'false' }), false);
  assert.equal(resolveSubmitForReview([], { IOS_SUBMIT_FOR_REVIEW: '0' }), false);
});

test('release env exposes the login-only iOS audience to the Expo bundle', t => {
  const shortKey = 'GOOGLE_LOGIN_IOS_CLIENT_ID';
  const publicKey = 'EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID';
  const previousShortValue = process.env[shortKey];
  const previousPublicValue = process.env[publicKey];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-env-'));
  const envPath = path.join(tempDir, '.env.local');

  fs.writeFileSync(envPath, `${shortKey}=login-only-ios-audience\n`);
  delete process.env[shortKey];
  delete process.env[publicKey];

  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (previousShortValue === undefined) delete process.env[shortKey];
    else process.env[shortKey] = previousShortValue;
    if (previousPublicValue === undefined) delete process.env[publicKey];
    else process.env[publicKey] = previousPublicValue;
  });

  loadEnvFile(envPath, { override: true });

  assert.equal(process.env[shortKey], 'login-only-ios-audience');
  assert.equal(process.env[publicKey], 'login-only-ios-audience');
});

test('successful extension signing does not retry an unrelated Metro failure unsigned', () => {
  const log = [
    'CodeSign /build/AglitAI.app/PlugIns/NotificationService.appex',
    'error: Unable to resolve module @react-native/virtualized-lists',
    '** ARCHIVE FAILED **',
    'The following build commands failed:',
    '  PhaseScriptExecution Bundle React Native code and images',
    '(1 failure)',
  ].join('\n');
  assert.equal(isRecoverableArchiveSigningFailure(log), false);
});

test('stale automatic profiles retry only with complete distribution profiles', () => {
  const log = [
    'project: error: No Accounts: Add a new account in Accounts settings.',
    'project: error: Provisioning profile "iOS Team Provisioning Profile" doesn\'t include the App Groups capability.',
    '** ARCHIVE FAILED **',
  ].join('\n');
  assert.equal(isRecoverableArchiveSigningFailure(log), false);
  assert.equal(isRecoverableArchiveSigningFailure(log, true), true);
  assert.equal(isRecoverableArchiveSigningFailure(`${log}\nerror: Unable to resolve module example`, true), false);
});

test('actual failed signing remains eligible for export-time signing fallback', () => {
  assert.equal(isRecoverableArchiveSigningFailure('Command CodeSign failed with a nonzero exit code'), true);
  assert.equal(isRecoverableArchiveSigningFailure('codesign: errSecInternalComponent'), true);
  assert.equal(isRecoverableArchiveSigningFailure([
    '** ARCHIVE FAILED **',
    'The following build commands failed:',
    '  CodeSign /build/AglitAI.app (in target AglitAI)',
    '(1 failure)',
  ].join('\n')), true);
});
