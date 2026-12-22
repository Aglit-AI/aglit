import { commitKeyStorageTransaction, KeyStorageCommitError } from './key-storage-transaction';
import { isNativeCryptoContext, requireBrowserKeyGeneration } from './browser-native-context';
import { remoteRequestProofData, SEALED_REPLY_NONCE_PREFIX, signedRemoteRequestBody, REMOTE_REQUEST_PROOF_VERSION, type RemoteRequestProofContext } from './request-proof';
export { remoteRequestProofData, type RemoteRequestProofContext } from './request-proof';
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
 *
 * For browser-initiated requests (img, video), use signUrl() to append
 * signature query parameters instead of headers.
 */

export type RequestSigningRuntimeContext = {
  getStorageKey?: () => string | null | undefined;
  getRemoteSessionClientId?: () => string | null | undefined;
  getRemoteSessionToken?: () => string | null | undefined;
  isRemoteUserChat?: () => boolean;
};

let runtimeContext: RequestSigningRuntimeContext = {};
let cachedSigningStorageKey: string | null = null;

export function configureRequestSigningRuntimeContext(context: RequestSigningRuntimeContext): void {
  runtimeContext = {
    ...runtimeContext,
    ...context,
  };
  cachedDeviceKey = null;
  cachedSigningStorageKey = null;
}

const getConfiguredRemoteSessionClientId = (): string | null => {
  const value = runtimeContext.getRemoteSessionClientId?.();
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
};

const isConfiguredRemoteUserChat = (): boolean => runtimeContext.isRemoteUserChat?.() === true;

const normalizeStorageKeyPart = (value: string): string =>
  value.trim() ? `scope-v2:${encodeURIComponent(value.trim())}` : '';

const getSigningStorageKey = (): string => {
  const configured = runtimeContext.getStorageKey?.();
  const normalized = typeof configured === 'string' ? normalizeStorageKeyPart(configured) : '';
  return normalized.length > 0 ? `device-signing-key:${normalized}` : DEVICE_KEY_ID;
};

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

const installFallbackMobileSigner = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const win = window as any;
  if (typeof win.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function') {
    return;
  }

  const bridge = win.ReactNativeWebView;
  if (!bridge || typeof bridge.postMessage !== 'function') {
    return;
  }

  if (!win.__AGLIT_MOBILE_SIGN_PENDING__) {
    win.__AGLIT_MOBILE_SIGN_PENDING__ = {};
  }
  if (!win.__AGLIT_MOBILE_SIGN_COUNTER__) {
    win.__AGLIT_MOBILE_SIGN_COUNTER__ = 0;
  }

  win.__AGLIT_MOBILE_SIGN_REQUEST__ = function (payload: any) {
    return new Promise((resolve, reject) => {
      const id = String(++win.__AGLIT_MOBILE_SIGN_COUNTER__);
      win.__AGLIT_MOBILE_SIGN_PENDING__[id] = { resolve, reject };
      try {
        bridge.postMessage(
          JSON.stringify({
            type: 'signRequest',
            id,
            bodyJson: payload && payload.bodyJson ? payload.bodyJson : '{}',
            nonce: payload && payload.nonce ? payload.nonce : '',
            dataToSign: payload && payload.dataToSign ? payload.dataToSign : null,
          })
        );
      } catch (error) {
        delete win.__AGLIT_MOBILE_SIGN_PENDING__[id];
        reject(error);
      }
    });
  };

  if (typeof win.__AGLIT_HANDLE_SIGN_RESPONSE__ !== 'function') {
    win.__AGLIT_HANDLE_SIGN_RESPONSE__ = function (response: any) {
      try {
        const id = response && response.id ? String(response.id) : '';
        const entry = id ? win.__AGLIT_MOBILE_SIGN_PENDING__?.[id] : null;
        if (!entry) {
          return;
        }
        delete win.__AGLIT_MOBILE_SIGN_PENDING__[id];
        if (response && response.error) {
          entry.reject(response.error);
        } else {
          entry.resolve(response?.signature ?? null);
        }
      } catch {
        // ignore
      }
    };
  }
};

const resolveMobileSigner = (): ((payload: any) => Promise<any> | any) | undefined => {
  installFallbackMobileSigner();
  try {
    if (typeof globalThis !== 'undefined') {
      const candidate = (globalThis as any).__AGLIT_MOBILE_SIGN_REQUEST__;
      if (typeof candidate === 'function') {
        return candidate;
      }
    }
  } catch {
    // ignore
  }

  try {
    if (typeof self !== 'undefined') {
      const candidate = (self as any).__AGLIT_MOBILE_SIGN_REQUEST__;
      if (typeof candidate === 'function') {
        return candidate;
      }
    }
  } catch {
    // ignore
  }

  if (typeof window !== 'undefined') {
    const win = window as any;
    const direct = win.__AGLIT_MOBILE_SIGN_REQUEST__;
    if (typeof direct === 'function') {
      return direct;
    }
    const parentSigner = win.parent?.__AGLIT_MOBILE_SIGN_REQUEST__;
    if (typeof parentSigner === 'function') {
      return parentSigner;
    }
    const topSigner = win.top?.__AGLIT_MOBILE_SIGN_REQUEST__;
    if (typeof topSigner === 'function') {
      return topSigner;
    }
  }
  return undefined;
};

let loggedMissingMobileSigner = false;
const MOBILE_SIGNER_REQUEST_TIMEOUT_MS = 5000;

const callMobileSignerWithTimeout = async (
  mobileSigner: (payload: any) => Promise<any> | any,
  payload: any
): Promise<any> => {
  if (typeof window === 'undefined') {
    return mobileSigner(payload);
  }

  let timeoutId: number | null = null;
  // The phone hashes the whole body, so a large one needs longer.
  const timeoutMs = MOBILE_SIGNER_REQUEST_TIMEOUT_MS +
    Math.ceil((payload?.bodyJson?.length ?? 0) / 1000) * 2;
  try {
    return await Promise.race([
      mobileSigner(payload),
      new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(new Error('Mobile signing bridge timed out'));
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    // A busy phone is temporary. The name lets chat reads retry instead of giving up.
    if (error instanceof Error && error.message === 'Mobile signing bridge timed out') error.name = 'TimeoutError';
    throw error;
  } finally {
    if (timeoutId != null) {
      window.clearTimeout(timeoutId);
    }
  }
};

const waitForMobileSigner = async (
  timeoutMs = 750
): Promise<((payload: any) => Promise<any> | any) | undefined> => {
  const immediate = resolveMobileSigner();
  if (immediate) {
    return immediate;
  }

  if (typeof window === 'undefined') {
    return undefined;
  }

  const expectsMobileSigner = Boolean(
    (window as any).__AGLIT_MOBILE_CLIENT__ === true ||
    (window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true ||
    typeof (window as any).ReactNativeWebView?.postMessage === 'function'
  );
  if (!expectsMobileSigner) {
    return undefined;
  }

  await new Promise<void>(resolve => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve();
    };

    const timer = window.setTimeout(finish, timeoutMs);
    const handler = () => {
      window.clearTimeout(timer);
      finish();
    };

    window.addEventListener('aglitMobileBridgeReady', handler, { once: true });
  });

  const resolved = resolveMobileSigner();
  if (!resolved && !loggedMissingMobileSigner) {
    loggedMissingMobileSigner = true;
    const hasBridge =
      typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function' ||
      typeof (window as any).ReactNativeWebView?.postMessage === 'function';
    console.warn('[RequestSigning] Mobile signer unavailable after bridge ready', {
      hasMobileClientFlag: Boolean((window as any).__AGLIT_MOBILE_CLIENT__),
      hasBridge,
    });
  }
  return resolved;
};

const DB_NAME = 'aglit-request-signing';
const STORE_NAME = 'signing-keys';
const DB_VERSION = 2; // Bumped for device-based key storage
const INDEXED_DB_OPEN_TIMEOUT_MS = 5000;

// Fixed key for device signing key - one key per device
const DEVICE_KEY_ID = 'device-signing-key';

/**
 * In-memory cache for the device signing key.
 */
let cachedDeviceKey: CryptoKey | null = null;

/** Key entry stored in IndexedDB */
interface StoredKeyEntry {
  /** Fixed device key ID */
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
        reject(new Error(`Timed out opening signing key DB after ${INDEXED_DB_OPEN_TIMEOUT_MS}ms`))
      );
    }, INDEXED_DB_OPEN_TIMEOUT_MS);

    request.onerror = () => {
      settle(() => reject(new Error(`Failed to open IndexedDB: ${request.error?.message}`)));
    };

    request.onblocked = () => {
      settle(() => reject(new Error('Opening signing key DB was blocked by another tab')));
    };

    request.onsuccess = () => {
      settle(() => {
        cachedDb = request.result;
        // Clear cache if connection closes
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
 * @param extractable - Whether the private key should be extractable (for backup to native storage)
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
  requireBrowserKeyGeneration();
  const candidates: SigningKeyAlgorithm[] = preferredAlgorithm
    ? [preferredAlgorithm]
    : ['Ed25519', 'RSA-SHA256'];
  let lastError: unknown = null;

  for (const candidate of candidates) {
    try {
      if (candidate === 'Ed25519') {
        const generatedKeyPair = (await crypto.subtle.generateKey(
          {
            name: 'Ed25519',
          },
          extractable,
          ['sign', 'verify']
        )) as CryptoKeyPair;

        const { publicKey, privateKey } = generatedKeyPair;
        const publicKeyBuffer = await crypto.subtle.exportKey('spki', publicKey);
        const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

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
          algorithm: candidate,
        };
      }

      const generatedKeyPair = (await crypto.subtle.generateKey(RSA_SIGN_ALGORITHM, extractable, [
        'sign',
        'verify',
      ])) as CryptoKeyPair;

      const { publicKey, privateKey } = generatedKeyPair;
      const publicKeyBuffer = await crypto.subtle.exportKey('spki', publicKey);
      const publicKeyBase64 = arrayBufferToBase64(publicKeyBuffer);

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
  // Publish the new key only after its write commits. If IndexedDB cannot
  // open, retain the existing explicit fallback for this document only.
  const storageKey = getSigningStorageKey();
  const resolvedAlgorithm = algorithm ?? resolveSigningAlgorithm(privateKey);

  try {
    const db = await openDatabase();
    const entry: StoredKeyEntry = {
      id: storageKey,
      userEmail,
      privateKey,
      publicKeyBase64,
      algorithm: resolvedAlgorithm,
      createdAt: new Date().toISOString(),
    };

    await commitKeyStorageTransaction(db, STORE_NAME, store => { store.put(entry); });
  } catch (dbError) {
    // Never acknowledge an aborted write as a completed durable enrollment.
    if (dbError instanceof KeyStorageCommitError) throw dbError;
    // IndexedDB storage failed, but the key is still cached in memory.
    // Signing will work for this session, but won't persist across page reloads.
    console.warn('[RequestSigning] IndexedDB storage failed, using in-memory cache only:', dbError);
  }
  cachedDeviceKey = privateKey;
  cachedSigningStorageKey = storageKey;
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
 * Get the stored private key for this device.
 * Uses in-memory cache to avoid repeated IndexedDB lookups.
 */
async function getPrivateKey(): Promise<CryptoKey | null> {
  const storageKey = getSigningStorageKey();
  // Check cache first - this is the primary source for in-session signing
  if (cachedDeviceKey && cachedSigningStorageKey === storageKey) {
    return cachedDeviceKey;
  }

  // Try to load from IndexedDB for persistence across page reloads
  try {
    const db = await openDatabase();

    const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(storageKey);

      request.onerror = () => reject(new Error('Failed to retrieve signing key'));
      request.onsuccess = () => resolve(request.result);
    });

    const privateKey = entry?.privateKey ?? null;
    // Cache the result
    cachedDeviceKey = privateKey;
    cachedSigningStorageKey = privateKey ? storageKey : null;

    return privateKey;
  } catch (dbError) {
    // IndexedDB failed - this is common on mobile WebViews
    // Return null since we don't have a cached key either
    console.warn('[RequestSigning] IndexedDB read failed:', dbError);
    return null;
  }
}

/**
 * Check if a signing key exists for this device.
 */
export async function hasSigningKey(): Promise<boolean> {
  if (resolveMobileSigner()) return true;
  const key = await getPrivateKey();
  return key !== null;
}

/**
 * Get the device's signing key (one key per device).
 */
async function getDeviceSigningKey(): Promise<CryptoKey | null> {
  return getPrivateKey();
}

/**
 * Sign a request body with the device's stored private key.
 *
 * @param body - Request body to sign (will be JSON stringified)
 * @param nonce - Unique nonce for this request (UUID)
 * @returns Base64-encoded signature
 */
export async function signRequest(body: unknown, nonce: string, context: RemoteRequestProofContext): Promise<string> {
  const privateKey = await getPrivateKey();
  if (!privateKey) {
    throw new Error('No signing key found for this device');
  }

  // Create the data to sign: JSON.stringify(body) + nonce
  const dataToSign = await remoteRequestProofData(body, nonce, context);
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
  nonce: string,
  context: RemoteRequestProofContext
): Promise<string> {
  // Create the data to sign: JSON.stringify(body) + nonce
  const dataToSign = await remoteRequestProofData(body, nonce, context);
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
  body: unknown,
  request: RemoteRequestProofContext
): Promise<Record<string, string> | null> {
  // In the phone app the session key is native and slow, so ask for sealed replies there.
  const nonce = (isNativeCryptoContext() ? SEALED_REPLY_NONCE_PREFIX : '') +
    (typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
      : arrayBufferToBase64(crypto.getRandomValues(new Uint8Array(16))));
  const context = { ...request, version: REMOTE_REQUEST_PROOF_VERSION, timestamp: String(Date.now()) };
  const dataToSign = await remoteRequestProofData(body, nonce, context);
  let signature: string | null = null;
  const mobileSigner = await waitForMobileSigner();
  if (typeof mobileSigner === 'function') {
    const result = await callMobileSignerWithTimeout(mobileSigner, { dataToSign, nonce, bodyJson: JSON.stringify(signedRemoteRequestBody(body)) });
    signature = typeof result === 'string' ? result : result?.signature ?? null;
    if (!signature) throw new Error('Native request signing failed');
  } else {
    const privateKey = await getDeviceSigningKey();
    if (!privateKey) return null;
    const algorithm = resolveSigningAlgorithm(privateKey);
    signature = arrayBufferToBase64(await crypto.subtle.sign(
      algorithm === 'Ed25519' ? { name: 'Ed25519' } : { name: 'RSASSA-PKCS1-v1_5' },
      privateKey, new TextEncoder().encode(dataToSign)));
  }
  return {
    'x-aglit-request-version': REMOTE_REQUEST_PROOF_VERSION,
    'x-aglit-request-timestamp': context.timestamp,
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
  const storageKey = getSigningStorageKey();

  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(storageKey);

    request.onerror = () => reject(new Error('Failed to delete signing key'));
    request.onsuccess = () => resolve();
  });

  // Clear from cache
  if (cachedSigningStorageKey === storageKey) {
    cachedDeviceKey = null;
    cachedSigningStorageKey = null;
  }
}

/**
 * Delete all signing keys for a user.
 * Call this when the user logs out.
 */
export async function deleteAllSigningKeysForUser(_userEmail: string): Promise<void> {
  // With device-based storage, just delete the device key
  await deleteSigningKey();
}

/**
 * Get info about the stored device signing key.
 */
export async function getSigningKeyInfo(): Promise<{
  publicKeyBase64: string;
  createdAt: string;
  algorithm: SigningKeyAlgorithm;
} | null> {
  const native = typeof window !== 'undefined' && (window as any).__AGLIT_RESTORED_SIGNING_KEYS__;
  if (isNativeCryptoContext()) {
    if (!native?.publicKeyBase64 || !resolveMobileSigner() || !['Ed25519', 'RSA-SHA256'].includes(native.algorithm)) {
      throw Object.assign(new Error('Native signing public identity is unavailable'), { code: 'no_encryption_key' });
    }
    return { publicKeyBase64: native.publicKeyBase64, algorithm: native.algorithm, createdAt: new Date().toISOString() };
  }
  try {
    const db = await openDatabase();

    const entry = await new Promise<StoredKeyEntry | undefined>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(getSigningStorageKey());

      request.onerror = () => reject(new Error('Failed to retrieve signing key'));
      request.onsuccess = () => resolve(request.result);
    });

    if (!entry) {
      return null;
    }

    return {
      publicKeyBase64: entry.publicKeyBase64,
      createdAt: entry.createdAt,
      algorithm: entry.algorithm ?? resolveSigningAlgorithm(entry.privateKey),
    };
  } catch {
    return null;
  }
}

/**
 * PKCS8 DER prefix for Ed25519 private keys.
 * Format: SEQUENCE { INTEGER(0), SEQUENCE { OID(ed25519) }, OCTET STRING { OCTET STRING { seed } } }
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

/**
 * Import a private key and store it in IndexedDB for signing operations.
 * Supports both PKCS8 format (Web Crypto export) and raw TweetNaCl format (mobile app).
 *
 * @param userEmail - User email for reference
 * @param privateKeyBase64 - Base64-encoded private key (PKCS8 48 bytes or TweetNaCl 64 bytes)
 * @param publicKeyBase64 - Base64-encoded SPKI public key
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
    // Handle different Ed25519 key formats:
    // - 48 bytes: PKCS8 format (Web Crypto export)
    // - 64 bytes: TweetNaCl raw format (32-byte seed + 32-byte public key)
    // - 32 bytes: Raw seed only
    if (bytes.length === 64) {
      console.log('[RequestSigning] Converting TweetNaCl 64-byte format to PKCS8');
      const seed = bytes.slice(0, 32);
      const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length);
      pkcs8.set(ED25519_PKCS8_PREFIX);
      pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);
      bytes = pkcs8;
    } else if (bytes.length === 32) {
      console.log('[RequestSigning] Converting raw 32-byte seed to PKCS8');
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

  if (!isConfiguredRemoteUserChat()) {
    // Not in user-remote chat mode, no signing needed
    return url;
  }

  try {
    // Parse the URL to get the path
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url, window.location.origin);
    } catch {
      // Invalid URL, return as-is
      return url;
    }

    const clientInstanceId = getConfiguredRemoteSessionClientId();
    if (clientInstanceId && !parsedUrl.searchParams.has('clientInstanceId')) {
      parsedUrl.searchParams.set('clientInstanceId', clientInstanceId);
    }

    const nonce =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : arrayBufferToBase64(crypto.getRandomValues(new Uint8Array(16)));
    const timestamp = Date.now();
    const sessionToken = runtimeContext.getRemoteSessionToken?.();
    if (!sessionToken) throw new Error('Remote session required for signed URL');
    const dataToSign = await remoteRequestProofData({}, nonce, {
      version: REMOTE_REQUEST_PROOF_VERSION, timestamp: String(timestamp),
      method: 'GET', path: parsedUrl.toString(), sessionToken,
    });

    const mobileSigner = await waitForMobileSigner();
    if (typeof mobileSigner === 'function') {
      try {
        const signatureResult = await callMobileSignerWithTimeout(mobileSigner, {
          dataToSign,
          bodyJson: '{}',
          nonce,
        });
        const signature =
          typeof signatureResult === 'string'
            ? signatureResult
            : signatureResult && typeof signatureResult.signature === 'string'
              ? signatureResult.signature
              : null;
        if (signature) {
          parsedUrl.searchParams.set('_sig', signature);
          parsedUrl.searchParams.set('_nonce', nonce);
          parsedUrl.searchParams.set('_ts', timestamp.toString());
          parsedUrl.searchParams.set('_v', REMOTE_REQUEST_PROOF_VERSION);
          return parsedUrl.toString();
        }
        console.warn('[RequestSigning] Mobile signing bridge returned empty URL signature');
      } catch (error) {
        console.warn('[RequestSigning] Mobile URL signing failed:', error);
      }
    }

    const privateKey = await getPrivateKey();
    if (!privateKey) {
      // No signing key available - log for debugging mobile issues
      console.warn('[RequestSigning] No signing key found for device, returning unsigned URL');
      return url;
    }

    const encoder = new TextEncoder();
    const data = encoder.encode(dataToSign);

    const algorithm = resolveSigningAlgorithm(privateKey);
    const signatureBuffer = await crypto.subtle.sign(
      algorithm === 'Ed25519' ? { name: 'Ed25519' } : { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      data
    );
    const signature = arrayBufferToBase64(signatureBuffer);

    // Append signature params to URL
    parsedUrl.searchParams.set('_sig', signature);
    parsedUrl.searchParams.set('_nonce', nonce);
    parsedUrl.searchParams.set('_ts', timestamp.toString());
          parsedUrl.searchParams.set('_v', REMOTE_REQUEST_PROOF_VERSION);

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

  if (!isConfiguredRemoteUserChat()) return false;

  // Check if this is a session asset or API URL that needs signing
  return (
    url.includes('/session-assets/') || url.includes('/remote-access/') || url.includes('/api/')
  );
}
