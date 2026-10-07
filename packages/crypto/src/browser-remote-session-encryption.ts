import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
  type RemoteSessionEncryptedPayloadEnvelope,
} from './remote-session-crypto';

type EncryptionKeyAlgorithm = 'ECDH-P256';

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
  value
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '_')
    .slice(0, 160);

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
  privateKey: CryptoKey;
  publicKeyBase64: string;
} | null> {
  // Mobile's secure vault owns the client identity. Auth bootstrap must use
  // that same keypair as encrypt/decrypt, rather than an unrelated IndexedDB
  // key which would register a different public key with the server.
  const injected = getInjectedEncryptionKeys();
  if (injected) {
    try {
      if (!injected.privateKeyBase64 || !injected.publicKeyBase64) {
        throw new Error('Native encryption identity is incomplete.');
      }
      const privateKeyBase64 = injected.privateKeyBase64;
      const publicKeyBase64 = injected.publicKeyBase64;
      const privateBytes = remoteSessionBase64ToBytes(privateKeyBase64);
      const publicKey = await crypto.subtle.importKey(
        'spki',
        base64ToArrayBuffer(publicKeyBase64),
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        []
      );
      const publicJwk = await crypto.subtle.exportKey('jwk', publicKey);
      const privateKey =
        privateBytes.length === 32
          ? await crypto.subtle.importKey(
              'jwk',
              {
                ...publicJwk,
                d: remoteSessionBytesToBase64(privateBytes)
                  .replace(/\+/g, '-')
                  .replace(/\//g, '_')
                  .replace(/=+$/, ''),
                key_ops: ['deriveKey', 'deriveBits'],
                ext: false,
              },
              { name: 'ECDH', namedCurve: 'P-256' },
              false,
              ['deriveKey', 'deriveBits']
            )
          : await crypto.subtle.importKey(
              'pkcs8',
              ensureArrayBuffer(privateBytes),
              { name: 'ECDH', namedCurve: 'P-256' },
              false,
              ['deriveKey', 'deriveBits']
            );
      // Validate that the advertised public key belongs to the vault private
      // key without exporting it. Registering a mismatched pair would make
      // every encrypted request fail immediately after successful authentication.
      const probe = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
        'deriveBits',
      ]);
      const [fromPrivate, fromPublic] = await Promise.all([
        crypto.subtle.deriveBits({ name: 'ECDH', public: probe.publicKey }, privateKey, 256),
        crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, probe.privateKey, 256),
      ]);
      const left = new Uint8Array(fromPrivate);
      const right = new Uint8Array(fromPublic);
      if (left.length !== right.length || left.some((byte, index) => byte !== right[index])) {
        throw new Error('Native encryption keypair does not match.');
      }
      // A document/device switch while WebCrypto was pending invalidates this
      // snapshot; the caller's scope guard will retry the new binding.
      const current = getInjectedEncryptionKeys();
      if (
        current?.privateKeyBase64 !== privateKeyBase64 ||
        current.publicKeyBase64 !== publicKeyBase64
      ) {
        throw new Error('Remote encryption identity changed during bootstrap.');
      }
      return { privateKey, publicKeyBase64 };
    } catch (cause) {
      throw Object.assign(new Error('Native encryption identity is unavailable.'), {
        code: 'no_encryption_key',
        cause,
      });
    }
  }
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
  privateKey: CryptoKey,
  publicKeyBase64: string,
  options: { serverPublicKeyBase64?: string | null } = {}
): Promise<void> {
  const storageKey = getStorageKey();
  clearDerivedKeyCache(); // Clear cache when storing new key
  const entry: StoredEncryptionEntry = {
    key: storageKey,
    userEmail,
    privateKey,
    publicKeyBase64,
    serverPublicKeyBase64: options.serverPublicKeyBase64 ?? null,
    algorithm: DEFAULT_ALGORITHM,
    createdAt: new Date().toISOString(),
  };
  volatileEncryptionEntries.set(storageKey, entry);
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const request = store.put(entry);
      request.onerror = () =>
        reject(request.error ?? new Error('Failed to store encryption keypair'));
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.warn(
      '[requestEncryption] IndexedDB encryption key storage failed; using in-memory key for this page session:',
      error
    );
  }
}

/**
 * Set the server's public key for ECDH key exchange.
 */
export async function setServerEncryptionPublicKey(serverPublicKeyBase64: string): Promise<void> {
  // Check for injected keys from mobile app WebView
  const injected =
    typeof window !== 'undefined' && (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  if (injected && typeof injected === 'object') {
    if (injected.serverPublicKeyBase64 === serverPublicKeyBase64) {
      return;
    }
    clearDerivedKeyCache(); // Clear cache when server key changes
    // Mobile embeds inject raw ECDH material instead of IndexedDB CryptoKeys.
    // When the server rotates its public key during auth bootstrap, update the
    // injected material and discard any derived AES key so requests re-derive
    // from the same server key the native layer will use.
    injected.serverPublicKeyBase64 = serverPublicKeyBase64;
    delete injected.aesKeyBase64;
    try {
      window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated'));
    } catch {
      // Best-effort notification only.
    }
    try {
      if (typeof (window as any).ReactNativeWebView?.postMessage === 'function') {
        (window as any).ReactNativeWebView.postMessage(
          JSON.stringify({
            type: 'serverEncryptionPublicKey',
            serverPublicKeyBase64,
          })
        );
      }
    } catch {
      // Best-effort notification only.
    }
    return;
  }

  const storageKey = getStorageKey();
  clearDerivedKeyCache(); // Clear cache when server key changes
  const volatileEntry = volatileEncryptionEntries.get(storageKey);
  if (volatileEntry) {
    volatileEncryptionEntries.set(storageKey, {
      ...volatileEntry,
      serverPublicKeyBase64,
    });
  }

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getRequest = store.get(storageKey);

      getRequest.onerror = () =>
        reject(getRequest.error ?? new Error('Failed to load encryption key'));
      getRequest.onsuccess = () => {
        const entry = getRequest.result as StoredEncryptionEntry | undefined;
        if (!entry) {
          reject(new Error('Encryption key not found - complete 2FA setup first'));
          return;
        }
        entry.serverPublicKeyBase64 = serverPublicKeyBase64;
        const updateRequest = store.put(entry);
        updateRequest.onerror = () =>
          reject(updateRequest.error ?? new Error('Failed to update encryption key entry'));
        updateRequest.onsuccess = () => resolve();
      };
    });
  } catch (error) {
    if (volatileEntry) {
      console.warn(
        '[requestEncryption] IndexedDB server encryption key update failed; using in-memory key for this page session:',
        error
      );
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
 * Check for injected encryption keys from mobile app WebView.
 */
interface InjectedEncryptionKeys {
  aesKeyBase64?: string;
  privateKeyBase64?: string;
  publicKeyBase64?: string;
  serverPublicKeyBase64?: string;
}

function getInjectedEncryptionKeys(): InjectedEncryptionKeys | null {
  if (typeof window === 'undefined') {
    return null;
  }
  installMobileBridgeCacheInvalidation();
  const injected = (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__;
  if (injected && typeof injected === 'object') {
    return injected as InjectedEncryptionKeys;
  }
  return null;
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
  // Check for injected keys from mobile app WebView
  const injectedKeys = getInjectedEncryptionKeys();
  if (injectedKeys) {
    try {
      if (
        typeof injectedKeys.privateKeyBase64 === 'string' &&
        injectedKeys.privateKeyBase64.length > 0 &&
        typeof injectedKeys.serverPublicKeyBase64 === 'string' &&
        injectedKeys.serverPublicKeyBase64.length > 0
      ) {
        const hashedSecret = deriveRemoteSessionAesKeyFromEcdh({
          privateKeyBase64: injectedKeys.privateKeyBase64,
          serverPublicKeyBase64: injectedKeys.serverPublicKeyBase64,
        });
        const aesKey = await crypto.subtle.importKey(
          'raw',
          ensureArrayBuffer(hashedSecret),
          { name: 'AES-GCM' },
          false,
          ['encrypt', 'decrypt']
        );
        cacheDerivedAesKey(storageKey, generation, aesKey, hashedSecret);
        console.log('[requestEncryption] Derived AES key from injected mobile ECDH material');
        return aesKey;
      }

      if (typeof injectedKeys.aesKeyBase64 === 'string' && injectedKeys.aesKeyBase64.length > 0) {
        const rawKey = remoteSessionBase64ToBytes(injectedKeys.aesKeyBase64);
        const aesKey = await crypto.subtle.importKey(
          'raw',
          ensureArrayBuffer(rawKey),
          { name: 'AES-GCM' },
          false,
          ['encrypt', 'decrypt']
        );
        cacheDerivedAesKey(storageKey, generation, aesKey, rawKey);
        console.warn('[requestEncryption] Using legacy injected AES key from mobile app');
        return aesKey;
      }
    } catch (error) {
      console.warn(
        '[requestEncryption] Failed to import injected mobile encryption material:',
        error
      );
      // Fall through to IndexedDB lookup
    }
  }

  const entry = await getDeviceEntry();
  if (!entry?.privateKey || !entry.serverPublicKeyBase64) {
    throw new Error('Encryption key material missing - complete 2FA setup');
  }

  // Log key prefixes for debugging E2E encryption mismatches
  console.log(
    `🔐 [E2E] Deriving key with clientPubKey: ${entry.publicKeyBase64.slice(0, 20)}, serverPubKey: ${entry.serverPublicKeyBase64.slice(0, 20)}`
  );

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

  // Log key fingerprint for debugging E2E encryption mismatches
  // Fingerprint is SHA-256 of the derived key material (first 8 hex chars)
  const fingerprintDigest = await crypto.subtle.digest('SHA-256', rawAesKey);
  const fingerprint = Array.from(new Uint8Array(fingerprintDigest))
    .slice(0, 4)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  console.log(`🔐 [E2E] Derived AES key, fingerprint: ${fingerprint}`);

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
  return encryptRemoteSessionPayload(payload, await getDerivedAesKeyBytes(), length =>
    crypto.getRandomValues(new Uint8Array(length))
  );
}

/**
 * Decrypt a payload using the device's encryption key.
 */
export async function decryptPayload(envelope: EncryptedPayloadEnvelope): Promise<any> {
  return decryptRemoteSessionPayload(await getDerivedAesKeyBytes(), envelope);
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
  if (!normalizedKey) {
    return decryptPayload(envelope);
  }

  return decryptRemoteSessionPayload(remoteSessionBase64ToBytes(normalizedKey), envelope);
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
    const injected = getInjectedEncryptionKeys();
    if (injected) {
      return true;
    }
    const entry = await getDeviceEntry();
    return (
      !!entry?.privateKey &&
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
  const injected = getInjectedEncryptionKeys();
  if (injected?.publicKeyBase64) {
    return {
      publicKeyBase64: injected.publicKeyBase64,
      createdAt: new Date().toISOString(),
      hasServerKey: true,
    };
  }
  const entry = await getDeviceEntry();
  if (!entry) {
    return null;
  }
  return {
    publicKeyBase64: entry.publicKeyBase64,
    createdAt: entry.createdAt,
    hasServerKey:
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
  // Check for injected keys from mobile app WebView
  const injected = getInjectedEncryptionKeys();
  if (injected) {
    return null; // Mobile uses injected AES key directly, no server public key stored
  }

  const entry = await getDeviceEntry();
  return entry?.serverPublicKeyBase64 ?? null;
}
