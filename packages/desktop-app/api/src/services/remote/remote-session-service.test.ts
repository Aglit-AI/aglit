/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';
import { generateKeyPairSync } from 'crypto';

import { RemoteSessionService } from './remote-session-service';

const createMockStorageManager = () => {
  const databases = new Map<string, Record<string, unknown>>();
  return {
    async get(database: string, key: string) {
      const db = databases.get(database);
      return db?.[key] ?? null;
    },
    async put(database: string, key: string, value: unknown) {
      const db = databases.get(database) ?? {};
      db[key] = value;
      databases.set(database, db);
    },
  };
};

describe('RemoteSessionService.createSessionForAuthenticatedDevice', () => {
  it('mints a session with fresh signing and encryption keys without a challenge', async () => {
    const service = new RemoteSessionService(createMockStorageManager() as any);
    const signingKeyPair = generateKeyPairSync('ed25519');
    const encryptionKeyPair = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });

    const result = await service.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'device-fingerprint-1',
      deviceLabel: 'iPhone',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey: signingKeyPair.publicKey
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey: encryptionKeyPair.publicKey
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
      encryptionKeyAlgorithm: 'ECDH-P256',
    });

    expect(result.success).toBe(true);
    expect(result.sessionToken).toEqual(expect.any(String));
    expect(result.session?.sessionId).toEqual(expect.any(String));
    expect(result.signingKeyRegistered).toBe(true);
    expect(result.encryptionKeyRegistered).toBe(true);
    expect(result.serverEncryptionPublicKey).toEqual(expect.any(String));
  });
});
