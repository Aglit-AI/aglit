import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'account-server-'));
process.env.AGLIT_USER_DATA_PATH = userData;

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const write = (origin: string) => fs.writeFileSync(path.join(userData, 'account-server.json'),
  JSON.stringify({ origin, revision: 'r-' + origin.length + '-' + Date.now(), workerIdentityPublicKey: key }));

test('a saved company server that is the default server reads as the default', async () => {
  const { selectedAccountServerOrigin } = await import('./account-server-state');
  const { getDefaultPublicApiBaseUrl } = await import('../../config/remote-config');
  write(new URL(getDefaultPublicApiBaseUrl()).origin);
  assert.equal(selectedAccountServerOrigin(), null);
});

test('a real company server stays selected', async () => {
  const { selectedAccountServerOrigin } = await import('./account-server-state');
  await new Promise(resolve => setTimeout(resolve, 1100));
  write('https://accounts.company.example');
  assert.equal(selectedAccountServerOrigin(), 'https://accounts.company.example');
});
