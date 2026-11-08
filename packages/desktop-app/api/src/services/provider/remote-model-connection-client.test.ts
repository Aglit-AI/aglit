import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createECDH, createHash, createPublicKey, generateKeyPairSync, randomUUID, randomBytes, sign } from 'node:crypto';
import { deviceIdentityProofData } from '@aglit-ai/crypto/device-identity';
import { devicePairingConfirmation, startDevicePairingServer } from '@aglit-ai/crypto/remote-device-pairing';
import { requestRemoteModel } from './remote-model-connection-client';
import { deriveRemoteSessionAesKeyFromEcdh, encryptRemoteSessionPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { selectRemoteSecurityChallenge } from '../../../../electron/remote-security-challenge-selection';


function encryptedBootstrap(payload: Record<string,unknown>, init: RequestInit, server: ReturnType<typeof createECDH>) {
  const client=JSON.parse(String(init.body)), headers=new Headers(init.headers);
  const raw=server.getPublicKey();
  const serverEncryptionPublicKey=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:raw.subarray(1,33).toString('base64url'),y:raw.subarray(33).toString('base64url')}}).export({type:'spki',format:'der'}).toString('base64');
  const key=deriveRemoteSessionAesKeyFromEcdh({privateKeyBase64:server.getPrivateKey().toString('base64'),serverPublicKeyBase64:client.encryptionPublicKey});
  return Response.json({bootstrapVersion:2,serverEncryptionPublicKey,envelope:encryptRemoteSessionPayload({
    protocol:'aglit-remote-bootstrap-v2',requestNonce:headers.get('x-aglit-bootstrap-nonce'),method:'POST',
    path:'/remote-access/api/auth',httpStatus:200,deviceId:payload.deviceId,authenticatedEmail:payload.authenticatedEmail,
    clientEncryptionPublicKey:client.encryptionPublicKey,clientSigningPublicKey:client.signingPublicKey,payload,
  },key,n=>new Uint8Array(randomBytes(n)))});
}

test('passive model discovery cannot create or repeat approval dialogs', async () => {
  const original = globalThis.fetch;
  let bootstrapCalls = 0;
  const authBodies: Record<string, unknown>[] = [];
  globalThis.fetch = async (_input, init) => {
    bootstrapCalls++;
    authBodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({authenticated:false,requiresTwoFactor:true,challenge:{challengeId:'challenge-1'}}),{headers:{'content-type':'application/json'}});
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
    return encryptedBootstrap({ authenticated: true, deviceId, authenticatedEmail:binding.authenticatedEmail, remoteSessionId: sessionId, sessionToken,
      serverEncryptionPublicKey, deviceIdentityProof,
      devicePairingProof: { version: 1, exchangeId,
        confirmation: devicePairingConfirmation(sessionKey, exchangeId, deviceIdentityProof) } },init!,serverEcdh);
  };
  const deps = { endpoint: { device_id: deviceId, identity_fingerprint: fingerprint },
    origin: 'https://fixture.invalid',
    identity: async () => ({ ownerId: 'paired-owner', email: 'owner@example.invalid', token: 'fixture-token', sessionId: 'paired-owner-session' }),
    assertDevice: async () => {} };
  try {
    await assert.rejects(requestRemoteModel(deps, 'catalog', {}, undefined,
      { challenge_id: challengeId, code }), /Private device request unauthorized/);
    assert.deepEqual(authBodies.map(body => body.pairing.stage), ['start', 'finish']);
    assert.equal(protectedCalls, 1);
  } finally { globalThis.fetch = original; }
});


test('an enrolled private device can discover models without a new pairing dialog', async () => {
  const original=globalThis.fetch,deviceId='fixture-enrolled';
  const identity=generateKeyPairSync('rsa',{modulusLength:2048});
  const publicKey=identity.publicKey.export({type:'spki',format:'der'}).toString('base64');
  const fingerprint=createHash('sha256').update(Buffer.from(publicKey,'base64')).digest('hex');
  const server=createECDH('prime256v1'),raw=server.generateKeys();
  const serverEncryptionPublicKey=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:raw.subarray(1,33).toString('base64url'),y:raw.subarray(33).toString('base64url')}}).export({type:'spki',format:'der'}).toString('base64');
  let bootstraps=0,requests=0,enrollments=0;
  globalThis.fetch=async(input,init)=>{
    if(!new URL(String(input)).pathname.endsWith('/auth')){requests++;return new Response(null,{status:401});}
    bootstraps++;const body=JSON.parse(String(init?.body));
    assert.ok(body.enrollment);assert.equal(body.pairing,undefined);
    const sessionToken='enrolled-fixture-token',sessionId='enrolled-fixture-session',now=Date.now();
    const transcript={protocol:'aglit-bootstrap-v2' as const,deviceId,authenticatedEmail:'owner@example.invalid',sessionId,
      sessionTokenHash:createHash('sha256').update(sessionToken).digest('hex'),
      clientEncryptionPublicKey:body.encryptionPublicKey,clientSigningPublicKey:body.signingPublicKey,serverEncryptionPublicKey,
      issuedAt:now,expiresAt:now+300000};
    const proof={version:2 as const,identityPublicKey:publicKey,transcript,
      signature:sign('RSA-SHA256',Buffer.from(deviceIdentityProofData(transcript)),identity.privateKey).toString('base64')};
    return encryptedBootstrap({authenticated:true,deviceId,authenticatedEmail:'owner@example.invalid',
      remoteSessionId:sessionId,sessionToken,serverEncryptionPublicKey,deviceIdentityProof:proof},init!,server);
  };
  try{
    await assert.rejects(requestRemoteModel({
      endpoint:{device_id:deviceId,identity_fingerprint:fingerprint},origin:'https://fixture.invalid',
      identity:async()=>({ownerId:'enrolled-owner',email:'owner@example.invalid',token:'fixture',sessionId:'enrolled-scope'}),
      assertDevice:async()=>{},enrollment:async()=>{enrollments++;return {signature:'fixture-certificate'} as any},
    },'catalog',{}),/Private device request unauthorized/);
    assert.equal(enrollments,1);assert.equal(bootstraps,1);assert.equal(requests,1);
  }finally{globalThis.fetch=original;}
});

test('incoming requests cannot replace the code already displayed', () => {
  const old = {challengeId:'old'}, fresh = {challengeId:'fresh'}, hidden = new Set<string>();
  assert.equal(selectRemoteSecurityChallenge([fresh,old],old,hidden),old);
  assert.equal(selectRemoteSecurityChallenge([fresh],old,hidden),fresh);
  hidden.add('fresh');assert.equal(selectRemoteSecurityChallenge([fresh],undefined,hidden),undefined);
});
