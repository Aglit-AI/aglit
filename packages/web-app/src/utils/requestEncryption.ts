import type { EncryptionKeyAlgorithm } from '@aglit-ai/types';

const DB_NAME = 'aglit-request-encryption';
const STORE_NAME = 'encryption-keys';
const DB_VERSION = 1;
const DEFAULT_ALGORITHM: EncryptionKeyAlgorithm = 'ECDH-P256';
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';
const AES_GCM_NONCE_LENGTH = 12;

interface StoredEncryptionEntry {
  sessionId: string;
  userEmail: string;
  privateKey: CryptoKey;
  publicKeyBase64: string;
  serverPublicKeyBase64?: string | null;
  algorithm: EncryptionKeyAlgorithm;
  createdAt: string;
}

let cachedDb: IDBDatabase | null = null;
const derivedKeyCache = new Map<string, CryptoKey>();

async function openDatabase(): Promise<IDBDatabase> {
  if (cachedDb) {
    return cachedDb;
  }

  return await new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      reject(new Error(`Failed to open encryption key DB: ${request.error?.message}`));
    };

    request.onupgradeneeded = event => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'sessionId' });
      }
    };

    request.onsuccess = () => {
      cachedDb = request.result;
      cachedDb.onclose = () => {
        cachedDb = null;
      };
      resolve(request.result);
    };
  });
}

export async function generateEncryptionKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKeyBase64: string;
}> {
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

export async function storeEncryptionKeyPair(
  sessionId: string,
  userEmail: string,
  privateKey: CryptoKey,
  publicKeyBase64: string,
  options: { serverPublicKeyBase64?: string | null } = {}
): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const entry: StoredEncryptionEntry = {
      sessionId,
      userEmail,
      privateKey,
      publicKeyBase64,
      serverPublicKeyBase64: options.serverPublicKeyBase64 ?? null,
      algorithm: DEFAULT_ALGORITHM,
      createdAt: new Date().toISOString(),
    };
    const request = store.put(entry);
    request.onerror = () => reject(request.error ?? new Error('Failed to store encryption keypair'));
    request.onsuccess = () => resolve();
  });
}

export async function setServerEncryptionPublicKey(
  sessionId: string,
  serverPublicKeyBase64: string
): Promise<void> {
  // Check for injected keys from mobile app WebView
  // When running in mobile WebView with injected keys, we don't need to persist
  // server keys to IndexedDB since the AES key is already derived
  const injected = typeof window !== 'undefined' && (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  if (injected && typeof injected.sessionId === 'string' && typeof injected.aesKeyBase64 === 'string') {
    // Using injected keys, no need to update IndexedDB
    return;
  }

  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getRequest = store.get(sessionId);

    getRequest.onerror = () => reject(getRequest.error ?? new Error('Failed to load encryption key'));
    getRequest.onsuccess = () => {
      const entry = getRequest.result as StoredEncryptionEntry | undefined;
      if (!entry) {
        reject(new Error(`Encryption key entry not found for session ${sessionId}`));
        return;
      }
      entry.serverPublicKeyBase64 = serverPublicKeyBase64;
      const updateRequest = store.put(entry);
      updateRequest.onerror = () =>
        reject(updateRequest.error ?? new Error('Failed to update encryption key entry'));
      updateRequest.onsuccess = () => resolve();
    };
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const length = binary.length;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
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

interface LoadedEncryptionEntry extends StoredEncryptionEntry {}

async function getStoredEntry(sessionId: string): Promise<LoadedEncryptionEntry | null> {
  const db = await openDatabase();
  const entry = await new Promise<StoredEncryptionEntry | undefined>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(sessionId);
    request.onerror = () => reject(request.error ?? new Error('Failed to read encryption key'));
    request.onsuccess = () => resolve(request.result);
  });
  return entry ?? null;
}

/**
 * Get the first available encryption key entry from IndexedDB.
 * Used when we don't have a sessionId but know keys exist.
 */
async function getFirstEntry(): Promise<LoadedEncryptionEntry | null> {
  const db = await openDatabase();
  const entry = await new Promise<StoredEncryptionEntry | null>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.openCursor();
    request.onerror = () => reject(request.error ?? new Error('Failed to iterate encryption keys'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        resolve(cursor.value as StoredEncryptionEntry);
      } else {
        resolve(null);
      }
    };
  });
  return entry;
}

/**
 * Check for injected encryption keys from mobile app WebView.
 * The mobile app injects these via window.__AGLIT_RESTORED_ENCRYPTION_KEYS__
 * when loading chat pages in a WebView.
 */
interface InjectedEncryptionKeys {
  sessionId: string;
  aesKeyBase64: string;
}

function getInjectedEncryptionKeys(): InjectedEncryptionKeys | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  if (
    injected &&
    typeof injected.sessionId === 'string' &&
    typeof injected.aesKeyBase64 === 'string'
  ) {
    return injected as InjectedEncryptionKeys;
  }
  return null;
}

async function getDerivedAesKey(sessionIdOrNull: string | null | undefined): Promise<CryptoKey> {
  // Try cache first if sessionId provided
  if (sessionIdOrNull) {
    const cached = derivedKeyCache.get(sessionIdOrNull);
    if (cached) {
      return cached;
    }
  }

  // Check for injected keys from mobile app WebView
  // The mobile app injects the pre-derived AES key to avoid IndexedDB lookups
  const injectedKeys = getInjectedEncryptionKeys();
  if (injectedKeys) {
    // Check if we have this injected key cached
    const cachedInjected = derivedKeyCache.get(injectedKeys.sessionId);
    if (cachedInjected) {
      return cachedInjected;
    }

    // Import the raw AES key from base64
    try {
      const keyBuffer = base64ToArrayBuffer(injectedKeys.aesKeyBase64);
      const aesKey = await crypto.subtle.importKey(
        'raw',
        keyBuffer,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt']
      );
      derivedKeyCache.set(injectedKeys.sessionId, aesKey);
      console.log('[requestEncryption] Using injected AES key from mobile app');
      return aesKey;
    } catch (error) {
      console.warn('[requestEncryption] Failed to import injected AES key:', error);
      // Fall through to IndexedDB lookup
    }
  }

  // Try to get entry by sessionId, or fallback to first available
  let entry: LoadedEncryptionEntry | null = null;
  let cacheKey: string | null = null;

  if (sessionIdOrNull) {
    entry = await getStoredEntry(sessionIdOrNull);
    cacheKey = sessionIdOrNull;
  }

  if (!entry) {
    entry = await getFirstEntry();
    if (entry) {
      cacheKey = entry.sessionId;
      // Check cache for this session
      const cached = derivedKeyCache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }
  }

  if (!entry?.privateKey || !entry.serverPublicKeyBase64) {
    throw new Error(`Encryption key material missing`);
  }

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

  const hashedSecret = await crypto.subtle.digest('SHA-256', sharedSecret);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    hashedSecret,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );

  if (cacheKey) {
    derivedKeyCache.set(cacheKey, aesKey);
  }
  return aesKey;
}

export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: typeof ENCRYPTED_PAYLOAD_ALGORITHM;
  nonce: string;
  ciphertext: string;
}

export async function encryptPayloadForSession(
  sessionIdOrNull: string | null | undefined,
  payload: unknown
): Promise<EncryptedPayloadEnvelope> {
  const key = await getDerivedAesKey(sessionIdOrNull);
  const ivBytes = crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_LENGTH));
  const ivBuffer = ensureArrayBuffer(ivBytes);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload ?? {}));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: ivBuffer,
    },
    key,
    plaintext
  );

  return {
    _aglitEncrypted: true,
    algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
    nonce: arrayBufferToBase64(ivBuffer),
    ciphertext: arrayBufferToBase64(ciphertext),
  };
}

export async function decryptPayloadForSession(
  sessionIdOrNull: string | null | undefined,
  envelope: EncryptedPayloadEnvelope
): Promise<any> {
  const key = await getDerivedAesKey(sessionIdOrNull);
  const ivBuffer = base64ToArrayBuffer(envelope.nonce);
  const ciphertext = base64ToArrayBuffer(envelope.ciphertext);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: ivBuffer,
    },
    key,
    ciphertext
  );
  const decoded = new TextDecoder().decode(plaintext);
  return JSON.parse(decoded);
}

export function isEncryptedEnvelope(payload: unknown): payload is EncryptedPayloadEnvelope {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const envelope = payload as Partial<EncryptedPayloadEnvelope>;
  return envelope._aglitEncrypted === true && envelope.algorithm === ENCRYPTED_PAYLOAD_ALGORITHM;
}

/**
 * Delete encryption key for a specific session.
 * Called during logout to clean up cryptographic material.
 */
export async function deleteEncryptionKey(sessionId: string): Promise<void> {
  const db = await openDatabase();
  derivedKeyCache.delete(sessionId);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(sessionId);
    request.onerror = () => reject(request.error ?? new Error('Failed to delete encryption key'));
    request.onsuccess = () => resolve();
  });
}

/**
 * Clear all encryption keys from the database.
 * Called during logout to ensure complete cleanup.
 */
export async function clearAllEncryptionKeys(): Promise<void> {
  const db = await openDatabase();
  derivedKeyCache.clear();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.clear();
    request.onerror = () => reject(request.error ?? new Error('Failed to clear encryption keys'));
    request.onsuccess = () => resolve();
  });
}
