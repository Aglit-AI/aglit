import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { deviceIdentityProofData, deviceIdentityFingerprint, verifyDeviceIdentityProof } from '../src/device-identity.ts';

test('verified independent device identity accepts exact bootstrap and rejects unverified/relay substitution', async () => {
  const now = Date.now();
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = key.publicKey.export({ type:'spki',format:'der' }).toString('base64');
  const expected = {deviceId:'device-one',authenticatedEmail:'synthetic@example.test',sessionId:'session-one',sessionToken:'synthetic-token',
    clientEncryptionPublicKey:'synthetic-ecdh-client',clientSigningPublicKey:'synthetic-ed25519-client',serverEncryptionPublicKey:'synthetic-ecdh-server'};
  const transcript = {protocol:'aglit-bootstrap-v2',...expected, sessionTokenHash:createHash('sha256').update(expected.sessionToken).digest('hex'),issuedAt:now,expiresAt:now+300_000};
  delete transcript.sessionToken;
  const proof = {version:2,identityPublicKey:publicKey,transcript,
    signature:sign('RSA-SHA256',Buffer.from(deviceIdentityProofData(transcript)),key.privateKey).toString('base64')};
  const pin = await deviceIdentityFingerprint(publicKey);
  await verifyDeviceIdentityProof(proof, expected, pin);
  await assert.rejects(()=>verifyDeviceIdentityProof(proof,expected,''));
  for (const field of ['deviceId','authenticatedEmail','sessionId','sessionToken','clientEncryptionPublicKey','clientSigningPublicKey','serverEncryptionPublicKey']) {
    await assert.rejects(()=>verifyDeviceIdentityProof(proof,{...expected,[field]:'changed'},pin));
  }
  await assert.rejects(()=>verifyDeviceIdentityProof({...proof,transcript:{...transcript,serverEncryptionPublicKey:'relay-key'}},expected,pin));
  await assert.rejects(()=>verifyDeviceIdentityProof(proof,expected,pin,{},now+300_001));
  const relay = generateKeyPairSync('rsa',{modulusLength:2048});
  const forged = {...proof, identityPublicKey:relay.publicKey.export({type:'spki',format:'der'}).toString('base64'),
    signature:sign('RSA-SHA256',Buffer.from(deviceIdentityProofData(transcript)),relay.privateKey).toString('base64')};
  await assert.rejects(()=>verifyDeviceIdentityProof(forged,expected,pin));
  // A legitimate new ECDH key can rotate only with the same verified identity signature.
  const rotated = {...transcript,serverEncryptionPublicKey:'new-real-ecdh-key'};
  const rotatedProof = {...proof,transcript:rotated,signature:sign('RSA-SHA256',Buffer.from(deviceIdentityProofData(rotated)),key.privateKey).toString('base64')};
  await verifyDeviceIdentityProof(rotatedProof,{...expected,serverEncryptionPublicKey:rotated.serverEncryptionPublicKey},pin);
});
