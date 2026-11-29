import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const source = await readFile(new URL('./peer-recovery-client.ts', import.meta.url), 'utf8');
const moduleUrl = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString('base64')}`;
const {
  readPeerRecoveryClient,
  rememberPeerRecoveryCertificate,
  startPeerRecoveryClient,
} = await import(moduleUrl);

test('concurrent revocation responses keep one fresh identity and preserve its pairing', async () => {
  const records = new Map();
  let writes = 0;
  const storage = {
    get: async (_namespace, key) => records.get(key),
    async put(_namespace, key, value) {
      await setImmediate();
      writes += 1;
      records.set(key, value);
    },
  };
  const recover = (revokedClientId) => startPeerRecoveryClient(storage, 'account', 'device', revokedClientId);
  const recoveries = await Promise.all(Array.from({ length: 8 }, () => recover('revoked-shared-key')));
  const [fresh] = recoveries;
  assert.notEqual(fresh.identity.clientInstanceId, 'revoked-shared-key');
  assert.equal(fresh.certificate, undefined);
  assert.deepEqual(recoveries.map(client => client.identity.clientInstanceId), Array(8).fill(fresh.identity.clientInstanceId));
  assert.equal(writes, 1);
  assert.equal(await readPeerRecoveryClient(storage, 'account', 'other-device'), null);

  const certificate = { clientInstanceId: fresh.identity.clientInstanceId };
  await rememberPeerRecoveryCertificate(storage, 'account', 'device', certificate);
  assert.equal((await recover('revoked-shared-key')).certificate, certificate);

  const replacement = recover(fresh.identity.clientInstanceId);
  await rememberPeerRecoveryCertificate(storage, 'account', 'device', certificate);
  const next = await replacement;
  assert.notEqual(next.identity.clientInstanceId, fresh.identity.clientInstanceId);
  assert.equal((await readPeerRecoveryClient(storage, 'account', 'device')).certificate, undefined);
  assert.equal(writes, 3);
});
