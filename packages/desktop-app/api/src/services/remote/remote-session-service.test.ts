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

  it('keeps the server encryption public key stable when reusing the same device session', async () => {
    const service = new RemoteSessionService(createMockStorageManager() as any);
    const signingKeyPair = generateKeyPairSync('ed25519');
    const encryptionKeyPair = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const signingPublicKey = signingKeyPair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');
    const encryptionPublicKey = encryptionKeyPair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');

    const first = await service.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'device-fingerprint-1',
      deviceLabel: 'iPhone',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey,
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey,
      encryptionKeyAlgorithm: 'ECDH-P256',
    });
    const reused = await service.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'device-fingerprint-1',
      deviceLabel: 'iPhone',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey,
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey,
      encryptionKeyAlgorithm: 'ECDH-P256',
    });

    expect(first.success).toBe(true);
    expect(reused.success).toBe(true);
    expect(reused.session?.sessionId).toBe(first.session?.sessionId);
    expect(reused.serverEncryptionPublicKey).toBe(first.serverEncryptionPublicKey);
  });

  it('does not rotate server encryption keys to repair a corrupt reused session', async () => {
    const service = new RemoteSessionService(createMockStorageManager() as any);
    const signingKeyPair = generateKeyPairSync('ed25519');
    const encryptionKeyPair = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const signingPublicKey = signingKeyPair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');
    const encryptionPublicKey = encryptionKeyPair.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');
    const first = await service.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'device-fingerprint-1',
      deviceLabel: 'iPhone',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey,
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey,
      encryptionKeyAlgorithm: 'ECDH-P256',
    });
    const sessionId = first.session?.sessionId as string;
    const originalServerPublicKey = first.serverEncryptionPublicKey;
    const storedSession = (service as any).sessions.get(sessionId);
    storedSession.encryptionServerPrivateKey = null;

    const repair = await service.repairEncryptionKeys(sessionId);
    const reused = await service.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'device-fingerprint-1',
      deviceLabel: 'iPhone',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey,
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey,
      encryptionKeyAlgorithm: 'ECDH-P256',
    });

    expect(repair).toEqual({ repaired: false, serverPublicKey: originalServerPublicKey });
    expect(storedSession.status).toBe('revoked');
    expect(reused.success).toBe(true);
    expect(reused.session?.sessionId).not.toBe(sessionId);
  });
});
