import { webcrypto } from 'node:crypto';
import { MessageChannel } from 'node:worker_threads';
import {
  connectionCacheId,
  deriveScopedConnectionAesKey,
  readScopedConnectionCache,
  persistScopedConnectionCache,
  deleteScopedConnectionCache,
  type ScopedConnection,
} from './scoped-remote-connection-cache';

const stored = new Map<string, any>();
const db = {
  close: jest.fn(),
  transaction() {
    const t: any = {};
    let completion: ReturnType<typeof setTimeout>;
    const complete = () => {
      clearTimeout(completion);
      completion = setTimeout(() => t.oncomplete?.(), 0);
    };
    t.objectStore = () => ({
      get: (id: string) => {
        const r: any = {};
        queueMicrotask(() => {
          r.result = stored.get(id);
          r.onsuccess?.();
        });
        return r;
      },
      put: (record: any) => {
        stored.set(record.id, record);
        complete();
      },
      delete: (id: string) => {
        stored.delete(id);
        complete();
      },
      index: () => ({
        openKeyCursor: () => {
          const entries = [...stored.values()].sort((a, b) => b.updatedAt - a.updatedAt);
          const r: any = {};
          const advance = () =>
            queueMicrotask(() => {
              const entry = entries.shift();
              r.result = entry
                ? { key: entry.updatedAt, primaryKey: entry.id, continue: advance }
                : null;
              r.onsuccess?.();
              complete();
            });
          advance();
          return r;
        },
      }),
    });
    return t;
  },
};
let session: ScopedConnection;
const id = connectionCacheId('account-a', 'employee-a');
beforeAll(async () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        const r: any = { result: db };
        queueMicrotask(() => r.onsuccess?.());
        return r;
      },
    },
  });
  const signing = (await crypto.subtle.generateKey({ name: 'Ed25519' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const client = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const server = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const serverPublicKey = Buffer.from(
    await crypto.subtle.exportKey('spki', server.publicKey)
  ).toString('base64');
  session = {
    token: 'private-connection-token',
    clientInstanceId: 'independent-client',
    signingKey: signing.privateKey,
    aesKey: await deriveScopedConnectionAesKey(client.privateKey, serverPublicKey),
    cacheMaterial: { encryptionKey: client.privateKey, serverPublicKey },
  };
});
beforeEach(() => {
  stored.clear();
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
});
afterEach(() => {
  delete (window as any).__AGLIT_MOBILE_BRIDGE_READY__;
  jest.restoreAllMocks();
});

it('restores the connection with nonextractable keys and an encrypted token after a document restart', async () => {
  await persistScopedConnectionCache(id, session);
  const record = await new Promise<any>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.once('message', value => {
      port1.close();
      port2.close();
      resolve(value);
    });
    port2.postMessage(stored.get(id));
  });
  stored.set(id, record);
  expect(record.signingKey.extractable).toBe(false);
  expect(record.encryptionKey.extractable).toBe(false);
  expect(new TextDecoder().decode(record.token)).not.toContain(session.token);
  expect(record).not.toHaveProperty('aesKey');
  const restored = await readScopedConnectionCache(id);
  expect(restored?.token).toBe(session.token);
  expect(restored?.aesKey).toEqual(session.aesKey);
  const signature = await crypto.subtle.sign(
    'Ed25519',
    restored!.signingKey,
    new TextEncoder().encode('fresh-body-and-nonce')
  );
  expect(signature.byteLength).toBe(64);
});
it('isolates account/device/runtime identity and rejects a copied or modified token', async () => {
  await persistScopedConnectionCache(id, session);
  for (const otherId of [
    connectionCacheId('account-b', 'employee-a'),
    connectionCacheId('account-a', 'employee-b'),
    connectionCacheId('account-a', 'employee-a', 'retained-chat'),
  ]) {
    expect(await readScopedConnectionCache(otherId)).toBeNull();
    stored.set(otherId, { ...stored.get(id), id: otherId });
    expect(await readScopedConnectionCache(otherId)).toBeNull();
  }
  new Uint8Array(stored.get(id).token)[0] ^= 1;
  expect(await readScopedConnectionCache(id)).toBeNull();
});
it('bounds retained credentials and expires or deletes a cached connection', async () => {
  for (let i = 0; i < 12; i++)
    await persistScopedConnectionCache(connectionCacheId('account-a', `employee-${i}`), session);
  expect(stored.size).toBe(8);
  const [firstId, record] = [...stored][0];
  record.updatedAt = Date.now() - 6 * 60 * 1000;
  expect(await readScopedConnectionCache(firstId)).toBeNull();
  await deleteScopedConnectionCache(firstId);
  expect(stored.has(firstId)).toBe(false);
});
it('falls back to normal authentication when mobile storage is unavailable', async () => {
  delete (window as any).__AGLIT_MOBILE_BRIDGE_READY__;
  await persistScopedConnectionCache(id, session);
  expect(stored.size).toBe(0);
  expect(await readScopedConnectionCache(id)).toBeNull();
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
  jest.spyOn(db, 'transaction').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await persistScopedConnectionCache(id, session);
  expect(await readScopedConnectionCache(id)).toBeNull();
});
