import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteSessionService } from './remote-session-service';
import type { FileStorageManager } from '../core/file-storage-manager';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(res => { resolve = res; });
  return { promise, resolve };
}

test('a burst of token rotations persists one snapshot and does not acknowledge unsaved tokens', async context => {
  const started = deferred();
  const saved = deferred();
  const sessions = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [String(index), {
    sessionId: String(index), userEmail: 'test@example.com', status: 'active',
    tokenHash: 'old-token', createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }]));
  const snapshots: Array<{ sessions: typeof sessions }> = [];
  const storage = {
    async get() { return { version: 1, sessions, challenges: {}, deviceKeys: {} }; },
    async put(_namespace: string, _key: string, payload: { sessions: typeof sessions }) {
      snapshots.push(JSON.parse(JSON.stringify(payload)));
      started.resolve();
      await saved.promise;
    },
  };
  const service = new RemoteSessionService(storage as unknown as FileStorageManager);
  context.after(() => clearInterval((service as any).nonceCleanupTimer));
  let completed = 0;
  const rotations = Object.keys(sessions).map(id => service.rotateSessionToken(id).then(token => {
    completed++;
    return token;
  }));
  await started.promise;
  assert.equal(snapshots.length, 1);
  assert.ok(Object.values(snapshots[0].sessions).every(session => session.tokenHash !== 'old-token'));
  assert.equal(completed, 0);
  saved.resolve();
  const tokens = await Promise.all(rotations);
  assert.ok(tokens.every(token => typeof token === 'string' && token.length > 0));
  assert.equal(snapshots.length, 1);
});

test('failed token persistence rejects callers and a later rotation retries the dirty state', async context => {
  let writes = 0;
  const storage = {
    async get() { return { version: 1, sessions: { one: {
      sessionId: 'one', userEmail: 'test@example.com', status: 'active', tokenHash: 'old',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    } }, challenges: {}, deviceKeys: {} }; },
    async put() { writes++; if (writes === 1) throw new Error('database is locked'); },
  };
  const service = new RemoteSessionService(storage as unknown as FileStorageManager);
  context.after(() => clearInterval((service as any).nonceCleanupTimer));
  await assert.rejects(service.rotateSessionToken('one'), /database is locked/);
  assert.equal(typeof await service.rotateSessionToken('one'), 'string');
  assert.equal(writes, 2);
});

test('a revocation arriving during token persistence waits for its trailing durable snapshot', async context => {
  const firstStarted = deferred();
  const firstSaved = deferred();
  const trailingStarted = deferred();
  const trailingSaved = deferred();
  const snapshots: Array<{ sessions: Record<string, { status: string }> }> = [];
  const storage = {
    async get() { return { version: 1, sessions: { one: {
      sessionId: 'one', userEmail: 'test@example.com', status: 'active', tokenHash: 'old',
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
    } }, challenges: {}, deviceKeys: {} }; },
    async put(_namespace: string, _key: string, payload: typeof snapshots[number]) {
      snapshots.push(JSON.parse(JSON.stringify(payload)));
      if (snapshots.length === 1) { firstStarted.resolve(); await firstSaved.promise; }
      else { trailingStarted.resolve(); await trailingSaved.promise; }
    },
  };
  const service = new RemoteSessionService(storage as unknown as FileStorageManager);
  context.after(() => clearInterval((service as any).nonceCleanupTimer));
  let completed = 0;
  const rotate = service.rotateSessionToken('one').then(() => { completed++; });
  await firstStarted.promise;
  const revoke = service.revokeSession('test@example.com', 'one').then(() => { completed++; });
  // Let the revocation enter the service while the first backend write stays blocked.
  await new Promise<void>(resolve => setImmediate(resolve));
  firstSaved.resolve();
  await trailingStarted.promise;
  assert.equal(snapshots[1].sessions.one.status, 'revoked');
  await rotate;
  assert.equal(completed, 1);
  trailingSaved.resolve();
  await Promise.all([rotate, revoke]);
  assert.equal(completed, 2);
  assert.equal(snapshots.length, 2);
});
