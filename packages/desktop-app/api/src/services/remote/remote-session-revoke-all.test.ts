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
    async listLatestGroup(db: string, prefix: string, groupLength: number) {
      const keys = (await this.list(db, prefix)).sort().reverse();
      const group = keys[0]?.slice(0, groupLength);
      return group ? keys.filter(key => key.startsWith(group)) : [];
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

test('account removal preserves a newer same-key grant and retries failed cleanup after persistence', async () => {
  const storage = memoryStorage();
  const service = new RemoteSessionService(storage as never);
  const receiver = new RemoteSessionService(storage as never);
  try {
    const email = 'owner@example.com';
    const keys = device();
    const newerApproval = Date.now() - 30_000;
    const first = await enroll(service, keys, newerApproval);
    assert.ok(first.success && first.session);
    const sessionId = first.session.sessionId;
    let cleanupCalls = 0;
    const cleanupFailure = new Error('stream cleanup failed');
    service.onClientRevoked(summary => {
      const active = summary.sessions.some(session => session.sessionId === sessionId && session.status === 'active');
      cleanupCalls += 1;
      assert.equal(active, cleanupCalls <= 2);
      if (cleanupCalls === 3) throw cleanupFailure;
    });

    assert.equal(await service.revokeAccount(email, newerApproval - 1, 'team_removal:test'), 0);
    assert.equal(await service.revokeAccount(email, newerApproval - 1, 'team_removal:test'), 0);
    assert.equal((await enroll(service, keys, newerApproval)).session?.sessionId, sessionId);

    await assert.rejects(service.revokeAccount(email, newerApproval, 'team_removal:test'), cleanupFailure);
    const blocked = await enroll(receiver, keys, newerApproval);
    assert.equal(blocked.success, false);
    assert.equal(blocked.reason, 'challenge_revoked');
    assert.equal(await service.revokeAccount(email, newerApproval, 'team_removal:test'), 0);
    assert.equal(cleanupCalls, 4);
    assert.equal((await enroll(service, keys, newerApproval + 1)).success, true);
  } finally { stop(service); stop(receiver); storage.cleanup(); }
});

test('an in-flight restore cannot return a session approved before a concurrent removal', async () => {
  const storage = memoryStorage();
  const writeStarted = Promise.withResolvers<void>();
  const resumeWrite = Promise.withResolvers<void>();
  let heldWrite = false;
  const restoringStorage = {
    ...storage,
    async put(database: string, key: string, value: unknown) {
      if (key === 'twoFactorState' && !heldWrite) {
        heldWrite = true;
        writeStarted.resolve();
        await resumeWrite.promise;
      }
      await storage.put(database, key, value);
    },
  };
  const restoring = new RemoteSessionService(restoringStorage as never);
  const removing = new RemoteSessionService(storage as never);
  const email = 'owner@example.com';
  const keys = device();
  const approval = Date.now() - 30_000;
  const pendingRestore = enroll(restoring, keys, approval);
  try {
    await Promise.race([
      writeStarted.promise,
      pendingRestore.then(() => assert.fail('restore returned before saving the session')),
    ]);
    assert.equal(await removing.revokeAccount(email, approval + 1, 'team_removal:test'), 0);
    assert.equal(await removing.revokeAccount(email, approval - 1, 'team_removal:test'), 0);
    resumeWrite.resolve();

    const result = await pendingRestore;
    assert.equal(result.success, false);
    assert.equal(result.reason, 'challenge_revoked');
    assert.equal(result.sessionToken, undefined);
    assert.equal((await enroll(restoring, keys, approval + 2)).success, true);
  } finally {
    resumeWrite.resolve();
    await pendingRestore.catch(() => undefined);
    stop(restoring);
    stop(removing);
    storage.cleanup();
  }
});
