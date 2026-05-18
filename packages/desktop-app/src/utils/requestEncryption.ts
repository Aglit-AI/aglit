import { p256 } from '@noble/curves/p256';
import type { EncryptionKeyAlgorithm } from '@aglit-ai/types';

const DB_NAME = 'aglit-request-encryption';
const STORE_NAME = 'encryption-keys';
const DB_VERSION = 2; // Bumped for device-based key storage
const DEFAULT_ALGORITHM: EncryptionKeyAlgorithm = 'ECDH-P256';
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';
const AES_GCM_NONCE_LENGTH = 12;
const DEVICE_KEY = 'device'; // Single fixed key for the one device entry
const INDEXED_DB_OPEN_TIMEOUT_MS = 5000;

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
let mobileBridgeCacheInvalidationInstalled = false;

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
    cachedDeviceKey = null;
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
 * Store the device encryption keypair. Only one keypair per device.
 */
export async function storeEncryptionKeyPair(
  userEmail: string,
  privateKey: CryptoKey,
  publicKeyBase64: string,
  options: { serverPublicKeyBase64?: string | null } = {}
): Promise<void> {
  cachedDeviceKey = null; // Clear cache when storing new key
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const entry: StoredEncryptionEntry = {
      key: DEVICE_KEY,
      userEmail,
      privateKey,
      publicKeyBase64,
      serverPublicKeyBase64: options.serverPublicKeyBase64 ?? null,
      algorithm: DEFAULT_ALGORITHM,
      createdAt: new Date().toISOString(),
    };
    const request = store.put(entry);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to store encryption keypair'));
    request.onsuccess = () => resolve();
  });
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
    cachedDeviceKey = null; // Clear cache when server key changes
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

  cachedDeviceKey = null; // Clear cache when server key changes

  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getRequest = store.get(DEVICE_KEY);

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

function extractP256PublicKeyFromSpki(spkiBytes: Uint8Array): Uint8Array {
  if (spkiBytes.length === 91) {
    return spkiBytes.slice(26);
  }
  if (spkiBytes.length === 65 && spkiBytes[0] === 0x04) {
    return spkiBytes;
  }
  if (spkiBytes.length === 33 && (spkiBytes[0] === 0x02 || spkiBytes[0] === 0x03)) {
    return spkiBytes;
  }
  throw new Error(`Invalid P-256 public key length: ${spkiBytes.length}`);
}

function rawPrivateKeyToJwk(privateKeyBytes: Uint8Array): JsonWebKey {
  if (privateKeyBytes.length !== 32) {
    throw new Error(`Invalid P-256 private key length: ${privateKeyBytes.length}`);
  }
  const privateKey = p256RawToBase64Url(privateKeyBytes);
  const publicKey = extractP256PublicKeyFromSpki(p256.getPublicKey(privateKeyBytes, false));
  return {
    kty: 'EC',
    crv: 'P-256',
    d: privateKey,
    x: p256RawToBase64Url(publicKey.slice(1, 33)),
    y: p256RawToBase64Url(publicKey.slice(33, 65)),
    ext: false,
    key_ops: ['deriveBits'],
  };
}

function p256RawToBase64Url(bytes: Uint8Array): string {
  return arrayBufferToBase64(ensureArrayBuffer(bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function getDeviceEntry(): Promise<StoredEncryptionEntry | null> {
  const db = await openDatabase();
  const entry = await new Promise<StoredEncryptionEntry | undefined>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(DEVICE_KEY);
    request.onerror = () => reject(request.error ?? new Error('Failed to read encryption key'));
    request.onsuccess = () => resolve(request.result);
  });
  return entry ?? null;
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
async function getDerivedAesKey(): Promise<CryptoKey> {
  installMobileBridgeCacheInvalidation();
  if (cachedDeviceKey) {
    return cachedDeviceKey;
  }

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
        let privateKeyBytes = new Uint8Array(base64ToArrayBuffer(injectedKeys.privateKeyBase64));
        if (privateKeyBytes.length === 33 && privateKeyBytes[32] === 0) {
          privateKeyBytes = privateKeyBytes.slice(0, 32);
        }
        const clientPrivateKey =
          privateKeyBytes.length === 32
            ? await crypto.subtle.importKey(
                'jwk',
                rawPrivateKeyToJwk(privateKeyBytes),
                {
                  name: 'ECDH',
                  namedCurve: 'P-256',
                },
                false,
                ['deriveBits']
              )
            : await crypto.subtle.importKey(
                'pkcs8',
                base64ToArrayBuffer(injectedKeys.privateKeyBase64),
                {
                  name: 'ECDH',
                  namedCurve: 'P-256',
                },
                false,
                ['deriveBits']
              );
        const serverPublicKey = await crypto.subtle.importKey(
          'spki',
          base64ToArrayBuffer(injectedKeys.serverPublicKeyBase64),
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
          clientPrivateKey,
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
        cachedDeviceKey = aesKey;
        console.log('[requestEncryption] Derived AES key from injected mobile ECDH material');
        return aesKey;
      }

      if (typeof injectedKeys.aesKeyBase64 === 'string' && injectedKeys.aesKeyBase64.length > 0) {
        const keyBuffer = base64ToArrayBuffer(injectedKeys.aesKeyBase64);
        const aesKey = await crypto.subtle.importKey('raw', keyBuffer, { name: 'AES-GCM' }, false, [
          'encrypt',
          'decrypt',
        ]);
        cachedDeviceKey = aesKey;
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
  const aesKey = await crypto.subtle.importKey('raw', hashedSecret, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);

  // Log key fingerprint for debugging E2E encryption mismatches
  // Fingerprint is SHA-256 of the derived key material (first 8 hex chars)
  const keyBytes = new Uint8Array(hashedSecret);
  const fingerprintDigest = await crypto.subtle.digest('SHA-256', keyBytes);
  const fingerprint = Array.from(new Uint8Array(fingerprintDigest))
    .slice(0, 4)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  console.log(`🔐 [E2E] Derived AES key, fingerprint: ${fingerprint}`);

  cachedDeviceKey = aesKey;
  return aesKey;
}

export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: typeof ENCRYPTED_PAYLOAD_ALGORITHM;
  nonce: string;
  ciphertext: string;
}

/**
 * Encrypt a payload using the device's encryption key.
 */
export async function encryptPayload(payload: unknown): Promise<EncryptedPayloadEnvelope> {
  const key = await getDerivedAesKey();
  const ivBuffer = crypto.getRandomValues(new Uint8Array(AES_GCM_NONCE_LENGTH));
  const iv = ensureArrayBuffer(ivBuffer);
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    data
  );
  return {
    _aglitEncrypted: true,
    algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
    nonce: arrayBufferToBase64(iv),
    ciphertext: arrayBufferToBase64(ciphertext),
  };
}

/**
 * Decrypt a payload using the device's encryption key.
 */
export async function decryptPayload(envelope: EncryptedPayloadEnvelope): Promise<any> {
  const key = await getDerivedAesKey();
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

/**
 * Clear the cached derived AES key without deleting the stored keypair.
 * This forces the key to be re-derived on next encryption/decryption.
 * Useful when the server's public key may have changed.
 */
export function clearDerivedKeyCache(): void {
  cachedDeviceKey = null;
}

/**
 * Clear the device encryption key.
 */
export async function clearEncryptionKey(): Promise<void> {
  cachedDeviceKey = null;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_NAME], 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.delete(DEVICE_KEY);
    request.onerror = () => reject(request.error ?? new Error('Failed to delete encryption key'));
    request.onsuccess = () => resolve();
  });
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
