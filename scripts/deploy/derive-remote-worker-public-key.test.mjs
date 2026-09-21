import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { derivePublicKeyFromPrivateKey } from './derive-remote-worker-public-key.mjs';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const expectedPublicKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

test('derives the public key from base64 DER private key material', () => {
  const privateDer = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  assert.equal(derivePublicKeyFromPrivateKey(privateDer), expectedPublicKey);
});

test('derives the public key from raw PEM private key material', () => {
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  assert.equal(derivePublicKeyFromPrivateKey(privatePem), expectedPublicKey);
});

test('derives the public key from base64-wrapped PEM private key material', () => {
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  assert.equal(
    derivePublicKeyFromPrivateKey(Buffer.from(privatePem).toString('base64')),
    expectedPublicKey
  );
});
