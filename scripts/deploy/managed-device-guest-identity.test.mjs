import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  derivePublicKeyFingerprint,
  restorePrivateKeyFromGuest,
} from './managed-device-identity-secrets.mjs';

const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const fingerprint = derivePublicKeyFingerprint(
  pair.publicKey.export({ type: 'spki', format: 'pem' })
);
const target = { deviceId: 'test-device', host: 'user@host.example', guest: '192.0.2.10' };

test('guest restore validates registered identity before persisting a private file', () => {
  const identityRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-guest-identity-'));
  try {
    const result = restorePrivateKeyFromGuest({
      ...target,
      identityRoot,
      expectedPublicKeyFingerprint: fingerprint,
      runner: () => ({ status: 0, stdout: privateKey }),
    });
    assert.equal(fs.readFileSync(result.privateKeyPath, 'utf8'), privateKey);
    assert.equal(fs.statSync(result.privateKeyPath).mode & 0o777, 0o600);
    assert.throws(
      () =>
        restorePrivateKeyFromGuest({
          ...target,
          deviceId: 'wrong-device',
          identityRoot,
          expectedPublicKeyFingerprint: '0'.repeat(64),
          runner: () => ({ status: 0, stdout: privateKey }),
        }),
      /mismatch/
    );
    assert.equal(fs.existsSync(path.join(identityRoot, 'wrong-device')), false);
  } finally {
    fs.rmSync(identityRoot, { recursive: true, force: true });
  }
});

test('guest restore fails closed without registry identity and does not leak SSH output', () => {
  assert.throws(
    () => restorePrivateKeyFromGuest({ ...target, runner: () => assert.fail('must not connect') }),
    /Registered identity/
  );
  assert.throws(
    () =>
      restorePrivateKeyFromGuest({
        ...target,
        expectedPublicKeyFingerprint: fingerprint,
        runner: () => ({ status: 1, stdout: privateKey, stderr: 'secret output' }),
      }),
    error => error.message === 'Existing guest identity is unavailable for device "test-device".'
  );
});
