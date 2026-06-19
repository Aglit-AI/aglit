/// <reference types="jest" />

import { p256 } from '@noble/curves/p256';

import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  remoteSessionBytesToBase64,
} from './remote-session-crypto';

const P256_SPKI_PREFIX = new Uint8Array([
  0x30,
  0x59,
  0x30,
  0x13,
  0x06,
  0x07,
  0x2a,
  0x86,
  0x48,
  0xce,
  0x3d,
  0x02,
  0x01,
  0x06,
  0x08,
  0x2a,
  0x86,
  0x48,
  0xce,
  0x3d,
  0x03,
  0x01,
  0x07,
  0x03,
  0x42,
  0x00,
]);

const privateKeyBase64 = (fill: number): string =>
  remoteSessionBytesToBase64(Uint8Array.from({ length: 32 }, () => fill));

const publicKeyBase64 = (privateKey: string): string => {
  const privateKeyBytes = Buffer.from(privateKey, 'base64');
  const rawPublicKey = p256.getPublicKey(privateKeyBytes, false);
  const spkiPublicKey = new Uint8Array(P256_SPKI_PREFIX.length + rawPublicKey.length);
  spkiPublicKey.set(P256_SPKI_PREFIX);
  spkiPublicKey.set(rawPublicKey, P256_SPKI_PREFIX.length);
  return remoteSessionBytesToBase64(spkiPublicKey);
};

const deterministicRandomBytes = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => index + 1);

describe('remote session crypto interoperability', () => {
  it('derives matching AES keys and decrypts an encrypted envelope across peers', () => {
    const mobilePrivateKey = privateKeyBase64(7);
    const serverPrivateKey = privateKeyBase64(11);

    const mobileAesKey = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: mobilePrivateKey,
      serverPublicKeyBase64: publicKeyBase64(serverPrivateKey),
    });
    const serverAesKey = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: serverPrivateKey,
      serverPublicKeyBase64: publicKeyBase64(mobilePrivateKey),
    });

    expect(remoteSessionBytesToBase64(mobileAesKey)).toBe(remoteSessionBytesToBase64(serverAesKey));

    const payload = {
      type: 'mobile-smoke',
      nested: { deviceId: 'iphone-test-target' },
      count: 2,
    };
    const envelope = encryptRemoteSessionPayload(payload, mobileAesKey, deterministicRandomBytes);

    expect(decryptRemoteSessionPayload(serverAesKey, envelope)).toEqual(payload);
  });

  it('fails to decrypt when the peer key does not match the envelope key', () => {
    const mobilePrivateKey = privateKeyBase64(7);
    const serverPrivateKey = privateKeyBase64(11);
    const wrongServerPrivateKey = privateKeyBase64(13);

    const mobileAesKey = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: mobilePrivateKey,
      serverPublicKeyBase64: publicKeyBase64(serverPrivateKey),
    });
    const wrongServerAesKey = deriveRemoteSessionAesKeyFromEcdh({
      privateKeyBase64: wrongServerPrivateKey,
      serverPublicKeyBase64: publicKeyBase64(mobilePrivateKey),
    });

    const envelope = encryptRemoteSessionPayload(
      { type: 'mobile-smoke' },
      mobileAesKey,
      deterministicRandomBytes
    );

    expect(() => decryptRemoteSessionPayload(wrongServerAesKey, envelope)).toThrow();
  });
});
