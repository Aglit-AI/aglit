import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { enrollEmployeePublicKeys } from './enroll-employee-public-keys.mjs';

const keys = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).publicKey;
test('enrolls reviewed registered keys; removes disabled keys and rejects ambiguous identities', () => {
  const a = keys(),
    b = keys();
  const assignments = [
    { employeeId: 'a', primaryLaptopDeviceId: 'a' },
    { employeeId: 'b', primaryLaptopDeviceId: 'b' },
  ];
  const registry = [
    { deviceId: 'a', deviceIdentity: { publicKey: a } },
    { deviceId: 'b', deviceIdentity: { publicKey: b } },
  ];
  const enrolled = enrollEmployeePublicKeys(assignments, registry);
  assert.equal(enrolled[0].primaryLaptopPublicKey, a);
  assert.equal(enrolled[1].primaryLaptopPublicKey, b);
  assert.equal(
    enrollEmployeePublicKeys(enrolled, [
      { ...registry[0], remoteAccess: { enabled: false } },
      registry[1],
    ])[0].primaryLaptopPublicKey,
    undefined
  );
  for (const invalid of [
    [],
    [registry[0], registry[0], registry[1]],
    [registry[0], { ...registry[1], deviceIdentity: { publicKey: a } }],
  ]) {
    assert.throws(() => enrollEmployeePublicKeys(assignments, invalid));
  }
  assert.throws(() => enrollEmployeePublicKeys([assignments[0], assignments[0]], registry));
});
