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
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: 'Ed25519',
    },
    false, // Private key is NOT extractable (security feature)
    ['sign', 'verify']
  )) as CryptoKeyPair;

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
 * Generate request signing headers for a mutating request.
 *
 * @param sessionId - Session ID to use for signing
 * @param body - Request body to sign
 * @returns Headers object with nonce and signature, or null if no key
 */
export async function getSigningHeaders(
  sessionId: string,
  body: unknown
): Promise<{ 'x-aglit-request-nonce': string; 'x-aglit-request-signature': string } | null> {
  const hasKey = await hasSigningKey(sessionId);
  if (!hasKey) {
    return null;
  }

  const nonce = crypto.randomUUID();
  const signature = await signRequest(sessionId, body, nonce);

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

// ============================================================================
// Session Signature Cookie
// ============================================================================
// Instead of signing every request, generate a time-limited signature cookie
// that's refreshed periodically. This allows <img>, <video>, etc. to work
// without custom headers.

const SESSION_SIG_COOKIE_NAME = 'aglit_session_sig';
const SESSION_SIG_VALIDITY_MS = 10 * 60 * 1000; // 10 minutes
const SESSION_SIG_REFRESH_MS = 5 * 60 * 1000; // Refresh every 5 minutes

/** Current signature state */
let currentSessionSig: {
  sessionId: string;
  signature: string;
  timestamp: number;
  expiresAt: number;
} | null = null;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Generate a session signature cookie value.
 * Format: {timestamp}:{expiresAt}:{signature}
 * The signature is over: sessionId + timestamp + expiresAt
 */
export async function generateSessionSignature(sessionId: string): Promise<string | null> {
  const privateKey = await getPrivateKey(sessionId);
  if (!privateKey) {
    return null;
  }

  const timestamp = Date.now();
  const expiresAt = timestamp + SESSION_SIG_VALIDITY_MS;

  // Sign: sessionId + timestamp + expiresAt
  const dataToSign = `${sessionId}:${timestamp}:${expiresAt}`;
  const encoder = new TextEncoder();
  const data = encoder.encode(dataToSign);

  const signatureBuffer = await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, data);
  const signature = arrayBufferToBase64(signatureBuffer);

  return `${timestamp}:${expiresAt}:${signature}`;
}

/**
 * Set the session signature cookie.
 */
function setSessionSigCookie(value: string, host?: string): void {
  if (typeof document === 'undefined') return;

  const domain = host?.includes('aglit.ai') ? '.aglit.ai' : undefined;
  const secure = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const sameSite = 'Lax';

  let cookieString = `${SESSION_SIG_COOKIE_NAME}=${encodeURIComponent(value)}; path=/; SameSite=${sameSite}`;
  if (domain) {
    cookieString += `; Domain=${domain}`;
  }
  if (secure) {
    cookieString += '; Secure';
  }

  document.cookie = cookieString;
}

/**
 * Clear the session signature cookie.
 */
export function clearSessionSigCookie(): void {
  if (typeof document === 'undefined') return;

  document.cookie = `${SESSION_SIG_COOKIE_NAME}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  document.cookie = `${SESSION_SIG_COOKIE_NAME}=; path=/; Domain=.aglit.ai; expires=Thu, 01 Jan 1970 00:00:00 GMT`;

  currentSessionSig = null;
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

/**
 * Refresh the session signature cookie.
 * Call this on page load and periodically (every 5 minutes).
 * Also call on 4XX errors to regenerate immediately.
 */
export async function refreshSessionSignature(sessionId?: string): Promise<boolean> {
  const targetSessionId = sessionId ?? currentSessionSig?.sessionId;
  if (!targetSessionId) {
    return false;
  }

  try {
    const sigValue = await generateSessionSignature(targetSessionId);
    if (!sigValue) {
      return false;
    }

    const [timestampStr, expiresAtStr] = sigValue.split(':');
    const timestamp = parseInt(timestampStr, 10);
    const expiresAt = parseInt(expiresAtStr, 10);

    currentSessionSig = {
      sessionId: targetSessionId,
      signature: sigValue,
      timestamp,
      expiresAt,
    };

    // Get host for cookie domain
    const host = typeof window !== 'undefined' ? window.location.hostname : undefined;
    setSessionSigCookie(sigValue, host);

    // Schedule next refresh
    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    refreshTimer = setTimeout(() => {
      refreshSessionSignature(targetSessionId);
    }, SESSION_SIG_REFRESH_MS);

    return true;
  } catch (error) {
    console.error('[RequestSigning] Failed to refresh session signature:', error);
    return false;
  }
}

/**
 * Initialize session signature management for a session.
 * Call this after successful 2FA verification.
 */
export async function initializeSessionSignature(sessionId: string): Promise<boolean> {
  return refreshSessionSignature(sessionId);
}

/**
 * Check if the current session signature is still valid.
 */
export function isSessionSignatureValid(): boolean {
  if (!currentSessionSig) return false;
  return Date.now() < currentSessionSig.expiresAt;
}

/**
 * Get the current session signature value (for debugging).
 */
export function getCurrentSessionSignature(): typeof currentSessionSig {
  return currentSessionSig;
}
