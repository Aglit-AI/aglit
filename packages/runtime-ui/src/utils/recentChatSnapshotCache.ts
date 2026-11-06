import type { SessionConversation } from '@aglit-ai/types';
import {
  readMobileHistoryDiskCache,
  writeMobileHistoryDiskCache,
  deleteMobileHistoryDiskCache,
} from './mobileHistoryDiskCache';

const DATABASE = 'aglit-recent-chat-snapshots-v1';
const MAX_ENTRIES = 32;
const MAX_BYTES = 256 * 1024;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type SnapshotIdentity = { account: string; deviceId: string; employeeId: string; sessionId: string };
type EncryptedSnapshot = {
  id: string;
  account: string;
  updatedAt: number;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
};

const identityKey = (identity: SnapshotIdentity) =>
  JSON.stringify([identity.account, identity.deviceId, identity.employeeId, identity.sessionId]);

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const transactionDone = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });

let databasePromise: Promise<IDBDatabase> | null = null;
const openDatabase = (): Promise<IDBDatabase> => {
  if (!databasePromise) {
    databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined' || !globalThis.crypto?.subtle) {
        reject(new Error('Encrypted snapshot storage unavailable'));
        return;
      }
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('keys');
        const snapshots = db.createObjectStore('snapshots', { keyPath: 'id' });
        snapshots.createIndex('account', 'account');
        snapshots.createIndex('accountUpdatedAt', ['account', 'updatedAt']);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          databasePromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        databasePromise = null;
        reject(request.error);
      };
      request.onblocked = () => {
        databasePromise = null;
        reject(new Error('Snapshot storage blocked'));
      };
    });
  }
  return databasePromise;
};

// Generate outside the transaction; choose the winning key in a fresh write transaction.
// This also prevents two tabs from encrypting the same account with different keys.
const accountKey = async (db: IDBDatabase, account: string): Promise<CryptoKey> => {
  const read = db.transaction('keys', 'readonly');
  const existing = await requestResult<CryptoKey | undefined>(
    read.objectStore('keys').get(account)
  );
  if (existing) return existing;
  const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const write = db.transaction('keys', 'readwrite');
  const done = transactionDone(write);
  const keys = write.objectStore('keys');
  const winner = await requestResult<CryptoKey | undefined>(keys.get(account));
  if (!winner) keys.put(generated, account);
  await done;
  return winner ?? generated;
};

/** Durable paint hints only. Every read still needs a fresh server permission check. */
export async function readRecentChatSnapshot(
  identity: SnapshotIdentity
): Promise<SessionConversation | null> {
  try {
    const id = identityKey(identity);
    const disk = await readMobileHistoryDiskCache(identity.account, id);
    const restoredDisk = disk ? restoreSnapshot(disk, identity) : null;
    if (restoredDisk) return restoredDisk;
    const db = await openDatabase();
    const read = db.transaction('snapshots', 'readonly');
    const record = await requestResult<EncryptedSnapshot | undefined>(
      read.objectStore('snapshots').get(id)
    );
    if (
      !record ||
      Date.now() - record.updatedAt > MAX_AGE_MS ||
      record.ciphertext.byteLength > MAX_BYTES + 16
    )
      return null;
    const key = await accountKey(db, identity.account);
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: record.iv as Uint8Array<ArrayBuffer>,
        additionalData: new TextEncoder().encode(id),
      },
      key,
      record.ciphertext
    );
    return restoreSnapshot(JSON.parse(new TextDecoder().decode(bytes)), identity);
  } catch {
    return null;
  }
}

function restoreSnapshot(value: unknown, identity: SnapshotIdentity): SessionConversation | null {
  try {
    const conversation = value as SessionConversation;
    if (
      conversation.id !== identity.sessionId ||
      conversation.employeeId !== identity.employeeId ||
      conversation.sessionContext?.deviceId !== identity.deviceId
    )
      return null;
    conversation.startTime = new Date(conversation.startTime);
    conversation.lastActivity = new Date(conversation.lastActivity);
    conversation.messages = conversation.messages.map(message => ({
      ...message,
      timestamp: new Date(message.timestamp),
    }));
    conversation.toolExecutions = conversation.toolExecutions.map(tool => ({
      ...tool,
      timestamp: new Date(tool.timestamp),
    }));
    return conversation;
  } catch {
    return null;
  }
}

const projectSnapshot = (conversation: SessionConversation): SessionConversation => {
  const { liveStreamSnapshots: _streams, pausedAction: _approval, ...rest } = conversation;
  const messages = (conversation.messages ?? []).slice(-40);
  const tools = (conversation.toolExecutions ?? [])
    .filter(tool => tool.approvalStatus !== 'pending')
    .slice(-16)
    .map(tool => {
      const { fullToolData: _data, ...preview } = tool;
      return preview;
    });
  return {
    ...rest,
    pausedAction: null,
    messages,
    toolExecutions: tools,
    sessionContext: {
      ...conversation.sessionContext,
      nextMessageOffset: messages.length,
      nextToolExecutionOffset: tools.length,
      loadedMessageCount: messages.length,
      loadedToolExecutionCount: tools.length,
      hasOlderMessages: Boolean(
        conversation.sessionContext?.hasOlderMessages ||
        conversation.messages.length > messages.length
      ),
      hasOlderToolExecutions: Boolean(
        conversation.sessionContext?.hasOlderToolExecutions ||
        conversation.toolExecutions.length > tools.length
      ),
    },
  };
};

// Keep a useful recent tail instead of dropping an oversized conversation wholesale.
const boundedSnapshotBytes = (conversation: SessionConversation): Uint8Array | null => {
  let snapshot = projectSnapshot(conversation);
  const encoder = new TextEncoder();
  let bytes = encoder.encode(JSON.stringify(snapshot));
  while (bytes.byteLength > MAX_BYTES) {
    if (snapshot.toolExecutions.length > 0) {
      snapshot = { ...snapshot, toolExecutions: snapshot.toolExecutions.slice(Math.ceil(snapshot.toolExecutions.length / 2)) };
    } else if (snapshot.messages.length > 1) {
      snapshot = { ...snapshot, messages: snapshot.messages.slice(Math.ceil(snapshot.messages.length / 2)) };
    } else {
      return null;
    }
    snapshot = {
      ...snapshot,
      sessionContext: {
        ...snapshot.sessionContext,
        loadedMessageCount: snapshot.messages.length,
        loadedToolExecutionCount: snapshot.toolExecutions.length,
        nextMessageOffset: snapshot.messages.length,
        nextToolExecutionOffset: snapshot.toolExecutions.length,
        hasOlderMessages: Boolean(snapshot.sessionContext?.hasOlderMessages ||
          conversation.messages.length > snapshot.messages.length),
        hasOlderToolExecutions: Boolean(snapshot.sessionContext?.hasOlderToolExecutions ||
          conversation.toolExecutions.length > snapshot.toolExecutions.length),
      },
    };
    bytes = encoder.encode(JSON.stringify(snapshot));
  }
  return bytes;
};

let writeQueue: Promise<void> = Promise.resolve();
const writtenConversations = new WeakMap<SessionConversation, string>();

export function persistRecentChatSnapshots(
  account: string,
  conversations: SessionConversation[]
): Promise<void> {
  // Serialize batches so an older crypto operation cannot overwrite a newer checkpoint.
  const operation = writeQueue.then(async () => {
    const unique = new Map<string, SessionConversation>();
    for (const conversation of conversations) {
      const deviceId = conversation.sessionContext?.deviceId;
      if (
        typeof deviceId !== 'string' ||
        !deviceId ||
        !conversation.employeeId ||
        conversation.sessionContext?.__aglitPlaceholderSnapshot
      )
        continue;
      const id = identityKey({
        account,
        deviceId,
        employeeId: conversation.employeeId,
        sessionId: conversation.id,
      });
      if (writtenConversations.get(conversation) !== account) unique.set(id, conversation);
    }
    if (!unique.size) return;
    const projected = [...unique]
      .sort(([, left], [, right]) =>
        new Date(right.lastActivity).getTime() - new Date(left.lastActivity).getTime())
      .slice(0, MAX_ENTRIES).flatMap(([id, conversation]) => {
      const bytes = boundedSnapshotBytes(conversation);
      return bytes ? [{ id, bytes }] : [];
    });
    // Mirroring is best effort and independent of IndexedDB/key cloning availability.
    await writeMobileHistoryDiskCache(account, projected);
    const db = await openDatabase();
    const key = await accountKey(db, account);
    const records: EncryptedSnapshot[] = [];
    for (const { id, bytes } of projected) {
      if (bytes.byteLength > MAX_BYTES) continue;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) },
        key,
        new Uint8Array(bytes)
      );
      records.push({ id, account, updatedAt: Date.now(), iv, ciphertext });
    }
    const transaction = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(transaction);
    const store = transaction.objectStore('snapshots');
    for (const record of records) store.put(record);
    // Prune indexed keys without hydrating other ciphertext on every token checkpoint.
    await new Promise<void>((resolve, reject) => {
      const cursor = store
        .index('accountUpdatedAt')
        .openKeyCursor(IDBKeyRange.bound([account, 0], [account, Number.MAX_SAFE_INTEGER]), 'prev');
      let count = 0;
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) {
          resolve();
          return;
        }
        const updatedAt = (entry.key as [string, number])[1];
        if (++count > MAX_ENTRIES || Date.now() - updatedAt > MAX_AGE_MS)
          store.delete(entry.primaryKey);
        entry.continue();
      };
    });
    await done;
    for (const record of records) writtenConversations.set(unique.get(record.id)!, account);
  });
  writeQueue = operation.catch(() => {});
  return writeQueue;
}

export function deleteRecentChatSnapshot(identity: SnapshotIdentity): Promise<void> {
  const operation = writeQueue.then(async () => {
    deleteMobileHistoryDiskCache(identity.account, identityKey(identity));
    const db = await openDatabase();
    const transaction = db.transaction('snapshots', 'readwrite');
    const done = transactionDone(transaction);
    transaction.objectStore('snapshots').delete(identityKey(identity));
    await done;
  });
  writeQueue = operation.catch(() => {});
  return writeQueue;
}
