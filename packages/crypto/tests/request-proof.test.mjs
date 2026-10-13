import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteRequestProofData, verifyRemoteRequestProof } from '../src/request-proof.ts';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
// Load the exact source independently of the desktop package's CommonJS boundary.
const guardSource = await readFile(new URL('../../desktop-app/api/src/services/remote/remote-request-replay-guard.ts', import.meta.url), 'utf8');
const { RemoteRequestReplayGuard } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(guardSource)).toString('base64'));

test('v2 real signatures bind body, route, query, method, session, timestamp and survive verifier restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aglit-proof-test-'));
  try {
    const keys = generateKeyPairSync('ed25519');
    const now = Date.now();
    const body = { _aglitEncrypted: true, ciphertext: 'synthetic-only' };
    const context = { version: '2', method: 'POST', path: '/remote-access/api/chats?deviceId=one&session=chat', sessionToken: 'synthetic-session-token', timestamp: String(now) };
    const nonce = '78bccd2b-51aa-48e1-b28a-e931c92c51c1';
    const signature = sign(null, Buffer.from(await remoteRequestProofData(body, nonce, context)), keys.privateKey).toString('base64');
    let guard = new RemoteRequestReplayGuard(directory);
    const check = (patch = {}) => verifyRemoteRequestProof({ body, context, nonce, signature, now,
      verifySignature: (data, sig) => verify(null, Buffer.from(data), keys.publicKey, Buffer.from(sig, 'base64')),
      claimNonce: (nonce, expiry) => guard.claim('session-one', nonce, expiry), ...patch });
    for (const tamper of [
      { method: 'DELETE' }, { path: '/chats/other?deviceId=one&session=chat' },
      { path: '/chats?deviceId=two&session=chat' }, { sessionToken: 'different-session' },
      { timestamp: String(now + 1) }, { version: '1' },
    ]) assert.equal((await check({ context: { ...context, ...tamper } })).valid, false);
    assert.equal((await check({ body: { ...body, ciphertext: 'changed' } })).valid, false);
    assert.equal((await check({ context: { ...context, path: '/chats?session=chat&deviceId=one' } })).valid, true);
    assert.equal((await check()).reason, 'nonce_reused');
    guard = new RemoteRequestReplayGuard(directory);
    assert.equal((await check()).reason, 'nonce_reused');
    assert.equal((await check({ now: now + 360_000 })).reason, 'signature_expired');
    await guard.cleanup(now + 360_000);
    assert.equal((await check({ now: now + 360_000 })).reason, 'signature_expired');
    assert.equal((await check({ context: { ...context, timestamp: String(now + 86_400_000) } })).reason, 'signature_expired');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('atomic durable claim allows only one concurrent execution and storage failure denies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aglit-proof-race-'));
  try {
    const a = new RemoteRequestReplayGuard(directory), b = new RemoteRequestReplayGuard(directory);
    const claims = await Promise.all([a.claim('s', 'n', Date.now() + 10_000), b.claim('s', 'n', Date.now() + 10_000)]);
    assert.deepEqual(claims.sort(), [false, true]);
    const keys = generateKeyPairSync('ed25519');
    const context = { version:'2', method:'POST',path:'/chats',sessionToken:'synthetic',timestamp:String(Date.now()) };
    const nonce = '78bccd2b-51aa-48e1-b28a-e931c92c51c2';
    const data = await remoteRequestProofData({}, nonce, context);
    const result = await verifyRemoteRequestProof({ body:{},nonce,context,
      signature:sign(null,Buffer.from(data),keys.privateKey).toString('base64'),
      verifySignature:(text,sig)=>verify(null,Buffer.from(text),keys.publicKey,Buffer.from(sig,'base64')),
      claimNonce:async()=>{ throw new Error('disk unavailable'); } });
    assert.equal(result.valid,false);
  } finally { await rm(directory,{recursive:true,force:true}); }
});
