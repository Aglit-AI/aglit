import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  INSTALLED_EMPLOYEE_IDENTITY_FILE,
  readInstalledEmployeeIdentity,
  writeInstalledEmployeeIdentity,
} from '../../../../../runtime-api/src/node/identity/installed-employee-identity';
import { readRemoteDeviceFingerprint, readRemoteDeviceIdentity } from './remote-device-identity';

test('the installed employee cache rechecks replacement, corruption and removal', context => {
  const root = mkdtempSync(path.join(tmpdir(), 'installed-employee-identity-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, INSTALLED_EMPLOYEE_IDENTITY_FILE);
  const first = writeInstalledEmployeeIdentity(root, 'test-device', 'a'.repeat(64));
  assert.deepEqual(readInstalledEmployeeIdentity(root), first);
  const cached = readInstalledEmployeeIdentity(root);
  assert.strictEqual(readInstalledEmployeeIdentity(root), cached);
  const { atime, mtime } = statSync(file);
  const replacement = writeInstalledEmployeeIdentity(root, 'test-device', 'b'.repeat(64));
  utimesSync(file, atime, mtime);
  assert.deepEqual(readInstalledEmployeeIdentity(root), replacement);
  writeFileSync(file, '{'.repeat(statSync(file).size));
  utimesSync(file, atime, mtime);
  assert.throws(() => readInstalledEmployeeIdentity(root), SyntaxError);
  unlinkSync(file);
  assert.equal(readInstalledEmployeeIdentity(root), null);
});

test('the public fingerprint cache never survives a key rotation or removal', async context => {
  const root = mkdtempSync(path.join(tmpdir(), 'remote-device-fingerprint-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'app-rsa-key.pem');
  const generatePem = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    format: 'pem', type: 'pkcs8',
  });
  writeFileSync(file, generatePem(), { mode: 0o600 });
  const first = (await readRemoteDeviceIdentity(root)).fingerprint;
  assert.equal(await readRemoteDeviceFingerprint(root), first);
  assert.equal(await readRemoteDeviceFingerprint(root), first);
  const { atime, mtime } = statSync(file);
  writeFileSync(`${file}.next`, generatePem(), { mode: 0o600 });
  utimesSync(`${file}.next`, atime, mtime);
  renameSync(`${file}.next`, file);
  const replacement = (await readRemoteDeviceIdentity(root)).fingerprint;
  assert.notEqual(replacement, first);
  assert.equal(await readRemoteDeviceFingerprint(root), replacement);
  writeFileSync(file, 'invalid');
  await assert.rejects(readRemoteDeviceFingerprint(root));
  unlinkSync(file);
  await assert.rejects(readRemoteDeviceFingerprint(root), { code: 'ENOENT' });
});
