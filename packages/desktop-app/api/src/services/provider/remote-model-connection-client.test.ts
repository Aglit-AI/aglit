import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createECDH, createHash, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { deviceIdentityProofData } from '@aglit-ai/crypto/device-identity';
import { devicePairingConfirmation, startDevicePairingServer } from '@aglit-ai/crypto/remote-device-pairing';
import { requestRemoteModel } from './remote-model-connection-client';
import { selectRemoteSecurityChallenge } from '../../../../electron/remote-security-challenge-selection';

test('passive model discovery cannot create or repeat approval dialogs', async () => {
  const original = globalThis.fetch;
  let bootstrapCalls = 0;
  const authBodies: Record<string, unknown>[] = [];
  globalThis.fetch = async (_input, init) => {
    bootstrapCalls++;
    authBodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({requiresTwoFactor:true,challenge:{challengeId:'challenge-1'}}),{headers:{'content-type':'application/json'}});
  };
  const deps = { endpoint:{id:'remote:fixture',device_id:'fixture',name:'Fixture',identity_fingerprint:'a'.repeat(64)},
    origin:'https://fixture.invalid',identity:async()=>({ownerId:'fixture-owner',email:'owner@example.invalid',token:'fixture-token',sessionId:'fixture-session'}),
    assertDevice:async()=>{} };
  try {
    for(let i=0;i<20;i++)await assert.rejects(requestRemoteModel(deps,'catalog',{}), {code:'MODEL_AUTHENTICATION_REQUIRED'});
    assert.equal(bootstrapCalls,0);
    // Explicit connect may ask once. Repeated background discovery and foreground
    // retries preserve that pending challenge without generating another code.
    await assert.rejects(requestRemoteModel(deps,'catalog',{},undefined,{}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
    assert.equal(bootstrapCalls,1);
    for(let i=0;i<20;i++) {
      await assert.rejects(requestRemoteModel(deps,'catalog',{}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
      await assert.rejects(requestRemoteModel(deps,'responses',{model:'fixture'}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
    }
    assert.equal(bootstrapCalls,1);
    // Submitting the code remains an explicit authentication attempt.
    await assert.rejects(requestRemoteModel(deps,'catalog',{},undefined,{challenge_id:'challenge-1',code:'123456'}));
    assert.equal(bootstrapCalls,2);
    assert.equal(authBodies[1].challengeId, 'challenge-1');
    assert.equal((authBodies[1].pairing as { stage?: string })?.stage, 'start');
    assert.ok(authBodies.every(body => !Object.hasOwn(body, 'code')));
  } finally { globalThis.fetch=original; }
});

test('explicit model pairing completes PAKE and identity proof without sending the code', async () => {
  const original = globalThis.fetch;
  const code = '123456', challengeId = 'challenge-paired', deviceId = 'fixture-paired';
  const identity = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const identityPublicKey = identity.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const fingerprint = createHash('sha256').update(Buffer.from(identityPublicKey, 'base64')).digest('hex');
  const serverEcdh = createECDH('prime256v1'), rawServerKey = serverEcdh.generateKeys();
  const serverEncryptionPublicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
    x: rawServerKey.subarray(1, 33).toString('base64url'), y: rawServerKey.subarray(33).toString('base64url') } })
    .export({ type: 'spki', format: 'der' }).toString('base64');
  const authBodies: Record<string, any>[] = [];
  let server: Awaited<ReturnType<typeof startDevicePairingServer>> | undefined;
  let exchangeId = '';
  let protectedCalls = 0;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (!path.endsWith('/auth')) { protectedCalls++; return new Response(null, { status: 401 }); }
    const body = JSON.parse(String(init?.body));
    authBodies.push(body);
    assert.equal(Object.hasOwn(body, 'code'), false);
    assert.equal(body.challengeId, challengeId);
    const binding = { deviceId, authenticatedEmail: 'owner@example.invalid', challengeId,
      clientInstanceId: body.clientInstanceId, clientSigningPublicKey: body.signingPublicKey,
      clientEncryptionPublicKey: body.encryptionPublicKey };
    if (body.pairing.stage === 'start') {
      server = await startDevicePairingServer(code, binding, body.pairing.message);
      exchangeId = randomUUID();
      return Response.json({ authenticated: false, requiresTwoFactor: true,
        pairing: { version: 1, exchangeId, message: server.message } });
    }
    assert.equal(body.pairing.stage, 'finish');
    assert.equal(body.pairing.exchangeId, exchangeId);
    const sessionKey = server!.finish(body.pairing.message);
    const sessionId = 'paired-session', sessionToken = 'paired-token', now = Date.now();
    const transcript = { protocol: 'aglit-bootstrap-v2' as const, deviceId,
      authenticatedEmail: binding.authenticatedEmail, sessionId,
      sessionTokenHash: createHash('sha256').update(sessionToken).digest('hex'),
      clientEncryptionPublicKey: binding.clientEncryptionPublicKey,
      clientSigningPublicKey: binding.clientSigningPublicKey, serverEncryptionPublicKey,
      issuedAt: now, expiresAt: now + 300_000 };
    const deviceIdentityProof = { version: 2 as const, identityPublicKey, transcript,
      signature: sign('RSA-SHA256', Buffer.from(deviceIdentityProofData(transcript)), identity.privateKey).toString('base64') };
    return Response.json({ authenticated: true, remoteSessionId: sessionId, sessionToken,
      serverEncryptionPublicKey, deviceIdentityProof,
      devicePairingProof: { version: 1, exchangeId,
        confirmation: devicePairingConfirmation(sessionKey, exchangeId, deviceIdentityProof) } });
  };
  const deps = { endpoint: { device_id: deviceId, identity_fingerprint: fingerprint },
    origin: 'https://fixture.invalid',
    identity: async () => ({ ownerId: 'paired-owner', email: 'owner@example.invalid', token: 'fixture-token', sessionId: 'paired-owner-session' }),
    assertDevice: async () => {} };
  try {
    await assert.rejects(requestRemoteModel(deps, 'catalog', {}, undefined,
      { challenge_id: challengeId, code }), /session expired/);
    assert.deepEqual(authBodies.map(body => body.pairing.stage), ['start', 'finish']);
    assert.equal(protectedCalls, 1);
  } finally { globalThis.fetch = original; }
});

test('incoming requests cannot replace the code already displayed', () => {
  const old = {challengeId:'old'}, fresh = {challengeId:'fresh'}, hidden = new Set<string>();
  assert.equal(selectRemoteSecurityChallenge([fresh,old],old,hidden),old);
  assert.equal(selectRemoteSecurityChallenge([fresh],old,hidden),fresh);
  hidden.add('fresh');assert.equal(selectRemoteSecurityChallenge([fresh],undefined,hidden),undefined);
});
