import { webcrypto } from 'node:crypto';
import type { SessionConversation } from '@aglit-ai/types';
import {
  deleteRecentChatSnapshot,
  persistRecentChatSnapshots,
  readRecentChatSnapshot,
} from './recentChatSnapshotCache';

// Mock only IndexedDB transport. Encryption/decryption use real WebCrypto so the
// tests exercise ciphertext, authenticated identity, expiration and size limits.
const snapshots = new Map<string, any>();
const keys = new Map<string, CryptoKey>();
const database = {
  close: jest.fn(),
  transaction(name: string) {
    let completion: ReturnType<typeof setTimeout>;
    const transaction: any = {};
    const scheduleCompletion = () => {
      clearTimeout(completion);
      completion = setTimeout(() => transaction.oncomplete?.(), 0);
    };
    const table = name === 'keys' ? keys : snapshots;
    const request = (value: () => unknown) => {
      const result: any = {};
      queueMicrotask(() => {
        result.result = value();
        result.onsuccess?.();
        scheduleCompletion();
      });
      return result;
    };
    transaction.objectStore = () => ({
      get: (id: string) => request(() => table.get(id)),
      put: (value: any, id?: string) => {
        table.set(id ?? value.id, value);
        scheduleCompletion();
      },
      delete: (id: string) => {
        table.delete(id);
        scheduleCompletion();
      },
      index: () => ({
        getAll: (account: string) =>
          request(() => [...snapshots.values()].filter(value => value.account === account)),
        openKeyCursor: (range: { lower: [string, number] }) => {
          const entries = [...snapshots.values()]
            .filter(value => value.account === range.lower[0])
            .sort((a, b) => b.updatedAt - a.updatedAt);
          const result: any = {};
          const advance = () =>
            queueMicrotask(() => {
              const entry = entries.shift();
              result.result = entry
                ? { key: [entry.account, entry.updatedAt], primaryKey: entry.id, continue: advance }
                : null;
              result.onsuccess?.();
              scheduleCompletion();
            });
          advance();
          return result;
        },
      }),
    });
    return transaction;
  },
};
beforeAll(() => {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
  Object.defineProperty(globalThis, 'IDBKeyRange', {
    configurable: true,
    value: { bound: (lower: unknown) => ({ lower }) },
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        const request: any = { result: database };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
  });
});
beforeEach(() => {
  snapshots.clear();
  keys.clear();
  localStorage.clear();
});
afterEach(() => {
  delete (window as any).__AGLIT_MOBILE_BRIDGE_READY__;
  delete (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  jest.restoreAllMocks();
});

const identity = {
  account: 'account-a',
  deviceId: 'device-a',
  agentId: 'agent-a',
  sessionId: 'session-a',
};
const conversation = (sessionId = identity.sessionId): SessionConversation => ({
  id: sessionId,
  agentId: identity.agentId,
  agentName: 'Employee',
  title: 'Private title',
  sessionPath: '',
  startTime: new Date(),
  lastActivity: new Date(),
  sessionContext: { deviceId: identity.deviceId },
  messages: [
    { id: 'message', role: 'assistant', content: 'Private transcript', timestamp: new Date() },
  ],
  toolExecutions: [],
  pausedAction: null,
});

it('persists ciphertext with a nonextractable key and restores dates after a browser reload', async () => {
  await persistRecentChatSnapshots(identity.account, [conversation()]);
  expect(keys.get(identity.account)?.extractable).toBe(false);
  const record = [...snapshots.values()][0];
  expect(record).not.toHaveProperty('conversation');
  expect(new TextDecoder().decode(record.ciphertext)).not.toContain('Private transcript');
  const restored = await readRecentChatSnapshot(identity);
  expect(restored?.messages[0].content).toBe('Private transcript');
  expect(restored?.messages[0].timestamp).toBeInstanceOf(Date);
});

it('keeps identical session IDs on different devices and accounts separate', async () => {
  await persistRecentChatSnapshots(identity.account, [conversation()]);
  expect(await readRecentChatSnapshot({ ...identity, deviceId: 'device-b' })).toBeNull();
  expect(await readRecentChatSnapshot({ ...identity, account: 'account-b' })).toBeNull();
  expect(await readRecentChatSnapshot({ ...identity, agentId: 'agent-b' })).toBeNull();
});

it('rejects tampered ciphertext and ciphertext moved to a different chat identity', async () => {
  await persistRecentChatSnapshots(identity.account, [conversation()]);
  const [id, record] = [...snapshots][0];
  const otherId = JSON.stringify([identity.account, identity.deviceId, identity.agentId, 'other']);
  snapshots.set(otherId, { ...record, id: otherId });
  expect(await readRecentChatSnapshot({ ...identity, sessionId: 'other' })).toBeNull();
  new Uint8Array(record.ciphertext)[0] ^= 1;
  snapshots.set(id, record);
  expect(await readRecentChatSnapshot(identity)).toBeNull();
});

it('bounds snapshots, excludes pending approval/full tool data and marks truncated history pageable', async () => {
  const source = conversation();
  source.messages = Array.from({ length: 50 }, (_, index) => ({
    ...source.messages[0],
    id: String(index),
  }));
  source.toolExecutions = [
    { id: 'tool', timestamp: new Date(), fullToolData: { secret: 'Heavy payload' } },
  ] as any;
  source.pausedAction = { id: 'approval' } as any;
  await persistRecentChatSnapshots(identity.account, [source]);
  const restored = await readRecentChatSnapshot(identity);
  expect(restored?.messages).toHaveLength(40);
  expect(restored?.sessionContext.hasOlderMessages).toBe(true);
  expect(restored?.pausedAction).toBeNull();
  expect(restored?.toolExecutions[0]).not.toHaveProperty('fullToolData');
  await persistRecentChatSnapshots(
    identity.account,
    Array.from({ length: 20 }, (_, index) => conversation(`new-${index}`))
  );
  expect(snapshots.size).toBe(16);
});

it('skips oversized snapshots and placeholders, and expires or deletes persisted copies', async () => {
  const large = conversation('large');
  large.messages[0].content = 'x'.repeat(300 * 1024);
  const placeholder = conversation('placeholder');
  placeholder.sessionContext.__aglitPlaceholderSnapshot = true;
  await persistRecentChatSnapshots(identity.account, [large, placeholder, conversation()]);
  expect(snapshots.size).toBe(1);
  const record = [...snapshots.values()][0];
  record.updatedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
  expect(await readRecentChatSnapshot(identity)).toBeNull();
  await deleteRecentChatSnapshot(identity);
  expect(snapshots.size).toBe(0);
});

it('restores encrypted mobile disk history when IndexedDB transactions fail', async () => {
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { privateKeyBase64: btoa('x'.repeat(32)) };
  jest.spyOn(database, 'transaction').mockImplementation(() => {
    throw new Error('WebView database unavailable');
  });
  await persistRecentChatSnapshots(identity.account, [conversation()]);
  expect(localStorage.length).toBe(1);
  const disk = localStorage.getItem(localStorage.key(0)!)!;
  expect(disk).not.toContain('Private transcript');
  expect(disk).not.toContain(btoa('x'.repeat(32)));
  expect((await readRecentChatSnapshot(identity))?.messages[0].content).toBe('Private transcript');
  expect(await readRecentChatSnapshot({ ...identity, account: 'another-account' })).toBeNull();
  expect(await readRecentChatSnapshot({ ...identity, deviceId: 'another-device' })).toBeNull();
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { privateKeyBase64: btoa('y'.repeat(32)) };
  expect(await readRecentChatSnapshot(identity)).toBeNull();
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { privateKeyBase64: btoa('x'.repeat(32)) };
  await deleteRecentChatSnapshot(identity);
  expect(await readRecentChatSnapshot(identity)).toBeNull();
});

it('bounds and authenticates fallback ciphertext and ignores expired/tampered records', async () => {
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { privateKeyBase64: btoa('z'.repeat(32)) };
  jest.spyOn(database, 'transaction').mockImplementation(() => {
    throw new Error('Database unavailable');
  });
  await persistRecentChatSnapshots(
    identity.account,
    Array.from({ length: 8 }, (_, index) => conversation(`s-${index}`))
  );
  const diskKey = localStorage.key(0)!;
  const records = JSON.parse(localStorage.getItem(diskKey)!);
  expect(records).toHaveLength(4);
  const target = { ...identity, sessionId: 's-7' };
  expect((await readRecentChatSnapshot(target))?.id).toBe('s-7');
  const record = records.find((record: any) => record.id === JSON.stringify(Object.values(target)));
  record.updatedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
  localStorage.setItem(diskKey, JSON.stringify(records));
  expect(await readRecentChatSnapshot(target)).toBeNull();
  record.updatedAt = Date.now();
  record.ciphertext = 'A'.repeat(record.ciphertext.length);
  localStorage.setItem(diskKey, JSON.stringify(records));
  expect(await readRecentChatSnapshot(target)).toBeNull();
});

it('keeps primary caching available when the mobile disk fallback hits a storage quota', async () => {
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ = true;
  (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__ = { privateKeyBase64: btoa('x'.repeat(32)) };
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Quota exceeded');
  });
  await persistRecentChatSnapshots(identity.account, [conversation()]);
  expect((await readRecentChatSnapshot(identity))?.messages[0].content).toBe('Private transcript');
  expect(snapshots.size).toBe(1);
});
