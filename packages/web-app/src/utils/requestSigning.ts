/**
 * Client-side request signing utilities for Anywhere Access.
 *
 * Uses the Web Crypto API to generate Ed25519 keypairs and sign requests.
 * Private keys are stored securely in IndexedDB with non-extractable flag,
 * ensuring they cannot be accessed by JavaScript code (only used for signing).
 *
 * Flow:
 * 1. During 2FA verification, generateAndStoreKeyPair() creates a new keypair
 * 2. The public key (SPKI DER format, base64) is sent to the server
 * 3. The private key is stored in IndexedDB (non-extractable)
 * 4. For each mutating request, signRequest() signs the body + nonce
 * 5. Server verifies the signature before executing the request
 */

const DB_NAME = 'aglit-request-signing';
const STORE_NAME = 'signing-keys';
const DB_VERSION = 1;

/** Key entry stored in IndexedDB */
interface StoredKeyEntry {
  /** Session ID this key is associated with */
  sessionId: string;
  /** User email for lookup */
  userEmail: string;
  /** The CryptoKey for signing (non-extractable) */
  privateKey: CryptoKey;
  /** Public key in SPKI DER format, base64 encoded (for server registration) */
  publicKeyBase64: string;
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
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'sessionId' });
        store.createIndex('userEmail', 'userEmail', { unique: false });
      }
    };
  });
}

/**
 * Generate a new Ed25519 keypair and return the public key for server registration.
 * Does NOT store the key - call storeKeyPair after successful auth.
 *
 * @returns Object with keypair and base64-encoded public key
 */
export async function generateKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyBase64: string;
}> {
  // Generate Ed25519 keypair using Web Crypto API
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'Ed25519',
    },
    false, // Private key is NOT extractable (security feature)
    ['sign', 'verify']
  );

  // Export public key to SPKI format for server storage
  const publicKeyBuffer = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

  return {
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    publicKeyBase64,
  };
}

/**
 * Store a generated keypair in IndexedDB after successful authentication.
 *
 * @param sessionId - Session ID to associate with this key
 * @param userEmail - User email for lookup
 * @param privateKey - The CryptoKey to store
 * @param publicKeyBase64 - Base64-encoded public key
 */
export async function storeKeyPair(
  sessionId: string,
  userEmail: string,
  privateKey: CryptoKey,
  publicKeyBase64: string
): Promise<void> {
  const db = await openDatabase();
  const entry: StoredKeyEntry = {
    sessionId,
    userEmail,
    privateKey,
    publicKeyBase64,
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
 * @param sessionId - Session ID to associate with this key
 * @param userEmail - User email for lookup
 * @returns Base64-encoded public key in SPKI DER format
 */
export async function generateAndStoreKeyPair(
  sessionId: string,
  userEmail: string
): Promise<string> {
  const { privateKey, publicKeyBase64 } = await generateKeyPair();
  await storeKeyPair(sessionId, userEmail, privateKey, publicKeyBase64);
  return publicKeyBase64;
}

/**
 * Get the stored private key for a session.
 */
async function getPrivateKey(sessionId: string): Promise<CryptoKey | null> {
  const db = await openDatabase();

  const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(sessionId);

    request.onerror = () => reject(new Error('Failed to retrieve signing key'));
    request.onsuccess = () => resolve(request.result);
  });

  db.close();
  return entry?.privateKey ?? null;
}

/**
 * Get the first available signing key entry from IndexedDB.
 * Used when we don't have a sessionId but know keys exist.
 */
async function getFirstKeyEntry(): Promise<StoredKeyEntry | null> {
  const db = await openDatabase();

  const entry = await new Promise<StoredKeyEntry | null>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.openCursor();

    request.onerror = () => reject(new Error('Failed to iterate signing keys'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        resolve(cursor.value as StoredKeyEntry);
      } else {
        resolve(null);
      }
    };
  });

  db.close();
  return entry;
}

/**
 * Check if a signing key exists for a session.
 */
export async function hasSigningKey(sessionId: string): Promise<boolean> {
  const key = await getPrivateKey(sessionId);
  return key !== null;
}

/**
 * Sign a request body with the stored private key.
 *
 * @param sessionId - Session ID to use for signing
 * @param body - Request body to sign (will be JSON stringified)
 * @param nonce - Unique nonce for this request (UUID)
 * @returns Base64-encoded signature
 */
export async function signRequest(
  sessionId: string,
  body: unknown,
  nonce: string
): Promise<string> {
  const privateKey = await getPrivateKey(sessionId);
  if (!privateKey) {
    throw new Error(`No signing key found for session ${sessionId}`);
  }

  // Create the data to sign: JSON.stringify(body) + nonce
  const dataToSign = JSON.stringify(body) + nonce;
  const encoder = new TextEncoder();
  const data = encoder.encode(dataToSign);

  // Sign with Ed25519
  const signature = await crypto.subtle.sign(
    {
      name: 'Ed25519',
    },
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

  // Sign with Ed25519
  const signature = await crypto.subtle.sign(
    {
      name: 'Ed25519',
    },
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
  const firstEntry = await getFirstKeyEntry();
  if (!firstEntry) {
    return null;
  }

  const nonce = crypto.randomUUID();
  const signature = await signRequestWithKey(firstEntry.privateKey, body, nonce);

  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': signature,
  };
}

/**
 * Delete the signing key for a session.
 * Call this when the session is revoked or expires.
 */
export async function deleteSigningKey(sessionId: string): Promise<void> {
  const db = await openDatabase();

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(sessionId);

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
 * Get info about the stored signing key for a session.
 */
export async function getSigningKeyInfo(
  sessionId: string
): Promise<{ publicKeyBase64: string; createdAt: string } | null> {
  const db = await openDatabase();

  const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(sessionId);

    request.onerror = () => reject(new Error('Failed to retrieve signing key'));
    request.onsuccess = () => resolve(request.result);
  });

  db.close();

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

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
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
