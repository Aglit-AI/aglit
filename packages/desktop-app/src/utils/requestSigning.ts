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
 *
 * For browser-initiated requests (img, video), use signUrl() to append
 * signature query parameters instead of headers.
 */

import { getRemoteSessionId } from '../config/api';

const DB_NAME = 'aglit-request-signing';
const STORE_NAME = 'signing-keys';
const DB_VERSION = 1;

/**
 * In-memory cache for private keys to avoid repeated IndexedDB lookups.
 * Keys are cached per session ID after first retrieval.
 */
const privateKeyCache = new Map<string, CryptoKey | null>();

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

/** Cached database connection to avoid repeated open calls */
let cachedDb: IDBDatabase | null = null;

/**
 * Open the IndexedDB database for key storage.
 * Uses a cached connection when available.
 */
function openDatabase(): Promise<IDBDatabase> {
  // Return cached connection if still open
  if (cachedDb) {
    try {
      // Verify the connection is still usable by checking object stores
      if (cachedDb.objectStoreNames.contains(STORE_NAME)) {
        return Promise.resolve(cachedDb);
      }
    } catch {
      // Connection was closed, clear cache
      cachedDb = null;
    }
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      reject(new Error(`Failed to open IndexedDB: ${request.error?.message}`));
    };

    request.onsuccess = () => {
      cachedDb = request.result;
      // Clear cache if connection closes
      cachedDb.onclose = () => {
        cachedDb = null;
      };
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
 * @param extractable - Whether the private key should be extractable (for backup to native storage)
 * @returns Object with keypair and base64-encoded public key
 */
export async function generateKeyPair(extractable = false): Promise<{
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyBase64: string;
  privateKeyBase64?: string;
}> {
  // Generate Ed25519 keypair using Web Crypto API
  // extractable=true allows backup to React Native SecureStore for cross-reinstall persistence
  const generatedKeyPair = (await crypto.subtle.generateKey(
    {
      name: 'Ed25519',
    },
    extractable, // Extractable for backup to native storage
    ['sign', 'verify']
  )) as CryptoKeyPair;

  const { publicKey, privateKey } = generatedKeyPair;

  // Export public key to SPKI format for server storage
  const publicKeyBuffer = await crypto.subtle.exportKey('spki', publicKey);
  const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

  // Export private key if extractable (for backup to native storage)
  let privateKeyBase64: string | undefined;
  if (extractable) {
    const privateKeyBuffer = await crypto.subtle.exportKey('pkcs8', privateKey);
    privateKeyBase64 = arrayBufferToBase64(privateKeyBuffer);
  }

  return {
    privateKey,
    publicKey,
    publicKeyBase64,
    privateKeyBase64,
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
  // IMPORTANT: Cache the key in memory FIRST, before attempting IndexedDB storage.
  // This ensures signing works even if IndexedDB fails (common on mobile WebViews).
  // The cache is the primary source; IndexedDB is for persistence across page reloads.
  privateKeyCache.set(sessionId, privateKey);

  try {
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
  } catch (dbError) {
    // IndexedDB storage failed, but the key is still cached in memory.
    // Signing will work for this session, but won't persist across page reloads.
    console.warn('[RequestSigning] IndexedDB storage failed, using in-memory cache only:', dbError);
  }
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
 * Uses in-memory cache to avoid repeated IndexedDB lookups.
 */
async function getPrivateKey(sessionId: string): Promise<CryptoKey | null> {
  // Check cache first - this is the primary source for in-session signing
  if (privateKeyCache.has(sessionId)) {
    return privateKeyCache.get(sessionId) ?? null;
  }

  // Try to load from IndexedDB for persistence across page reloads
  try {
    const db = await openDatabase();

    const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(sessionId);

      request.onerror = () => reject(new Error('Failed to retrieve signing key'));
      request.onsuccess = () => resolve(request.result);
    });

    const privateKey = entry?.privateKey ?? null;
    // Cache the result (including null for "no key found")
    privateKeyCache.set(sessionId, privateKey);

    return privateKey;
  } catch (dbError) {
    // IndexedDB failed - this is common on mobile WebViews
    // Return null since we don't have a cached key either
    console.warn('[RequestSigning] IndexedDB read failed:', dbError);
    return null;
  }
}

/**
 * Check if a signing key exists for a session.
 */
export async function hasSigningKey(sessionId: string): Promise<boolean> {
  const key = await getPrivateKey(sessionId);
  return key !== null;
}

/**
 * Get the device's signing key (one key per device).
 */
async function getDeviceSigningKey(): Promise<CryptoKey | null> {
  try {
    const db = await openDatabase();
    const entry = await new Promise<StoredKeyEntry | null>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME], 'readonly');
      const req = tx.objectStore(STORE_NAME).openCursor();
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result?.value ?? null);
    });
    return entry?.privateKey ?? null;
  } catch {
    return null;
  }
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
  // Get the device's signing key (one per device)
  const privateKey = await getDeviceSigningKey();
  if (!privateKey) {
    return null;
  }

  const nonce = crypto.randomUUID();

  // Sign directly with the key we already have
  const dataToSign = JSON.stringify(body) + nonce;
  const encoder = new TextEncoder();
  const data = encoder.encode(dataToSign);

  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data);

  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': arrayBufferToBase64(signature),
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

  // Clear from cache
  privateKeyCache.delete(sessionId);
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

  // Clear all cached keys
  privateKeyCache.clear();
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

  if (!entry) {
    return null;
  }

  return {
    publicKeyBase64: entry.publicKeyBase64,
    createdAt: entry.createdAt,
  };
}

/**
 * PKCS8 DER prefix for Ed25519 private keys.
 * Format: SEQUENCE { INTEGER(0), SEQUENCE { OID(ed25519) }, OCTET STRING { OCTET STRING { seed } } }
 */
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, // SEQUENCE, 46 bytes
  0x02, 0x01, 0x00, // INTEGER, version 0
  0x30, 0x05, // SEQUENCE, 5 bytes (algorithm identifier)
  0x06, 0x03, 0x2b, 0x65, 0x70, // OID 1.3.101.112 (Ed25519)
  0x04, 0x22, // OCTET STRING, 34 bytes
  0x04, 0x20, // OCTET STRING, 32 bytes (the seed)
]);

/**
 * Import a private key and store it in IndexedDB for signing operations.
 * Supports both PKCS8 format (Web Crypto export) and raw TweetNaCl format (mobile app).
 *
 * @param sessionId - Session ID to associate with this key
 * @param userEmail - User email for lookup
 * @param privateKeyBase64 - Base64-encoded private key (PKCS8 48 bytes or TweetNaCl 64 bytes)
 * @param publicKeyBase64 - Base64-encoded SPKI public key
 */
export async function importAndStoreKeyPair(
  sessionId: string,
  userEmail: string,
  privateKeyBase64: string,
  publicKeyBase64: string
): Promise<void> {
  // Decode base64 to ArrayBuffer
  const binaryString = atob(privateKeyBase64);
  let bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // Handle different key formats:
  // - 48 bytes: PKCS8 format (Web Crypto export)
  // - 64 bytes: TweetNaCl raw format (32-byte seed + 32-byte public key)
  // - 32 bytes: Raw seed only
  if (bytes.length === 64) {
    // TweetNaCl format: extract seed (first 32 bytes) and wrap in PKCS8
    console.log('[RequestSigning] Converting TweetNaCl 64-byte format to PKCS8');
    const seed = bytes.slice(0, 32);
    const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length);
    pkcs8.set(ED25519_PKCS8_PREFIX);
    pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);
    bytes = pkcs8;
  } else if (bytes.length === 32) {
    // Raw seed: wrap in PKCS8
    console.log('[RequestSigning] Converting raw 32-byte seed to PKCS8');
    const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + bytes.length);
    pkcs8.set(ED25519_PKCS8_PREFIX);
    pkcs8.set(bytes, ED25519_PKCS8_PREFIX.length);
    bytes = pkcs8;
  }
  // Otherwise assume PKCS8 format (48 bytes)

  // Import the private key
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    bytes.buffer,
    { name: 'Ed25519' },
    false, // Non-extractable once imported (security)
    ['sign']
  );

  // Store in IndexedDB and cache
  await storeKeyPair(sessionId, userEmail, privateKey, publicKeyBase64);
  console.log(`[RequestSigning] Imported and stored key for session ${sessionId.slice(0, 8)}`);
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

// ============================================================================
// URL-based Request Signing
// ============================================================================
// For browser-initiated requests (img, video, etc.) that can't add headers,
// we sign the URL itself by appending query parameters.

/**
 * Sign a URL for browser-initiated requests.
 * Appends signature query parameters: _sig, _nonce, _ts
 *
 * The signature signs: path + nonce + timestamp
 * Server validates before serving the resource.
 *
 * @param url - The URL to sign (can be relative or absolute)
 * @returns The URL with signature query params, or original URL if signing fails/not needed
 */
export async function signUrl(url: string): Promise<string> {
  if (!url) return url;

  const sessionId = getRemoteSessionId();
  if (!sessionId) {
    // Not in remote session mode, no signing needed
    return url;
  }

  try {
    const privateKey = await getPrivateKey(sessionId);
    if (!privateKey) {
      // No signing key available - log for debugging mobile issues
      console.warn(
        `[RequestSigning] No signing key found for session ${sessionId}, returning unsigned URL`
      );
      return url;
    }

    // Parse the URL to get the path
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url, window.location.origin);
    } catch {
      // Invalid URL, return as-is
      return url;
    }

    const nonce = crypto.randomUUID();
    const timestamp = Date.now();
    const path = parsedUrl.pathname;

    // Sign: path + nonce + timestamp
    const dataToSign = `${path}:${nonce}:${timestamp}`;
    const encoder = new TextEncoder();
    const data = encoder.encode(dataToSign);

    const signatureBuffer = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data);
    const signature = arrayBufferToBase64(signatureBuffer);

    // Append signature params to URL
    parsedUrl.searchParams.set('_sig', signature);
    parsedUrl.searchParams.set('_nonce', nonce);
    parsedUrl.searchParams.set('_ts', timestamp.toString());

    return parsedUrl.toString();
  } catch (error) {
    console.warn('[RequestSigning] Failed to sign URL:', error);
    return url;
  }
}

/**
 * Check if a URL needs signing (is a remote session asset URL).
 */
export function urlNeedsSigning(url: string): boolean {
  if (!url) return false;

  const sessionId = getRemoteSessionId();
  if (!sessionId) return false;

  // Check if this is a session asset or API URL that needs signing
  return (
    url.includes('/session-assets/') || url.includes('/remote-access/') || url.includes('/api/')
  );
}
