/**
 * Client-side request signing utilities for Anywhere Access.
 *
 * Uses the Web Crypto API to generate Ed25519 or RSA-SHA256 keypairs and sign requests.
 * Private keys are stored securely in IndexedDB with non-extractable flag,
 * ensuring they cannot be accessed by JavaScript code (only used for signing).
 *
 * IMPORTANT: Signing keys are device-based, NOT session-based. One keypair
 * per device is used across all sessions. The server registers the public key
 * during 2FA and associates it with the user, not the session.
 *
 * Flow:
 * 1. During 2FA verification, generateAndStoreKeyPair() creates a new keypair
 * 2. The public key (SPKI DER format, base64) is sent to the server
 * 3. The private key is stored in IndexedDB (non-extractable)
 * 4. For each mutating request, signRequest() signs the body + nonce
 * 5. Server verifies the signature before executing the request
 */

type SigningKeyAlgorithm = 'Ed25519' | 'RSA-SHA256';

const RSA_SIGN_ALGORITHM: RsaHashedKeyGenParams = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

const RSA_IMPORT_ALGORITHM: RsaHashedImportParams = {
  name: 'RSASSA-PKCS1-v1_5',
  hash: 'SHA-256',
};

const resolveSigningAlgorithm = (key: CryptoKey): SigningKeyAlgorithm => {
  const name = key.algorithm?.name;
  if (name === 'Ed25519') {
    return 'Ed25519';
  }
  if (name === 'RSASSA-PKCS1-v1_5') {
    return 'RSA-SHA256';
  }
  throw new Error(`Unsupported signing key algorithm: ${name ?? 'unknown'}`);
};

const DB_NAME = 'aglit-request-signing';
const STORE_NAME = 'signing-keys';
const DB_VERSION = 2; // Bumped for device-based key storage

// Fixed key for device signing key - one key per device
const DEVICE_KEY_ID = 'device-signing-key';

/**
 * PKCS8 prefix for Ed25519 keys to wrap raw seeds.
 * This allows importing raw 32/64-byte keys into Web Crypto.
 */
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30,
  0x2e, // SEQUENCE, 46 bytes
  0x02,
  0x01,
  0x00, // INTEGER, version 0
  0x30,
  0x05, // SEQUENCE, 5 bytes (algorithm identifier)
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70, // OID 1.3.101.112 (Ed25519)
  0x04,
  0x22, // OCTET STRING, 34 bytes
  0x04,
  0x20, // OCTET STRING, 32 bytes (the seed)
]);

/** Key entry stored in IndexedDB */
interface StoredKeyEntry {
  /** Fixed device key ID (replaces sessionId) */
  id: string;
  /** User email for reference */
  userEmail: string;
  /** The CryptoKey for signing (non-extractable) */
  privateKey: CryptoKey;
  /** Public key in SPKI DER format, base64 encoded (for server registration) */
  publicKeyBase64: string;
  /** Algorithm used for the signing key */
  algorithm: SigningKeyAlgorithm;
  /** Creation timestamp */
  createdAt: string;
}

/**
 * Open the IndexedDB database for key storage.
 */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      reject(new Error(`Failed to open IndexedDB: ${request.error?.message}`));
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onupgradeneeded = event => {
      const db = (event.target as IDBOpenDBRequest).result;
      // Delete old store if exists (migration from session-based to device-based)
      if (db.objectStoreNames.contains(STORE_NAME)) {
        db.deleteObjectStore(STORE_NAME);
      }
      // Create new store with 'id' as keyPath (device-based)
      const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      store.createIndex('userEmail', 'userEmail', { unique: false });
    };
  });
}

/**
 * Generate a new Ed25519 keypair and return the public key for server registration.
 * Does NOT store the key - call storeKeyPair after successful auth.
 *
 * @returns Object with keypair and base64-encoded public key
 */
export async function generateKeyPair(
  extractable = false,
  preferredAlgorithm?: SigningKeyAlgorithm
): Promise<{
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyBase64: string;
  privateKeyBase64?: string;
  algorithm: SigningKeyAlgorithm;
}> {
  const candidates: SigningKeyAlgorithm[] = preferredAlgorithm
    ? [preferredAlgorithm]
    : ['Ed25519', 'RSA-SHA256'];
  let lastError: unknown = null;

  for (const candidate of candidates) {
    try {
      if (candidate === 'Ed25519') {
        const keyPair = await crypto.subtle.generateKey(
          {
            name: 'Ed25519',
          },
          extractable,
          ['sign', 'verify']
        );

        const publicKeyBuffer = await crypto.subtle.exportKey('spki', keyPair.publicKey);
        const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

        let privateKeyBase64: string | undefined;
        if (extractable) {
          const privateKeyBuffer = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
          privateKeyBase64 = arrayBufferToBase64(privateKeyBuffer);
        }

        return {
          privateKey: keyPair.privateKey,
          publicKey: keyPair.publicKey,
          publicKeyBase64,
          privateKeyBase64,
          algorithm: candidate,
        };
      }

      const keyPair = await crypto.subtle.generateKey(RSA_SIGN_ALGORITHM, extractable, [
        'sign',
        'verify',
      ]);

      const publicKeyBuffer = await crypto.subtle.exportKey('spki', keyPair.publicKey);
      const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

      let privateKeyBase64: string | undefined;
      if (extractable) {
        const privateKeyBuffer = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
        privateKeyBase64 = arrayBufferToBase64(privateKeyBuffer);
      }

      return {
        privateKey: keyPair.privateKey,
        publicKey: keyPair.publicKey,
        publicKeyBase64,
        privateKeyBase64,
        algorithm: candidate,
      };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error('No supported signing algorithm available');
}

/**
 * Store a generated keypair in IndexedDB after successful authentication.
 * Keys are stored per-device (not per-session) using a fixed device key ID.
 *
 * @param userEmail - User email for reference
 * @param privateKey - The CryptoKey to store
 * @param publicKeyBase64 - Base64-encoded public key
 */
export async function storeKeyPair(
  userEmail: string,
  privateKey: CryptoKey,
  publicKeyBase64: string,
  algorithm?: SigningKeyAlgorithm
): Promise<void> {
  const db = await openDatabase();
  const resolvedAlgorithm = algorithm ?? resolveSigningAlgorithm(privateKey);
  const entry: StoredKeyEntry = {
    id: DEVICE_KEY_ID,
    userEmail,
    privateKey,
    publicKeyBase64,
    algorithm: resolvedAlgorithm,
    createdAt: new Date().toISOString(),
  };

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(entry);

    request.onerror = () => reject(new Error('Failed to store signing key'));
    request.onsuccess = () => resolve();
  });

  db.close();
}

/**
 * Generate a new Ed25519 keypair and store it in IndexedDB.
 * Convenience wrapper that combines generateKeyPair() and storeKeyPair().
 *
 * @param userEmail - User email for reference
 * @returns Base64-encoded public key in SPKI DER format
 */
export async function generateAndStoreKeyPair(userEmail: string): Promise<string> {
  const { privateKey, publicKeyBase64 } = await generateKeyPair();
  await storeKeyPair(userEmail, privateKey, publicKeyBase64);
  return publicKeyBase64;
}

/**
 * Import a private key (base64) and store it in IndexedDB for signing operations.
 * Supports both PKCS8 format and raw TweetNaCl formats for Ed25519.
 */
export async function importAndStoreKeyPair(
  userEmail: string,
  privateKeyBase64: string,
  publicKeyBase64: string,
  algorithm: SigningKeyAlgorithm = 'Ed25519'
): Promise<void> {
  const binaryString = atob(privateKeyBase64);
  let bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  let privateKey: CryptoKey;

  if (algorithm === 'RSA-SHA256') {
    privateKey = await crypto.subtle.importKey('pkcs8', bytes.buffer, RSA_IMPORT_ALGORITHM, false, [
      'sign',
    ]);
  } else {
    if (bytes.length === 64) {
      const seed = bytes.slice(0, 32);
      const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length);
      pkcs8.set(ED25519_PKCS8_PREFIX);
      pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);
      bytes = pkcs8;
    } else if (bytes.length === 32) {
      const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + bytes.length);
      pkcs8.set(ED25519_PKCS8_PREFIX);
      pkcs8.set(bytes, ED25519_PKCS8_PREFIX.length);
      bytes = pkcs8;
    }

    privateKey = await crypto.subtle.importKey('pkcs8', bytes.buffer, { name: 'Ed25519' }, false, [
      'sign',
    ]);
  }

  await storeKeyPair(userEmail, privateKey, publicKeyBase64, algorithm);
  console.log('[RequestSigning] Imported and stored device signing key');
}

/**
 * Get the stored private key for this device.
 */
async function getPrivateKey(): Promise<CryptoKey | null> {
  const db = await openDatabase();

  const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(DEVICE_KEY_ID);

    request.onerror = () => reject(new Error('Failed to retrieve signing key'));
    request.onsuccess = () => resolve(request.result);
  });

  db.close();
  return entry?.privateKey ?? null;
}

/**
 * Get the device signing key entry from IndexedDB.
 */
async function getDeviceKeyEntry(): Promise<StoredKeyEntry | null> {
  const db = await openDatabase();

  const entry = await new Promise<StoredKeyEntry | null>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(DEVICE_KEY_ID);

    request.onerror = () => reject(new Error('Failed to retrieve signing key'));
    request.onsuccess = () => resolve(request.result ?? null);
  });

  db.close();
  return entry;
}

/**
 * Check if a signing key exists for this device.
 */
export async function hasSigningKey(): Promise<boolean> {
  const key = await getPrivateKey();
  return key !== null;
}

/**
 * Sign a request body with the device's stored private key.
 *
 * @param body - Request body to sign (will be JSON stringified)
 * @param nonce - Unique nonce for this request (UUID)
 * @returns Base64-encoded signature
 */
export async function signRequest(body: unknown, nonce: string): Promise<string> {
  const privateKey = await getPrivateKey();
  if (!privateKey) {
    throw new Error('No signing key found for this device');
  }

  // Create the data to sign: JSON.stringify(body) + nonce
  const dataToSign = JSON.stringify(body) + nonce;
  const encoder = new TextEncoder();
  const data = encoder.encode(dataToSign);

  const algorithm = resolveSigningAlgorithm(privateKey);
  const signature = await crypto.subtle.sign(
    algorithm === 'Ed25519' ? { name: 'Ed25519' } : { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    data
  );

  return arrayBufferToBase64(signature);
}

/**
 * Sign a request body with a provided private key (for pre-auth signing).
 *
 * @param privateKey - CryptoKey to use for signing
 * @param body - Request body to sign (will be JSON stringified)
 * @param nonce - Unique nonce for this request (UUID)
 * @returns Base64-encoded signature
 */
export async function signRequestWithKey(
  privateKey: CryptoKey,
  body: unknown,
  nonce: string
): Promise<string> {
  // Create the data to sign: JSON.stringify(body) + nonce
  const dataToSign = JSON.stringify(body) + nonce;
  const encoder = new TextEncoder();
  const data = encoder.encode(dataToSign);

  const algorithm = resolveSigningAlgorithm(privateKey);
  const signature = await crypto.subtle.sign(
    algorithm === 'Ed25519' ? { name: 'Ed25519' } : { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    data
  );

  return arrayBufferToBase64(signature);
}

/**
 * Generate request signing headers for a request.
 *
 * @param body - Request body to sign
 * @returns Headers object with nonce and signature, or null if no key
 */
export async function getSigningHeaders(
  body: unknown
): Promise<{ 'x-aglit-request-nonce': string; 'x-aglit-request-signature': string } | null> {
  // Get the device's signing key (one key per device)
  const deviceEntry = await getDeviceKeyEntry();
  if (!deviceEntry) {
    return null;
  }

  const nonce = crypto.randomUUID();
  const signature = await signRequestWithKey(deviceEntry.privateKey, body, nonce);

  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': signature,
  };
}

/**
 * Delete the device signing key.
 * Call this when the user logs out.
 */
export async function deleteSigningKey(): Promise<void> {
  const db = await openDatabase();

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(DEVICE_KEY_ID);

    request.onerror = () => reject(new Error('Failed to delete signing key'));
    request.onsuccess = () => resolve();
  });

  db.close();
}

/**
 * Delete all signing keys for a user.
 * Call this when the user logs out.
 */
export async function deleteAllSigningKeysForUser(userEmail: string): Promise<void> {
  const db = await openDatabase();

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const index = store.index('userEmail');
    const request = index.openCursor(IDBKeyRange.only(userEmail));

    request.onerror = () => reject(new Error('Failed to iterate signing keys'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        resolve();
      }
    };
  });

  db.close();
}

/**
 * Clear all signing keys from the database.
 * Called during logout to ensure complete cleanup.
 */
export async function clearAllSigningKeys(): Promise<void> {
  const db = await openDatabase();

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.clear();
    request.onerror = () => reject(new Error('Failed to clear signing keys'));
    request.onsuccess = () => resolve();
  });

  db.close();
}

/**
 * Get info about the stored device signing key.
 */
export async function getSigningKeyInfo(): Promise<{
  publicKeyBase64: string;
  createdAt: string;
} | null> {
  const entry = await getDeviceKeyEntry();

  if (!entry) {
    return null;
  }

  return {
    publicKeyBase64: entry.publicKeyBase64,
    createdAt: entry.createdAt,
  };
}

// ============================================================================
// Utility functions
// ============================================================================

function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Check if the browser supports Ed25519 via Web Crypto API.
 * Safari and older browsers may not support Ed25519.
 */
export async function isEd25519Supported(): Promise<boolean> {
  try {
    // Try to generate a test keypair
    await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
    return true;
  } catch {
    return false;
  }
}
