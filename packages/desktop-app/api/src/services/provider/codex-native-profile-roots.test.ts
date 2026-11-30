import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { nativeCodexProfileRoots } from './codex-native-profile-roots';

test('native profile receipts are reused only while the owned file is unchanged', {
  skip: process.platform !== 'darwin',
}, async context => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-profile-roots-')));
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));
  context.mock.method(os, 'homedir', () => home);
  const root = path.join(home, 'Library', 'Application Support', 'Aglit Computer Use');
  const profile = path.join(root, 'Aglit AI');
  const receipt = path.join(root, 'installation.json');
  const value = { kind: 'aglit-computer-use-installation-v1', root, profile, environment: 'production' };
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(receipt, JSON.stringify(value));
  const reads = context.mock.method(fs, 'readFileSync');

  const [installed] = await nativeCodexProfileRoots();
  assert.equal(installed.profileRoot, profile);
  await installed.assertCurrent();
  assert.equal((await nativeCodexProfileRoots()).length, 1);
  assert.equal(reads.mock.callCount(), 1);

  const { atime, mtime } = fs.statSync(receipt);
  fs.writeFileSync(`${receipt}.next`, JSON.stringify({ ...value, environment: 'untrusted!' }));
  fs.utimesSync(`${receipt}.next`, atime, mtime);
  fs.renameSync(`${receipt}.next`, receipt);
  await assert.rejects(async () => installed.assertCurrent(), /installation changed/);
  assert.deepEqual(await nativeCodexProfileRoots(), []);

  fs.unlinkSync(receipt);
  await assert.rejects(async () => installed.assertCurrent(), { code: 'ENOENT' });
});
