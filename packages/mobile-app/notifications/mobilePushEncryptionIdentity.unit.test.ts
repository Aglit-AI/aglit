import { describe, expect, it, jest } from '@jest/globals';

import {
  prepareNotificationEncryptionIdentity,
  preparePersistentNotificationEncryptionIdentity,
} from './mobilePushEncryptionIdentity';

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

describe('persistent notification installation identity', () => {
  it('keeps a registered key when a remote desktop auth session rotates', async () => {
    const registered = generateTestPair('registered');
    const remote = generateTestPair('new-remote-session');
    const keyStore = {
      getEncryptionKey: jest.fn(async () => registered.privateKeyBase64),
      storeEncryptionKey: jest.fn(async () => true),
    };
    await expect(
      preparePersistentNotificationEncryptionIdentity({
        ...remote,
        keyStore,
        derivePublicKeyBase64,
      })
    ).resolves.toEqual({ ready: true, publicKeyBase64: registered.publicKeyBase64 });
    expect(keyStore.storeEncryptionKey).not.toHaveBeenCalled();
  });

  it('serializes concurrent first registrations without replacing the winning key', async () => {
    let stored: string | null = null;
    const keyStore = {
      getEncryptionKey: jest.fn(async () => stored),
      storeEncryptionKey: jest.fn(async (value: string) => {
        stored = value;
        return true;
      }),
    };
    const first = generateTestPair('first');
    const second = generateTestPair('second');
    const results = await Promise.all([
      preparePersistentNotificationEncryptionIdentity({
        ...first,
        keyStore,
        derivePublicKeyBase64,
      }),
      preparePersistentNotificationEncryptionIdentity({
        ...second,
        keyStore,
        derivePublicKeyBase64,
      }),
    ]);
    expect(results).toEqual([
      { ready: true, publicKeyBase64: first.publicKeyBase64 },
      { ready: true, publicKeyBase64: first.publicKeyBase64 },
    ]);
    expect(keyStore.storeEncryptionKey).toHaveBeenCalledTimes(1);
  });
});
