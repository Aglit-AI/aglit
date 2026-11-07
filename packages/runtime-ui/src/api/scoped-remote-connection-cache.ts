import { pinKey } from './verified-device-identity';
import { readBrowserEnrollmentKeys } from '@aglit-ai/public-api-client/browser-device-identity';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import type { PublicApiSecurityBootstrapResult } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { remoteSessionBase64ToBytes } from '@aglit-ai/crypto/remote-session-crypto';

export type ScopedConnection = {
  token: string;
  deviceId: string;
  identityScope: string;
  verifiedIdentityFingerprint: string;
  clientInstanceId: string;
  signingKey: CryptoKey;
  aesKey: Uint8Array;
  cacheMaterial?: { encryptionKey: CryptoKey; serverPublicKey: string };
};
type Record = {
  id: string;
  deviceId: string;
  identityScope: string;
  verifiedIdentityFingerprint: string;
  updatedAt: number;
  clientInstanceId: string;
  signingKey: CryptoKey;
  encryptionKey: CryptoKey;
  serverPublicKey: string;
  iv: Uint8Array;
  token: ArrayBuffer;
};
const MAX_AGE = 5 * 60 * 1000;
const MAX_ENTRIES = 8;
const enabled = () =>
  typeof window !== 'undefined' &&
  (window as any).__AGLIT_MOBILE_BRIDGE_READY__ !== true &&
  !(window as any).ReactNativeWebView &&
  typeof (window as any).__AGLIT_MOBILE_CRYPTO_REQUEST__ !== 'function' &&
  typeof indexedDB !== 'undefined';
let database: Promise<IDBDatabase> | null = null;
const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const done = (t: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
function open(): Promise<IDBDatabase> {
  if (!database)
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('aglit-scoped-connections-v3', 1);
      r.onupgradeneeded = () =>
        r.result
          .createObjectStore('connections', { keyPath: 'id' })
          .createIndex('updatedAt', 'updatedAt');
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        resolve(db);
      };
      r.onerror = () => {
        database = null;
        reject(r.error);
      };
      r.onblocked = () => {
        database = null;
        reject(new Error('Connection storage unavailable'));
      };
    });
  return database;
}
export const connectionCacheId = (account: string, deviceId: string, runtimeSessionId?: string) =>
  JSON.stringify([account, deviceId, runtimeSessionId ?? null]);

export async function deriveScopedConnectionAesKey(
  privateKey: CryptoKey,
  serverKey: string
): Promise<Uint8Array> {
  const publicKey = await crypto.subtle.importKey(
    'spki',
    Uint8Array.from(remoteSessionBase64ToBytes(serverKey)).buffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256
  );
  return new Uint8Array(await crypto.subtle.digest('SHA-256', sharedSecret));
}

async function load(id: string): Promise<ScopedConnection | null> {
  try {
    const db = await open();
    const record = await request<Record | undefined>(
      db.transaction('connections', 'readonly').objectStore('connections').get(id)
    );
    if (
      !record ||
      record.id !== id ||
      localStorage.getItem(pinKey(record.deviceId, record.identityScope)) !== record.verifiedIdentityFingerprint ||
      !/^[0-9a-f]{64}$/.test(record.verifiedIdentityFingerprint) ||
      !Number.isFinite(record.updatedAt) ||
      Date.now() - record.updatedAt > MAX_AGE ||
      record.updatedAt > Date.now() + 1000 ||
      record.signingKey.type !== 'private' ||
      record.signingKey.extractable ||
      record.encryptionKey.type !== 'private' ||
      record.encryptionKey.extractable ||
      !record.signingKey.usages.includes('sign') ||
      !record.encryptionKey.usages.includes('deriveBits') ||
      typeof record.clientInstanceId !== 'string' ||
      !record.clientInstanceId ||
      record.clientInstanceId.length > 256 ||
      typeof record.serverPublicKey !== 'string' ||
      record.serverPublicKey.length > 8192 ||
      record.token.byteLength > 16384
    )
      return null;
    const aesKey = await deriveScopedConnectionAesKey(record.encryptionKey, record.serverPublicKey);
    const key = await crypto.subtle.importKey(
      'raw',
      aesKey as Uint8Array<ArrayBuffer>,
      'AES-GCM',
      false,
      ['decrypt']
    );
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: record.iv as Uint8Array<ArrayBuffer>,
        additionalData: new TextEncoder().encode(id),
      },
      key,
      record.token
    );
    const token = new TextDecoder().decode(bytes);
    if (!token) return null;
    return {
      token,
      deviceId: record.deviceId,
      identityScope: record.identityScope,
      verifiedIdentityFingerprint: record.verifiedIdentityFingerprint,
      clientInstanceId: record.clientInstanceId,
      signingKey: record.signingKey,
      aesKey,
    };
  } catch {
    return null;
  }
}
/** Cached credentials only save a handshake; every request still checks server authorization. */
export async function readScopedConnectionCache(id: string): Promise<ScopedConnection | null> {
  if (!enabled()) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load(id),
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), 100);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let writes = Promise.resolve();
export function persistScopedConnectionCache(id: string, session: ScopedConnection): Promise<void> {
  if (!enabled() || !session.cacheMaterial) return Promise.resolve();
  const material = session.cacheMaterial;
  const operation = writes.then(async () => {
    if (
      session.signingKey.type !== 'private' ||
      session.signingKey.extractable ||
      material.encryptionKey.type !== 'private' ||
      material.encryptionKey.extractable
    )
      return;
    const db = await open();
    const key = await crypto.subtle.importKey(
      'raw',
      session.aesKey as Uint8Array<ArrayBuffer>,
      'AES-GCM',
      false,
      ['encrypt']
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const token = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) },
      key,
      new TextEncoder().encode(session.token)
    );
    const t = db.transaction('connections', 'readwrite');
    const complete = done(t);
    const store = t.objectStore('connections');
    store.put({
      id,
      deviceId: session.deviceId,
      identityScope: session.identityScope,
      verifiedIdentityFingerprint: session.verifiedIdentityFingerprint,
      updatedAt: Date.now(),
      clientInstanceId: session.clientInstanceId,
      signingKey: session.signingKey,
      encryptionKey: material.encryptionKey,
      serverPublicKey: material.serverPublicKey,
      iv,
      token,
    } satisfies Record);
    await new Promise<void>((resolve, reject) => {
      const cursor = store.index('updatedAt').openKeyCursor(null, 'prev');
      let count = 0;
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) {
          resolve();
          return;
        }
        if (++count > MAX_ENTRIES || Date.now() - Number(entry.key) > MAX_AGE)
          store.delete(entry.primaryKey);
        entry.continue();
      };
    });
    await complete;
  });
  writes = operation.catch(() => {});
  return writes;
}
export function deleteScopedConnectionCache(id: string): Promise<void> {
  if (!enabled()) return Promise.resolve();
  const operation = writes.then(async () => {
    const db = await open();
    const t = db.transaction('connections', 'readwrite');
    const complete = done(t);
    t.objectStore('connections').delete(id);
    await complete;
  });
  writes = operation.catch(() => {});
  return writes;
}


/** Reuse only the exact browser channel that the primary bootstrap already verified.
 * No handshake, enrollment, key generation or approval is initiated by previews.
 */
export async function rememberVerifiedBrowserConnection(
  bootstrap: PublicApiSecurityBootstrapResult,
  clientEncryptionPublicKey: string,
  context: { account: string | null; deviceId: string | null; clientInstanceId: string | null; assertCurrent(): void }
): Promise<void> {
  if (!enabled() || isNativeRemoteSessionContext()) return;
  const { account, deviceId, clientInstanceId } = context;
  if (!account || !deviceId || !clientInstanceId || bootstrap.authenticatedEmail !== account ||
      !bootstrap.sessionToken || !bootstrap.sessionId || !bootstrap.serverEncryptionPublicKey ||
      !bootstrap.verifiedIdentityFingerprint) return;
  const identityScope = JSON.stringify([account, deviceId]);
  const transcript = bootstrap.deviceIdentityProof?.transcript;
  if (!transcript || transcript.deviceId !== deviceId || transcript.authenticatedEmail !== account ||
      transcript.sessionId !== bootstrap.sessionId ||
      transcript.serverEncryptionPublicKey !== bootstrap.serverEncryptionPublicKey ||
      transcript.clientEncryptionPublicKey !== clientEncryptionPublicKey ||
      localStorage.getItem(pinKey(deviceId, identityScope)) !== bootstrap.verifiedIdentityFingerprint) return;
  context.assertCurrent();
  const keys = await readBrowserEnrollmentKeys(account, clientInstanceId);
  context.assertCurrent();
  if (!keys || keys.account !== account || keys.clientInstanceId !== clientInstanceId ||
      keys.encryption.publicKeyBase64 !== clientEncryptionPublicKey ||
      keys.signing.publicKeyBase64 !== transcript.clientSigningPublicKey) return;
  const aesKey = await deriveScopedConnectionAesKey(keys.encryption.privateKey, bootstrap.serverEncryptionPublicKey);
  context.assertCurrent();
  await persistScopedConnectionCache(connectionCacheId(account, deviceId), {
    token: bootstrap.sessionToken, deviceId, identityScope,
    verifiedIdentityFingerprint: bootstrap.verifiedIdentityFingerprint,
    clientInstanceId, signingKey: keys.signing.privateKey, aesKey,
    cacheMaterial: { encryptionKey: keys.encryption.privateKey, serverPublicKey: bootstrap.serverEncryptionPublicKey },
  });
}
