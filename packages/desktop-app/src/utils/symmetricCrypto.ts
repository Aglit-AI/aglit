/**
 * Client-side symmetric cryptography utilities for public chat sessions.
 *
 * Uses the Web Crypto API to provide:
 * - HMAC-SHA256 request signing (derived from API key via HKDF)
 * - AES-256-GCM encryption/decryption (derived from API key via HKDF)
 *
 * The API key is never transmitted in plaintext after session creation.
 * Instead, it's used to derive separate signing and encryption keys via HKDF.
 *
 * Flow:
 * 1. During session creation, client sends { apiKey, cryptoEnabled: true }
 * 2. Server returns { keyHint } - first 8 chars of SHA-256(apiKey)
 * 3. Client stores API key locally and derives signing/encryption keys
 * 4. All subsequent requests are signed with HMAC and optionally encrypted
 * 5. Server derives the same keys and verifies/decrypts
 */

const DB_NAME = 'aglit-symmetric-crypto';
const STORE_NAME = 'api-keys';
const DB_VERSION = 1;

/** Cached database connection */
let cachedDb: IDBDatabase | null = null;

/** In-memory cache for derived keys */
const signingKeyCache = new Map<string, CryptoKey>();
const encryptionKeyCache = new Map<string, CryptoKey>();

/** Encrypted payload envelope format (matches server) */
export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}

/**
 * Open the IndexedDB database for API key storage.
 */
function openDatabase(): Promise<IDBDatabase> {
  if (cachedDb) {
    try {
      if (cachedDb.objectStoreNames.contains(STORE_NAME)) {
        return Promise.resolve(cachedDb);
      }
    } catch {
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
      cachedDb.onclose = () => {
        cachedDb = null;
      };
      resolve(request.result);
    };

    request.onupgradeneeded = event => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'sessionId' });
      }
    };
  });
}

/**
 * Store an API key for a session.
 * The API key is stored in IndexedDB for persistence across page reloads.
 */
export async function storeApiKey(sessionId: string, apiKey: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.put({
        sessionId,
        apiKey,
        createdAt: new Date().toISOString(),
      });
      request.onerror = () => reject(new Error('Failed to store API key'));
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.warn('[SymmetricCrypto] Failed to store API key in IndexedDB:', error);
  }
}

/**
 * Get stored API key for a session.
 */
async function getApiKey(sessionId: string): Promise<string | null> {
  try {
    const db = await openDatabase();
    const entry = await new Promise<{ apiKey: string } | undefined>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(sessionId);
      request.onerror = () => reject(new Error('Failed to retrieve API key'));
      request.onsuccess = () => resolve(request.result);
    });
    return entry?.apiKey ?? null;
  } catch (error) {
    console.warn('[SymmetricCrypto] Failed to retrieve API key from IndexedDB:', error);
    return null;
  }
}

/**
 * Delete stored API key for a session.
 */
export async function deleteApiKey(sessionId: string): Promise<void> {
  signingKeyCache.delete(sessionId);
  encryptionKeyCache.delete(sessionId);

  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(sessionId);
      request.onerror = () => reject(new Error('Failed to delete API key'));
      request.onsuccess = () => resolve();
    });
  } catch (error) {
    console.warn('[SymmetricCrypto] Failed to delete API key from IndexedDB:', error);
  }
}

/**
 * Compute key hint from API key (first 8 chars of SHA-256 hash).
 * Used to verify the client has the correct API key.
 */
export async function computeKeyHint(apiKey: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(apiKey);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return hashHex.slice(0, 8);
}

/**
 * Derive a key using HKDF from the API key.
 */
async function deriveKey(
  apiKey: string,
  sessionId: string,
  purpose: 'signing' | 'encryption'
): Promise<CryptoKey> {
  const encoder = new TextEncoder();

  // Import API key as raw key material
  const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(apiKey), 'HKDF', false, [
    'deriveKey',
  ]);

  // Derive the actual key
  const info = purpose === 'signing' ? 'aglit-signing-v1' : 'aglit-encryption-v1';

  if (purpose === 'signing') {
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode(sessionId),
        info: encoder.encode(info),
      },
      keyMaterial,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign', 'verify']
    );
  } else {
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode(sessionId),
        info: encoder.encode(info),
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }
}

/**
 * Get or derive the signing key for a session.
 */
async function getSigningKey(sessionId: string): Promise<CryptoKey | null> {
  // Check cache first
  if (signingKeyCache.has(sessionId)) {
    return signingKeyCache.get(sessionId)!;
  }

  // Get API key and derive signing key
  const apiKey = await getApiKey(sessionId);
  if (!apiKey) {
    return null;
  }

  const key = await deriveKey(apiKey, sessionId, 'signing');
  signingKeyCache.set(sessionId, key);
  return key;
}

/**
 * Get or derive the encryption key for a session.
 */
async function getEncryptionKey(sessionId: string): Promise<CryptoKey | null> {
  // Check cache first
  if (encryptionKeyCache.has(sessionId)) {
    return encryptionKeyCache.get(sessionId)!;
  }

  // Get API key and derive encryption key
  const apiKey = await getApiKey(sessionId);
  if (!apiKey) {
    return null;
  }

  const key = await deriveKey(apiKey, sessionId, 'encryption');
  encryptionKeyCache.set(sessionId, key);
  return key;
}

/**
 * Sign a request body with HMAC-SHA256.
 *
 * @param sessionId - Session ID to use for signing
 * @param body - Request body to sign (will be JSON stringified)
 * @param nonce - Unique nonce for this request
 * @returns Base64-encoded HMAC signature
 */
export async function signRequest(
  sessionId: string,
  body: unknown,
  nonce: string
): Promise<string> {
  const signingKey = await getSigningKey(sessionId);
  if (!signingKey) {
    throw new Error(`No signing key available for session ${sessionId}`);
  }

  const encoder = new TextEncoder();
  const dataToSign = JSON.stringify(body) + nonce;
  const data = encoder.encode(dataToSign);

  const signature = await crypto.subtle.sign('HMAC', signingKey, data);
  return arrayBufferToBase64(signature);
}

/**
 * Generate signing headers for a request.
 *
 * @param sessionId - Session ID to use for signing
 * @param body - Request body to sign
 * @returns Headers object with nonce and signature, or null if no key
 */
export async function getSigningHeaders(
  sessionId: string,
  body: unknown
): Promise<{ 'x-aglit-request-nonce': string; 'x-aglit-request-signature': string } | null> {
  const signingKey = await getSigningKey(sessionId);
  if (!signingKey) {
    return null;
  }

  const nonce = crypto.randomUUID();
  const encoder = new TextEncoder();
  const dataToSign = JSON.stringify(body) + nonce;
  const data = encoder.encode(dataToSign);

  const signature = await crypto.subtle.sign('HMAC', signingKey, data);

  return {
    'x-aglit-request-nonce': nonce,
    'x-aglit-request-signature': arrayBufferToBase64(signature),
  };
}

/**
 * Encrypt a request body with AES-256-GCM.
 *
 * @param sessionId - Session ID to use for encryption
 * @param body - Request body to encrypt
 * @returns Encrypted payload envelope
 */
export async function encryptBody(
  sessionId: string,
  body: unknown
): Promise<EncryptedPayloadEnvelope> {
  const encryptionKey = await getEncryptionKey(sessionId);
  if (!encryptionKey) {
    throw new Error(`No encryption key available for session ${sessionId}`);
  }

  const encoder = new TextEncoder();
  const plaintext = encoder.encode(JSON.stringify(body));

  // Generate random 12-byte nonce for AES-GCM
  const nonce = crypto.getRandomValues(new Uint8Array(12));

  const ciphertextWithTag = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    encryptionKey,
    plaintext
  );

  // Web Crypto API appends the auth tag to the ciphertext
  // Split it out to match the server's format
  const ciphertextArray = new Uint8Array(ciphertextWithTag);
  const ciphertext = ciphertextArray.slice(0, -16);
  const tag = ciphertextArray.slice(-16);

  return {
    _aglitEncrypted: true,
    algorithm: 'AES-256-GCM',
    nonce: arrayBufferToBase64(nonce),
    ciphertext: arrayBufferToBase64(ciphertext),
    tag: arrayBufferToBase64(tag),
  };
}

/**
 * Decrypt a response body encrypted with AES-256-GCM.
 *
 * @param sessionId - Session ID to use for decryption
 * @param envelope - Encrypted payload envelope
 * @returns Decrypted body
 */
export async function decryptBody<T = unknown>(
  sessionId: string,
  envelope: EncryptedPayloadEnvelope
): Promise<T> {
  const encryptionKey = await getEncryptionKey(sessionId);
  if (!encryptionKey) {
    throw new Error(`No encryption key available for session ${sessionId}`);
  }

  const nonce = base64ToArrayBuffer(envelope.nonce);
  const ciphertext = base64ToArrayBuffer(envelope.ciphertext);
  const tag = base64ToArrayBuffer(envelope.tag);

  // Web Crypto API expects ciphertext + tag concatenated
  const ciphertextWithTag = new Uint8Array(ciphertext.byteLength + tag.byteLength);
  ciphertextWithTag.set(new Uint8Array(ciphertext), 0);
  ciphertextWithTag.set(new Uint8Array(tag), ciphertext.byteLength);

  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    encryptionKey,
    ciphertextWithTag
  );

  const decoder = new TextDecoder();
  return JSON.parse(decoder.decode(plaintext));
}

/**
 * Check if a response is an encrypted payload.
 */
export function isEncryptedPayload(payload: unknown): payload is EncryptedPayloadEnvelope {
  if (typeof payload !== 'object' || payload === null) {
    return false;
  }
  const p = payload as Record<string, unknown>;
  return (
    p._aglitEncrypted === true &&
    typeof p.algorithm === 'string' &&
    typeof p.nonce === 'string' &&
    typeof p.ciphertext === 'string' &&
    typeof p.tag === 'string'
  );
}

/**
 * Check if symmetric crypto is available for a session.
 */
export async function hasCryptoKey(sessionId: string): Promise<boolean> {
  const apiKey = await getApiKey(sessionId);
  return apiKey !== null;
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

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}
