import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RemoteSessionService, RemoteClientEnrollmentRevokedError } from './remote-session-service';

function memoryStorage() {
  const dir = mkdtempSync(path.join(tmpdir(), 'remote-revoke-all-'));
  const data = new Map<string, unknown>();
  const id = (db: string, key: string) => db + '\u0000' + key;
  return {
    userDataPath: dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    async get<T>(db: string, key: string) { return structuredClone(data.get(id(db, key))) as T | undefined; },
    async put(db: string, key: string, value: unknown) { data.set(id(db, key), structuredClone(value)); },
    async delete(db: string, key: string) { data.delete(id(db, key)); },
    async list(db: string, prefix = '') {
      return [...data.keys()].filter(k => k.startsWith(db + '\u0000' + prefix)).map(k => k.slice(db.length + 1));
    },
    async entries(db: string, prefix = '') {
      return (await this.list(db, prefix)).map(key => [key, structuredClone(data.get(id(db, key)))]);
    },
    async subscribeNamespace() { return () => {}; },
  };
}

function device() {
  const der = (key: { export(o: { format: 'der'; type: 'spki' }): Buffer }) => key.export({ format: 'der', type: 'spki' }).toString('base64');
  return {
    signingPublicKey: der(generateKeyPairSync('ed25519').publicKey),
    encryptionPublicKey: der(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey),
  };
}

async function enroll(service: RemoteSessionService, keys: ReturnType<typeof device>, issuedAt: number) {
  return service.createSessionForEnrolledDevice({
    userEmail: 'owner@example.com', deviceFingerprint: 'fp-' + keys.signingPublicKey.slice(-12),
    deviceLabel: 'Peer computer', signingPublicKey: keys.signingPublicKey, signingKeyAlgorithm: 'Ed25519',
    encryptionPublicKey: keys.encryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256',
  } as never, issuedAt);
}

test('turning Anywhere Access off ends sessions but a peer-issued enrollment restores afterwards', async () => {
  const storage = memoryStorage();
  const service = new RemoteSessionService(storage as never);
  try {
    const keys = device();
    const first = await enroll(service, keys, Date.now() - 60_000);
    assert.equal(first.success, true);

    await service.revokeAllSessions('anywhere_access_disabled');
    const summary = await service.getSummary();
    assert.equal(summary.sessions.filter(s => s.status === 'active').length, 0);

    const again = await enroll(service, keys, Date.now() - 60_000);
    assert.equal(again.success, true, 'the same device key must reconnect as if access had never been off');
    assert.notEqual(again.session?.sessionId, first.session?.sessionId);
  } finally { stop(service); storage.cleanup(); }
});

test('an explicit revoke-all still bans the carried enrollment', async () => {
  const storage = memoryStorage();
  const service = new RemoteSessionService(storage as never);
  try {
    const keys = device();
    assert.equal((await enroll(service, keys, Date.now() - 60_000)).success, true);
    await service.revokeAllSessions();
    await assert.rejects(enroll(service, keys, Date.now() - 60_000), RemoteClientEnrollmentRevokedError);
  } finally { stop(service); storage.cleanup(); }
});

function stop(service: RemoteSessionService) {
  clearInterval((service as unknown as { nonceCleanupTimer?: NodeJS.Timeout }).nonceCleanupTimer);
}
