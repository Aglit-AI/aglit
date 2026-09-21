import { describe, expect, it, jest } from '@jest/globals';

import { prepareNotificationEncryptionIdentity } from './mobilePushEncryptionIdentity';

const derivePublicKeyBase64 = (privateKeyBase64: string): string => `public:${privateKeyBase64}`;

const generateTestPair = (suffix: string) => ({
  privateKeyBase64: `private-${suffix}`,
  publicKeyBase64: `public:private-${suffix}`,
});

describe('prepareNotificationEncryptionIdentity', () => {
  it('stores and verifies the exact private key before exposing its public key', async () => {
    const pair = generateTestPair('one');
    let storedKey: string | null = null;
    const keyStore = {
      storeEncryptionKey: jest.fn(async (value: string) => {
        storedKey = value;
        return true;
      }),
      getEncryptionKey: jest.fn(async () => storedKey),
    };

    await expect(
      prepareNotificationEncryptionIdentity({
        privateKeyBase64: pair.privateKeyBase64,
        publicKeyBase64: pair.publicKeyBase64,
        keyStore,
        derivePublicKeyBase64,
      })
    ).resolves.toEqual({ ready: true, publicKeyBase64: pair.publicKeyBase64 });
    expect(keyStore.storeEncryptionKey).toHaveBeenCalledWith(pair.privateKeyBase64);
  });

  it('fails closed when the registered public key does not match the private key', async () => {
    const pair = generateTestPair('one');
    const otherPair = generateTestPair('two');
    const keyStore = {
      storeEncryptionKey: jest.fn(async () => true),
      getEncryptionKey: jest.fn(async () => pair.privateKeyBase64),
    };

    await expect(
      prepareNotificationEncryptionIdentity({
        privateKeyBase64: pair.privateKeyBase64,
        publicKeyBase64: otherPair.publicKeyBase64,
        keyStore,
        derivePublicKeyBase64,
      })
    ).resolves.toEqual({ ready: false, reason: 'public_private_key_mismatch' });
    expect(keyStore.storeEncryptionKey).not.toHaveBeenCalled();
  });

  it('fails closed when the native extension reads back a different key', async () => {
    const pair = generateTestPair('one');
    const otherPair = generateTestPair('two');
    const keyStore = {
      storeEncryptionKey: jest.fn(async () => true),
      getEncryptionKey: jest.fn(async () => otherPair.privateKeyBase64),
    };

    await expect(
      prepareNotificationEncryptionIdentity({
        privateKeyBase64: pair.privateKeyBase64,
        publicKeyBase64: pair.publicKeyBase64,
        keyStore,
        derivePublicKeyBase64,
      })
    ).resolves.toEqual({ ready: false, reason: 'native_key_store_key_mismatch' });
  });
});
