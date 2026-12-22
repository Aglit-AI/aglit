import { base64ToArrayBuffer } from './remote-base64';
import { commitKeyStorageTransaction, KeyStorageCommitError } from './key-storage-transaction';
import { isNativeCryptoContext, requireBrowserKeyGeneration } from './browser-native-context';
import {
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
  type RemoteSessionEncryptedPayloadEnvelope,
} from './remote-session-crypto';

type EncryptionKeyAlgorithm = 'ECDH-P256';

type NativeCryptoRequest = {
  operation: 'encrypt' | 'decrypt' | 'encryptBinary' | 'decryptBinary' | 'isReady' |
    'getKeyHandle' | 'getKeyInfo' | 'getServerPublicKey';
  payload?: unknown; envelope?: EncryptedPayloadEnvelope; dataBase64?: string; keyHandle?: string;
};
const nativeCrypto = (): ((request: NativeCryptoRequest) => Promise<any>) | null => {
  if (typeof window === 'undefined') return null;
  const bridge = (window as any).__AGLIT_MOBILE_CRYPTO_REQUEST__;
  if (typeof bridge === 'function') return bridge;
  if (isNativeCryptoContext()) {
    throw Object.assign(new Error('Native encryption bridge is unavailable'), { code: 'no_encryption_key' });
  }
  return null;
};


const DB_NAME = 'aglit-request-encryption';
const STORE_NAME = 'encryption-keys';
const DB_VERSION = 2; // Bumped for device-based key storage
const DEFAULT_ALGORITHM: EncryptionKeyAlgorithm = 'ECDH-P256';
const AES_GCM_NONCE_LENGTH = 12;
const DEVICE_KEY = 'device'; // Single fixed key for the one device entry
const INDEXED_DB_OPEN_TIMEOUT_MS = 5000;

export type RemoteSessionEncryptionRuntimeContext = {
  getStorageKey?: () => string | null | undefined;
};

let runtimeContext: RemoteSessionEncryptionRuntimeContext = {};

export function configureRemoteSessionEncryptionRuntimeContext(
  context: RemoteSessionEncryptionRuntimeContext
): void {
  runtimeContext = {
    ...runtimeContext,
    ...context,
  };
  clearDerivedKeyCache();
}

const normalizeStorageKeyPart = (value: string): string =>
  value.trim() ? `scope-v2:${encodeURIComponent(value.trim())}` : '';

const getStorageKey = (): string => {
  const configured = runtimeContext.getStorageKey?.();
  const normalized = typeof configured === 'string' ? normalizeStorageKeyPart(configured) : '';
  return normalized.length > 0 ? normalized : DEVICE_KEY;
};

interface StoredEncryptionEntry {
  key: string; // Always 'device'
  userEmail: string;
  privateKey: CryptoKey;
  publicKeyBase64: string;
  serverPublicKeyBase64?: string | null;
  verifiedIdentity?: true;
  algorithm: EncryptionKeyAlgorithm;
  createdAt: string;
}

let cachedDb: IDBDatabase | null = null;
let cachedDeviceKey: CryptoKey | null = null; // Cache the derived AES key
let cachedRawDeviceKey: Uint8Array | null = null;
let cachedStorageKey: string | null = null;
let derivedKeyCacheGeneration = 0;
let derivedKeyInflight: {
  storageKey: string;
  generation: number;
  promise: Promise<CryptoKey>;
} | null = null;
let credentialUpdatePromise: Promise<void> | null = null;
let mobileBridgeCacheInvalidationInstalled = false;
const volatileEncryptionEntries = new Map<string, StoredEncryptionEntry>();

/**
 * Clear the cached derived AES key without deleting the stored keypair.
 * This forces the key to be re-derived on next encryption/decryption.
 * Useful when the server's public key may have changed.
 */
export function clearDerivedKeyCache(): void {
  derivedKeyCacheGeneration += 1;
  cachedDeviceKey = null;
  cachedRawDeviceKey = null;
  cachedStorageKey = null;
  derivedKeyInflight = null;
}

const clearDerivedKeyCacheIfStorageKeyChanged = (storageKey: string): void => {
  if (cachedStorageKey !== null && cachedStorageKey !== storageKey) {
    clearDerivedKeyCache();
  }
};

function installMobileBridgeCacheInvalidation(): void {
  if (
    mobileBridgeCacheInvalidationInstalled ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return;
  }
  mobileBridgeCacheInvalidationInstalled = true;
  window.addEventListener('aglitMobileBridgeRuntimeUpdated', () => {
    clearDerivedKeyCache();
  });
}

async function openDatabase(): Promise<IDBDatabase> {
  if (cachedDb) {
    return cachedDb;
  }

  return await new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      callback();
    };
    const timeoutId = window.setTimeout(() => {
      settle(() =>
        reject(
          new Error(`Timed out opening encryption key DB after ${INDEXED_DB_OPEN_TIMEOUT_MS}ms`)
        )
      );
    }, INDEXED_DB_OPEN_TIMEOUT_MS);

    request.onerror = () => {
      settle(() =>
        reject(new Error(`Failed to open encryption key DB: ${request.error?.message}`))
      );
    };

    request.onblocked = () => {
      settle(() => reject(new Error('Opening encryption key DB was blocked by another tab')));
    };

    request.onupgradeneeded = event => {
      const db = (event.target as IDBOpenDBRequest).result;
      // Delete old store and create new one with 'key' as keyPath
      if (db.objectStoreNames.contains(STORE_NAME)) {
        db.deleteObjectStore(STORE_NAME);
      }
      db.createObjectStore(STORE_NAME, { keyPath: 'key' });
    };

    request.onsuccess = () => {
      settle(() => {
        cachedDb = request.result;
        cachedDb.onclose = () => {
          cachedDb = null;
        };
        cachedDb.onversionchange = () => {
          cachedDb?.close();
          cachedDb = null;
        };
        resolve(request.result);
      });
    };
  });
}

export async function generateEncryptionKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKeyBase64: string;
}> {
  requireBrowserKeyGeneration();
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    false,
    ['deriveKey', 'deriveBits']
  )) as CryptoKeyPair;

  const publicKeyBuffer = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

  return {
    privateKey: keyPair.privateKey,
    publicKeyBase64,
  };
}

/**
 * Load the stored device encryption keypair without rotating it.
 */
export async function getStoredEncryptionKeyPair(): Promise<{
  privateKey: CryptoKey | null;
  publicKeyBase64: string;
} | null> {
  const bridge = nativeCrypto();
  if (bridge) {
    const info = await bridge({ operation: 'getKeyInfo' });
    if (!info?.publicKeyBase64) throw Object.assign(new Error('Native encryption identity unavailable'), { code: 'no_encryption_key' });
    return { privateKey: null, publicKeyBase64: info.publicKeyBase64 };
  }
  // Mobile's secure vault owns the client identity. Auth bootstrap must use
  // that same keypair as encrypt/decrypt, rather than an unrelated IndexedDB
  // key which would register a different public key with the server.
  const entry = await getDeviceEntry();
  if (!entry?.privateKey || !entry.publicKeyBase64) {
    return null;
  }
  return {
    privateKey: entry.privateKey,
    publicKeyBase64: entry.publicKeyBase64,
  };
}

/**
 * Store the device encryption keypair. Only one keypair per device.
 */
export async function storeEncryptionKeyPair(
  userEmail: string,
  privateKey: CryptoKey | null,
  publicKeyBase64: string,
  options: { serverPublicKeyBase64?: string | null; verifiedIdentity?: boolean } = {}
): Promise<void> {
  if (nativeCrypto()) return;
  if (!privateKey) throw new Error('Browser encryption private key required');
  const storageKey = getStorageKey();
  const entry: StoredEncryptionEntry = {
    key: storageKey,
    userEmail,
    privateKey,
    publicKeyBase64,
    serverPublicKeyBase64: options.verifiedIdentity ? options.serverPublicKeyBase64 ?? null : null,
    verifiedIdentity: options.verifiedIdentity ? true : undefined,
    algorithm: DEFAULT_ALGORITHM,
    createdAt: new Date().toISOString(),
  };
  try {
    const db = await openDatabase();
    await commitKeyStorageTransaction(db, STORE_NAME, store => { store.put(entry); });
  } catch (error) {
    if (error instanceof KeyStorageCommitError) throw error;
    console.warn(
      '[requestEncryption] IndexedDB encryption key storage failed; using in-memory key for this page session:',
      error
    );
  }
  clearDerivedKeyCache();
  volatileEncryptionEntries.set(storageKey, entry);
}

/**
 * Set the server's public key for ECDH key exchange.
 */
export async function setServerEncryptionPublicKey(serverPublicKeyBase64: string, options?: { verifiedIdentity?: boolean }): Promise<void> {
  const bridge = nativeCrypto();
  if (bridge) {
    const trusted = await bridge({ operation: 'getServerPublicKey' });
    if (trusted !== serverPublicKeyBase64) throw new Error('Unverified remote device key change');
    return;
  }
  const storageKey = getStorageKey();
  const current = await getDeviceEntry();
  if (getStorageKey() !== storageKey) throw new Error('Remote encryption scope changed');
  if (!options?.verifiedIdentity &&
      (!current?.verifiedIdentity || current.serverPublicKeyBase64 !== serverPublicKeyBase64)) {
    throw new Error('Verified device identity required before accepting remote encryption key');
  }
  const volatileEntry = volatileEncryptionEntries.get(storageKey);
  const publishServerKey = () => {
    clearDerivedKeyCache();
    if (volatileEntry) volatileEncryptionEntries.set(storageKey, {
      ...volatileEntry, serverPublicKeyBase64, verifiedIdentity: true,
    });
  };

  try {
    const db = await openDatabase();
    await commitKeyStorageTransaction(db, STORE_NAME, store => {
      const getRequest = store.get(storageKey);
      getRequest.onsuccess = () => {
        const entry = getRequest.result as StoredEncryptionEntry | undefined;
        if (!entry) {
          // Abort rather than acknowledge a server key that was never saved.
          getRequest.transaction!.abort();
          return;
        }
        store.put({ ...entry, serverPublicKeyBase64, verifiedIdentity: true });
      };
    });
    publishServerKey();
  } catch (error) {
    if (error instanceof KeyStorageCommitError) throw error;
    if (volatileEntry) {
      console.warn(
        '[requestEncryption] IndexedDB server encryption key update failed; using in-memory key for this page session:',
        error
      );
      publishServerKey();
      return;
    }
    throw error;
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function ensureArrayBuffer(view: Uint8Array<ArrayBufferLike>): ArrayBuffer {
  if (
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength &&
    view.buffer instanceof ArrayBuffer
  ) {
    return view.buffer;
  }
  const buffer = new ArrayBuffer(view.byteLength);
  new Uint8Array(buffer).set(view);
  return buffer;
}

async function getDeviceEntry(): Promise<StoredEncryptionEntry | null> {
  const storageKey = getStorageKey();
  try {
    const db = await openDatabase();
    const entry = await new Promise<StoredEncryptionEntry | undefined>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(storageKey);
      request.onerror = () => reject(request.error ?? new Error('Failed to read encryption key'));
      request.onsuccess = () => resolve(request.result);
    });
    return entry ?? volatileEncryptionEntries.get(storageKey) ?? null;
  } catch (error) {
    const volatileEntry = volatileEncryptionEntries.get(storageKey) ?? null;
    if (volatileEntry) {
      console.warn(
        '[requestEncryption] IndexedDB encryption key read failed; using in-memory key for this page session:',
        error
      );
      return volatileEntry;
    }
    throw error;
  }
}

/**
 * Get the derived AES key for encryption/decryption.
 * Uses cached key if available, otherwise derives from ECDH.
 */
const cacheDerivedAesKey = (
  storageKey: string,
  generation: number,
  aesKey: CryptoKey,
  rawKey: Uint8Array
): void => {
  if (generation !== derivedKeyCacheGeneration || storageKey !== getStorageKey()) {
    return;
  }
  cachedDeviceKey = aesKey;
  cachedRawDeviceKey = rawKey;
  cachedStorageKey = storageKey;
};

async function deriveAesKey(storageKey: string, generation: number): Promise<CryptoKey> {
  const entry = await getDeviceEntry();
  if (!entry?.privateKey || !entry.serverPublicKeyBase64 || !entry.verifiedIdentity) {
    throw new Error('Encryption key material missing - complete 2FA setup');
  }

  // Log key prefixes for debugging E2E encryption mismatches
  const serverPublicKey = await crypto.subtle.importKey(
    'spki',
    base64ToArrayBuffer(entry.serverPublicKeyBase64),
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    false,
    []
  );

  const sharedSecret = await crypto.subtle.deriveBits(
    {
      name: 'ECDH',
      public: serverPublicKey,
    },
    entry.privateKey,
    256
  );

  // Hash the shared secret with SHA-256 to derive the AES key
  // This matches the server, mobile, and web-app implementations
  const hashedSecret = await crypto.subtle.digest('SHA-256', sharedSecret);
  const rawAesKey = new Uint8Array(hashedSecret);
  const aesKey = await crypto.subtle.importKey('raw', hashedSecret, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);



  cacheDerivedAesKey(storageKey, generation, aesKey, rawAesKey);
  return aesKey;
}

async function getDerivedAesKey(): Promise<CryptoKey> {
  installMobileBridgeCacheInvalidation();
  const storageKey = getStorageKey();
  clearDerivedKeyCacheIfStorageKeyChanged(storageKey);
  if (cachedDeviceKey) {
    return cachedDeviceKey;
  }

  const generation = derivedKeyCacheGeneration;
  const activeDerivation = derivedKeyInflight;
  if (
    activeDerivation &&
    activeDerivation.storageKey === storageKey &&
    activeDerivation.generation === generation
  ) {
    return activeDerivation.promise;
  }

  const promise = deriveAesKey(storageKey, generation);
  derivedKeyInflight = { storageKey, generation, promise };
  try {
    return await promise;
  } finally {
    if (derivedKeyInflight?.promise === promise) {
      derivedKeyInflight = null;
    }
  }
}

export type EncryptedPayloadEnvelope = RemoteSessionEncryptedPayloadEnvelope;

async function getDerivedAesKeyBytes(): Promise<Uint8Array> {
  await getDerivedAesKey();
  if (!cachedRawDeviceKey) {
    throw new Error('Encryption key material missing - complete 2FA setup');
  }
  return cachedRawDeviceKey;
}

export async function getDerivedAesKeyBase64(): Promise<string> {
  const bridge = nativeCrypto();
  if (bridge) {
    const handle = await bridge({ operation: 'getKeyHandle' });
    if (typeof handle !== 'string' || !handle.startsWith('native:')) throw new Error('Invalid native key handle');
    return handle;
  }
  return remoteSessionBytesToBase64(await getDerivedAesKeyBytes());
}

export async function tryGetDerivedAesKeyBase64(): Promise<string | null> {
  try {
    return await getDerivedAesKeyBase64();
  } catch {
    return null;
  }
}

/**
 * Encrypt a payload using the device's encryption key.
 */
export async function encryptPayload(payload: unknown): Promise<EncryptedPayloadEnvelope> {
  const bridge = nativeCrypto();
  if (bridge) return bridge({ operation: 'encrypt', payload });
  return encryptRemoteSessionPayload(payload, await getDerivedAesKeyBytes(), length =>
    crypto.getRandomValues(new Uint8Array(length))
  );
}

const blobToBase64 = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const url = String(reader.result);
    resolve(url.slice(url.indexOf(',') + 1));
  };
  reader.onerror = () => reject(reader.error ?? new Error('Could not encode encrypted content'));
  reader.readAsDataURL(blob);
});

/**
 * Encrypt a large body here with a one-time key, then have the session key encrypt only
 * that key. Web Crypto works off the JavaScript thread and nothing large crosses the
 * phone bridge. The session key stays native: this page only knows the key for bytes it
 * already holds. Use it only for a computer that reports `sealedRequestContent`.
 */
export async function encryptPayloadWithSealedContent(
  payloadJson: string
): Promise<EncryptedPayloadEnvelope & { content: string }> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_LENGTH));
  try {
    const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
    const content = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce }, key, new TextEncoder().encode(payloadJson)
    );
    const envelope = await encryptPayload({
      _aglitSealedContent: 1,
      key: remoteSessionBytesToBase64(rawKey),
      nonce: remoteSessionBytesToBase64(nonce),
    });
    return { ...envelope, content: await blobToBase64(new Blob([content])) };
  } finally {
    rawKey.fill(0);
  }
}

async function decryptBrowserPayload(
  aesKey: CryptoKey,
  envelope: EncryptedPayloadEnvelope
): Promise<unknown> {
  // Web Crypto runs AES-GCM outside the JavaScript thread. The response format
  // and its authentication tag are the same as in the device-side codec.
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToArrayBuffer(envelope.nonce) },
    aesKey,
    base64ToArrayBuffer(envelope.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

// Native decrypts a large reply from an older computer slowly and gives each request a time
// limit. Post such replies one at a time, so photos that arrive together do not all run out
// of time. A much smaller one does not wait: native finishes the shortest first.
const LARGE_REPLY_CHARS = 64 * 1024;
const largeRepliesPosted: number[] = [];
const largeRepliesWaiting: Array<{ size: number; post: () => void }> = [];

function postLargeReplies(): void {
  largeRepliesWaiting.sort((a, b) => a.size - b.size);
  while (largeRepliesWaiting.length > 0 &&
      largeRepliesPosted.every(size => largeRepliesWaiting[0].size * 2 <= size)) {
    const next = largeRepliesWaiting.shift()!;
    largeRepliesPosted.push(next.size);
    next.post();
  }
}

const nativeSessionScope = (): string => {
  const page = window as any;
  return JSON.stringify([page.__AGLIT_NATIVE_SESSION_SCOPE__, page.__AGLIT_REMOTE_DEVICE_ID__,
    page.__AGLIT_REMOTE_SESSION_ID__ || page.__AGLIT_RESTORED_REMOTE_SESSION_ID__]);
};

async function openWithNative(
  openWithSessionKey: (envelope: EncryptedPayloadEnvelope) => Promise<any>,
  envelope: EncryptedPayloadEnvelope
): Promise<any> {
  const size = envelope.ciphertext.length;
  if (size < LARGE_REPLY_CHARS) return openWithSessionKey(envelope);
  const scope = nativeSessionScope();
  await new Promise<void>(post => {
    largeRepliesWaiting.push({ size, post });
    postLargeReplies();
  });
  try {
    // The bridge adds the current computer to the request, so do not send another one's reply.
    if (nativeSessionScope() !== scope) throw new Error('Remote encryption scope changed');
    return await openWithSessionKey(envelope);
  } finally {
    largeRepliesPosted.splice(largeRepliesPosted.indexOf(size), 1);
    postLargeReplies();
  }
}

/**
 * Open a reply in the phone app. A large one carries `content`, encrypted with a one-time
 * key that is inside the envelope: native opens only that key, and Web Crypto opens the
 * content here. The page learns a key only for bytes it is about to read anyway.
 */
async function openNativeReply(
  openWithSessionKey: (envelope: EncryptedPayloadEnvelope) => Promise<any>,
  reply: EncryptedPayloadEnvelope & { content?: unknown }
): Promise<any> {
  const { content, ...envelope } = reply;
  const opened = await openWithNative(openWithSessionKey, envelope);
  const sealed = opened?._aglitSealedReply === 1;
  if (!sealed && content === undefined) return opened;
  if (!sealed || typeof content !== 'string' ||
      typeof opened.key !== 'string' || typeof opened.nonce !== 'string') {
    throw new Error('Sealed reply is incomplete');
  }
  const key = await crypto.subtle.importKey(
    'raw', base64ToArrayBuffer(opened.key), 'AES-GCM', false, ['decrypt']
  );
  return decryptBrowserPayload(key, { ...envelope, nonce: opened.nonce, ciphertext: content });
}

/**
 * Decrypt a payload using the device's encryption key.
 */
export async function decryptPayload(envelope: EncryptedPayloadEnvelope): Promise<any> {
  const bridge = nativeCrypto();
  if (bridge) return openNativeReply(value => bridge({ operation: 'decrypt', envelope: value }), envelope);
  return decryptBrowserPayload(await getDerivedAesKey(), envelope);
}

/** Capture one session generation. Adapters must not look up mutable current keys per frame. */
export async function captureRemoteSessionCrypto(): Promise<{
  encrypt: (payload: unknown) => Promise<EncryptedPayloadEnvelope>;
  decrypt: (envelope: EncryptedPayloadEnvelope) => Promise<unknown>;
}> {
  const storageKey = getStorageKey();
  const bridge = nativeCrypto();
  if (bridge) {
    const keyHandle = await bridge({ operation: 'getKeyHandle' });
    if (typeof keyHandle !== 'string' || !keyHandle.startsWith('native:') || getStorageKey() !== storageKey) {
      throw new Error('Native session key snapshot unavailable');
    }
    return {
      encrypt: payload => bridge({ operation: 'encrypt', payload, keyHandle }),
      decrypt: envelope => openNativeReply(
        value => bridge({ operation: 'decrypt', envelope: value, keyHandle }), envelope),
    };
  }
  const key = Uint8Array.from(await getDerivedAesKeyBytes());
  const decryptKey = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  if (getStorageKey() !== storageKey) throw new Error('Remote encryption scope changed');
  return {
    encrypt: async payload => encryptRemoteSessionPayload(payload, key, n => crypto.getRandomValues(new Uint8Array(n))),
    decrypt: envelope => decryptBrowserPayload(decryptKey, envelope),
  };
}

/**
 * Decrypt a payload using a captured AES key snapshot. This is for long-lived
 * requests and SSE streams whose response was encrypted with the key active
 * when the request opened, even if browser storage changes later.
 */
export async function decryptPayloadWithAesKeyBase64(
  envelope: EncryptedPayloadEnvelope,
  aesKeyBase64?: string | null
): Promise<any> {
  const normalizedKey = typeof aesKeyBase64 === 'string' ? aesKeyBase64.trim() : '';
  if (normalizedKey.startsWith('native:')) {
    const bridge = nativeCrypto();
    if (!bridge) throw new Error('Native key handle cannot be used outside its vault');
    return openNativeReply(
      value => bridge({ operation: 'decrypt', envelope: value, keyHandle: normalizedKey }), envelope);
  }
  if (!normalizedKey) {
    return decryptPayload(envelope);
  }

  const key = await crypto.subtle.importKey(
    'raw', base64ToArrayBuffer(normalizedKey), 'AES-GCM', false, ['decrypt']
  );
  return decryptBrowserPayload(key, envelope);
}

export function isEncryptedEnvelope(payload: unknown): payload is EncryptedPayloadEnvelope {
  return isRemoteSessionEncryptedPayload(payload);
}

/**
 * Encrypt binary data for WebSocket transmission.
 * Returns: [12-byte nonce][ciphertext] as ArrayBuffer
 * This format is more efficient than base64 for binary audio data.
 */
export async function encryptBinary(data: ArrayBuffer): Promise<ArrayBuffer> {
  const bridge = nativeCrypto();
  if (bridge) return ensureArrayBuffer(remoteSessionBase64ToBytes(await bridge({
    operation: 'encryptBinary', dataBase64: remoteSessionBytesToBase64(data),
  })));
  const key = await getDerivedAesKey();
  const nonce = crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_LENGTH));

  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data);

  // Combine nonce + ciphertext into single buffer
  const result = new Uint8Array(AES_GCM_NONCE_LENGTH + ciphertext.byteLength);
  result.set(nonce, 0);
  result.set(new Uint8Array(ciphertext), AES_GCM_NONCE_LENGTH);

  return result.buffer;
}

/**
 * Decrypt binary data from WebSocket.
 * Expects: [12-byte nonce][ciphertext] as ArrayBuffer
 */
export async function decryptBinary(encryptedData: ArrayBuffer): Promise<ArrayBuffer> {
  const bridge = nativeCrypto();
  if (bridge) return ensureArrayBuffer(remoteSessionBase64ToBytes(await bridge({
    operation: 'decryptBinary', dataBase64: remoteSessionBytesToBase64(encryptedData),
  })));
  if (encryptedData.byteLength < AES_GCM_NONCE_LENGTH + 1) {
    throw new Error('Encrypted data too short');
  }

  const key = await getDerivedAesKey();
  const dataView = new Uint8Array(encryptedData);

  const nonce = dataView.slice(0, AES_GCM_NONCE_LENGTH);
  const ciphertext = dataView.slice(AES_GCM_NONCE_LENGTH);

  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext);

  return plaintext;
}

/**
 * Check if E2E encryption is available (keys are set up).
 */
export async function isE2EEncryptionReady(): Promise<boolean> {
  try {
    const bridge = nativeCrypto();
    if (bridge) return await bridge({ operation: 'isReady' }) === true;
    await getDerivedAesKey();
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if the device has an encryption key.
 */
export async function hasEncryptionKey(): Promise<boolean> {
  try {
    const bridge = nativeCrypto();
    if (bridge) return await bridge({ operation: 'isReady' }) === true;
    const entry = await getDeviceEntry();
    return (
      !!entry?.privateKey &&
      entry.verifiedIdentity === true &&
      typeof entry.serverPublicKeyBase64 === 'string' &&
      entry.serverPublicKeyBase64.trim().length > 0
    );
  } catch {
    return false;
  }
}

/**
 * Get encryption key info for the device.
 */
export async function getEncryptionKeyInfo(): Promise<{
  publicKeyBase64: string;
  createdAt: string;
  hasServerKey: boolean;
} | null> {
  const bridge = nativeCrypto();
  if (bridge) {
    const info = await bridge({ operation: 'getKeyInfo' });
    return info ? { ...info, createdAt: new Date().toISOString(), hasServerKey: await bridge({ operation: 'isReady' }) === true } : null;
  }
  const entry = await getDeviceEntry();
  if (!entry) {
    return null;
  }
  return {
    publicKeyBase64: entry.publicKeyBase64,
    createdAt: entry.createdAt,
    hasServerKey:
      entry.verifiedIdentity === true &&
      typeof entry.serverPublicKeyBase64 === 'string' &&
      entry.serverPublicKeyBase64.trim().length > 0,
  };
}

export async function waitForRemoteSessionCredentialUpdate(): Promise<void> {
  const current = credentialUpdatePromise;
  if (!current) {
    return;
  }
  await current.catch(() => {
    // The updater reports its own failure. Waiters continue so the request
    // path can surface the current auth state.
  });
}

export async function runRemoteSessionCredentialUpdate<T>(operation: () => Promise<T>): Promise<T> {
  const previous = credentialUpdatePromise;
  let releaseCurrent: () => void = () => {};
  const current = new Promise<void>(resolve => {
    releaseCurrent = resolve;
  });
  credentialUpdatePromise = current;

  try {
    if (previous) {
      await previous.catch(() => {});
    }
    return await operation();
  } finally {
    releaseCurrent();
    if (credentialUpdatePromise === current) {
      credentialUpdatePromise = null;
    }
  }
}

/**
 * Clear the device encryption key.
 */
export async function clearEncryptionKey(): Promise<void> {
  const storageKey = getStorageKey();
  clearDerivedKeyCache();
  volatileEncryptionEntries.delete(storageKey);
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const request = store.delete(storageKey);
      request.onerror = () => reject(request.error ?? new Error('Failed to delete encryption key'));
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.warn('[requestEncryption] Failed to clear IndexedDB encryption key:', error);
  }
}

/**
 * Get the currently stored server public key (base64 encoded).
 * Returns null if no key is stored.
 */
export async function getStoredServerPublicKey(): Promise<string | null> {
  const bridge = nativeCrypto();
  if (bridge) return bridge({ operation: 'getServerPublicKey' });
  const entry = await getDeviceEntry();
  return entry?.verifiedIdentity ? entry.serverPublicKeyBase64 ?? null : null;
}
