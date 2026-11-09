const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path'), crypto = require('node:crypto');
const { transformSync } = require('esbuild');
function fixture() {
  const records = new Map(), mounts = [], owner = { ownerId: 'owner-fixture', email: 'owner@example.invalid', sessionId: 'original-login' };
  let reads = 0, closes = 0, failRead = false, failWrite = false, authorized = true, readGate;
  const assertOwner = async () => { if (!authorized) throw Error('Owner signed out'); };
  const storage = { userDataPath: '/fixture/native-profile', async get(db, key) { return records.get(db + '/' + key) ?? null; },
    async put(db, key, value) { if (failWrite) throw Error('Fixture write rejected'); records.set(db + '/' + key, JSON.parse(JSON.stringify(value))); } };
  const imports = {
    '../../../../electron/consumer-voice-account': {
      originalVoiceBrowserProfiles: email => email === owner.email ? [{ profile_id: 'Profile 11', name: 'Owned fixture' }] : [],
      async createOriginalBrowserVoiceReader(options) {
        reads++; await options.assertOwner(); if (readGate) await readGate; if (failRead) throw Error('Protected credential access unavailable');
        const accountId = 'a'.repeat(64);
        return { accountId, async read() { return { ownerId: owner.ownerId, accountId, revision: 'original-session',
          provider: options.provider, transport: { marker: 'controlled-private-transport-fixture' } }; }, close() { closes++; } };
      },
    },
    '@aglit-ai/runtime-api/node/providers/voice-bridge/consumer-account': {
      async mountNativeConsumerVoiceAccount(options) {
        mounts.push(options); await options.assertOwner();
        const session = await options.readSession();
        assert.equal(session.ownerId, owner.ownerId);
        return { connectionId: 'local:voice:' + options.provider + ':' + crypto.createHash('sha256')
          .update(JSON.stringify([owner.ownerId, session.accountId])).digest('hex').slice(0, 32), close() {} };
      },
    },
  };
  const module = { exports: {} };
  const source = transformSync(fs.readFileSync(path.join(__dirname, 'consumer-voice-connections.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  vm.runInNewContext(source, { module, exports: module.exports, AbortController, Buffer,
    require: id => id in imports ? imports[id] : require(id) });
  return { ...module.exports, owner, storage, assertOwner, records, mounts, get reads() { return reads; }, get closes() { return closes; },
    pauseReads() { let release; readGate = new Promise(resolve => { release = resolve; }); return release; }, failReads() { failRead = true; }, failWrites() { failWrite = true; }, revoke() { authorized = false; } };
}
test('native connect persists identifiers only; independent voice selection and disconnect preserve browser custody', async () => {
  const f = fixture();
  const connected = await f.connectConsumerVoiceAccount(f.storage, f.owner, { provider: 'claude', profileId: 'Profile 11' }, f.assertOwner);
  assert.equal(f.reads, 1); assert.equal(f.mounts.length, 1);
  assert.equal(JSON.stringify([...f.records]).includes('controlled-private-transport-fixture'), false);
  assert.equal(await f.selectedConsumerVoiceConnection(f.storage, f.owner), null);
  await f.selectConsumerVoiceConnection(f.storage, f.owner, connected.connection_id, f.assertOwner);
  assert.equal(await f.selectedConsumerVoiceConnection(f.storage, f.owner), connected.connection_id);
  await f.disconnectConsumerVoiceAccount(f.storage, f.owner, connected.connection_id, f.assertOwner);
  assert.equal(await f.selectedConsumerVoiceConnection(f.storage, f.owner), null);
  assert.equal(f.closes, 1);
});
test('discovery never repeats a failed protected credential handoff automatically', async () => {
  const f = fixture(), accountId = 'a'.repeat(64);
  f.records.set('native-consumer-voice/' + f.owner.ownerId, [{ provider: 'claude', profileId: 'Profile 11', accountId,
    connectionId: 'local:voice:claude:' + 'b'.repeat(32) }]);
  f.failReads();
  await f.restoreConsumerVoiceAccounts(f.storage, f.owner, f.assertOwner);
  await new Promise(resolve => setImmediate(resolve));
  await f.restoreConsumerVoiceAccounts(f.storage, f.owner, f.assertOwner);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.reads, 1); assert.equal(f.mounts.length, 0);
});
test('unowned profiles and revoked owners cannot connect or persist native credentials', async () => {
  const f = fixture();
  await assert.rejects(() => f.connectConsumerVoiceAccount(f.storage, f.owner, { provider: 'gemini', profileId: 'Profile 99' }, f.assertOwner));
  assert.equal(f.reads, 0);
  f.revoke();
  await assert.rejects(() => f.connectConsumerVoiceAccount(f.storage, f.owner, { provider: 'gemini', profileId: 'Profile 11' }, f.assertOwner));
  assert.equal(f.records.size, 0);
});

test('a cold voice call waits for its saved account restoration without opening another credential reader', async () => {
  const f = fixture(), accountId = 'a'.repeat(64), connectionId = 'local:voice:claude:' + crypto.createHash('sha256')
    .update(JSON.stringify([f.owner.ownerId, accountId])).digest('hex').slice(0, 32);
  f.records.set('native-consumer-voice/' + f.owner.ownerId, [{ provider: 'claude', profileId: 'Profile 11', accountId, connectionId }]);
  const release = f.pauseReads();
  await f.restoreConsumerVoiceAccounts(f.storage, f.owner, f.assertOwner);
  let ready = false;
  const call = f.prepareConsumerVoiceConnection(f.storage, f.owner, connectionId, f.assertOwner).then(() => { ready = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false); assert.equal(f.reads, 1); assert.equal(f.mounts.length, 0);
  release(); await call;
  assert.equal(ready, true); assert.equal(f.reads, 1); assert.equal(f.mounts.length, 1);
  await assert.rejects(() => f.prepareConsumerVoiceConnection(f.storage, f.owner, 'local:voice:claude:' + '0'.repeat(32), f.assertOwner));
});
