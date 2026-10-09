/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';
import { createHash, diffieHellman, generateKeyPairSync } from 'crypto';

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

describe('RemoteSessionService initialization', () => {
  it('shares a pending storage load across concurrent startup requests and retries failure', async () => {
    let reads = 0;
    let release!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    const storage = {
      get: () => {
        reads++;
        return new Promise((resolve, reject) => {
          release = resolve;
          fail = reject;
        });
      },
      put: async () => {},
    };
    const service = new RemoteSessionService(storage as any);
    const first = service.getServerEncryptionPublicKey('missing');
    const second = service.getServerEncryptionPublicKey('missing');
    expect(reads).toBe(1);
    fail(new Error('storage unavailable'));
    const failures = await Promise.allSettled([first, second]);
    expect(failures.map(result => result.status)).toEqual(['rejected', 'rejected']);
    const retry = service.getServerEncryptionPublicKey('missing');
    expect(reads).toBe(2);
    release(null);
    await expect(retry).resolves.toBeNull();
    await expect(service.getServerEncryptionPublicKey('missing')).resolves.toBeNull();
    expect(reads).toBe(2);
  });

  it('loads stored key material without eager derivation and serves the same encryption key on demand', async () => {
    const storage = createMockStorageManager();
    const original = new RemoteSessionService(storage as any);
    const signing = generateKeyPairSync('ed25519');
    const encryption = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const result = await original.createSessionForAuthenticatedDevice({
      userEmail: 'developers@aglit.ai',
      deviceFingerprint: 'lazy-key-device',
      deviceLabel: 'test',
      userAgent: 'jest',
      ipAddress: '127.0.0.1',
      signingPublicKey: signing.publicKey
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey: encryption.publicKey
        .export({ format: 'der', type: 'spki' })
        .toString('base64'),
      encryptionKeyAlgorithm: 'ECDH-P256',
    });
    const sessionId = result.session!.sessionId;
    const expected = await original.getEncryptionContext(sessionId);
    const restored = new RemoteSessionService(storage as any);
    await expect(restored.getServerEncryptionPublicKey(sessionId)).resolves.toBe(
      result.serverEncryptionPublicKey
    );
    expect((restored as any).encryptionKeyCache.size).toBe(0);
    const actual = await restored.getEncryptionContext(sessionId);
    expect(actual.key.equals(expected.key)).toBe(true);
    expect((await restored.getEncryptionContext(sessionId)).key).toBe(actual.key);

    const migrated = new RemoteSessionService(createMockStorageManager() as any);
    const snapshot = await original.exportActiveRemoteSessionsForCarryOver();
    await expect(migrated.importRemoteSessionsForCarryOver(snapshot)).resolves.toBe(1);
    expect((migrated as any).encryptionKeyCache.size).toBe(0);
    expect((await migrated.getEncryptionContext(sessionId)).key.equals(expected.key)).toBe(true);

    const rotatedServer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    snapshot[0].encryptionServerPrivateKey = rotatedServer.privateKey
      .export({ format: 'der', type: 'pkcs8' })
      .toString('base64');
    snapshot[0].encryptionServerPublicKey = rotatedServer.publicKey
      .export({ format: 'der', type: 'spki' })
      .toString('base64');
    await migrated.importRemoteSessionsForCarryOver(snapshot);
    expect((migrated as any).encryptionKeyCache.size).toBe(0);
    const rotatedExpected = createHash('sha256')
      .update(
        diffieHellman({
          privateKey: encryption.privateKey,
          publicKey: rotatedServer.publicKey,
        })
      )
      .digest();
    expect((await migrated.getEncryptionContext(sessionId)).key.equals(rotatedExpected)).toBe(true);
  });
});

describe('RemoteSessionService peer credential refresh', () => {
  it.each(['email', 'token'] as const)('refreshes peer-rotated credentials through %s validation without granting another email access', async mode => {
    const storage = createMockStorageManager();
    const writer = new RemoteSessionService(storage as any);
    const reader = new RemoteSessionService(storage as any);
    try {
      const signing = generateKeyPairSync('ed25519');
      const encryption = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const context = {
        userEmail: 'developers@aglit.ai', deviceFingerprint: 'peer-refresh-device',
        userAgent: 'jest', ipAddress: '127.0.0.1',
        signingPublicKey: signing.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        signingKeyAlgorithm: 'Ed25519' as const,
        encryptionPublicKey: encryption.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        encryptionKeyAlgorithm: 'ECDH-P256' as const,
      };
      const first = await writer.createSessionForAuthenticatedDevice(context);
      const sessionId = first.session!.sessionId;
      await reader.validateSessionToken({ userEmail: context.userEmail, sessionToken: first.sessionToken! });
      const previousKey = (await reader.getEncryptionContext(sessionId)).key;
      const replacement = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const second = await writer.createSessionForAuthenticatedDevice({ ...context,
        encryptionPublicKey: replacement.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      });
      expect(second.session!.sessionId).toBe(sessionId);
      const validated = mode === 'email'
        ? await reader.validateSessionToken({ userEmail: context.userEmail, sessionToken: second.sessionToken! })
        : await reader.validateSessionTokenByToken({ sessionToken: second.sessionToken! });
      expect(validated.session?.sessionId).toBe(sessionId);
      const actual = (await reader.getEncryptionContext(sessionId)).key;
      expect(actual.equals((await writer.getEncryptionContext(sessionId)).key)).toBe(true);
      expect(actual.equals(previousKey)).toBe(false);
      await expect(reader.validateSessionToken({ userEmail: 'other@aglit.ai', sessionToken: second.sessionToken! }))
        .resolves.toMatchObject({ session: null });
      await writer.revokeSession(context.userEmail, sessionId);
      await reader.validateSessionToken({ userEmail: context.userEmail, sessionToken: 'invalid-token' });
      await expect(reader.validateSessionToken({ userEmail: context.userEmail, sessionToken: second.sessionToken! }))
        .resolves.toMatchObject({ session: null });
    } finally {
      clearInterval((writer as any).nonceCleanupTimer);
      clearInterval((reader as any).nonceCleanupTimer);
    }
  });
});
