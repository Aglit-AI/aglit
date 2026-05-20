/**
 * Mobile crypto utilities for Ed25519 signing and ECDH encryption.
 *
 * Uses pure JS libraries compatible with React Native:
 * - tweetnacl: Ed25519 signing
 * - @noble/curves: ECDH P-256 key exchange
 * - @noble/hashes: SHA-256 for key derivation
 * - @noble/ciphers: AES-256-GCM encryption
 *
 * Key format compatibility with web app:
 * - Ed25519 public keys: SPKI DER format, base64 encoded
 * - ECDH P-256 public keys: SPKI DER format, base64 encoded
 * - Signatures: Raw Ed25519 signature, base64 encoded
 * - Encrypted payloads: { _aglitEncrypted, algorithm, nonce, ciphertext }
 */

import * as ExpoCrypto from 'expo-crypto';
import nacl from 'tweetnacl';
// @ts-ignore - node-forge doesn't ship types
import forge from 'node-forge';
import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha256';
import { gcm } from '@noble/ciphers/aes';

// Use expo-crypto for random bytes since crypto.getRandomValues is not available in React Native
const randomBytes = (length: number): Uint8Array => {
  return ExpoCrypto.getRandomBytes(length);
};

// Also set up nacl to use our randomBytes for its internal operations
nacl.setPRNG((x: Uint8Array, n: number) => {
  const bytes = randomBytes(n);
  for (let i = 0; i < n; i++) {
    x[i] = bytes[i];
  }
});

// Constants matching web app
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';
const AES_GCM_NONCE_LENGTH = 12;

// ============================================================================
// Base64 utilities (React Native compatible)
// ============================================================================

// Base64 character set
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Encode binary string to base64 (React Native compatible btoa)
 */
function encodeBase64(binaryString: string): string {
  let result = '';
  const len = binaryString.length;

  for (let i = 0; i < len; i += 3) {
    const a = binaryString.charCodeAt(i);
    const b = i + 1 < len ? binaryString.charCodeAt(i + 1) : 0;
    const c = i + 2 < len ? binaryString.charCodeAt(i + 2) : 0;

    const triplet = (a << 16) | (b << 8) | c;

    // First two chars are always present (we have at least 1 byte)
    result += BASE64_CHARS[(triplet >> 18) & 0x3f];
    result += BASE64_CHARS[(triplet >> 12) & 0x3f];
    // Third char: '=' if we only had 1 byte in this triplet
    result += i + 1 < len ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    // Fourth char: '=' if we had less than 3 bytes in this triplet
    result += i + 2 < len ? BASE64_CHARS[triplet & 0x3f] : '=';
  }

  return result;
}

/**
 * Decode base64 to binary string (React Native compatible atob)
 */
function decodeBase64(base64String: string): string {
  // Strip whitespace and newlines first
  let cleanedString = base64String.replace(/[\s\r\n]/g, '');

  // Add missing padding if needed (base64 must be multiple of 4)
  const remainder = cleanedString.length % 4;
  if (remainder === 2) {
    cleanedString += '==';
  } else if (remainder === 3) {
    cleanedString += '=';
  }

  // Build a lookup table for faster decoding
  const lookup: number[] = [];
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    lookup[BASE64_CHARS.charCodeAt(i)] = i;
  }

  // Calculate output length based on input and padding
  const inputLen = cleanedString.length;
  let paddingCount = 0;
  if (inputLen > 0 && cleanedString[inputLen - 1] === '=') {
    paddingCount++;
    if (inputLen > 1 && cleanedString[inputLen - 2] === '=') {
      paddingCount++;
    }
  }

  // Output bytes = (input chars / 4) * 3 - padding
  const outputLen = Math.floor(inputLen / 4) * 3 - paddingCount;
  const result = new Uint8Array(outputLen);

  let j = 0;
  for (let i = 0; i < inputLen; i += 4) {
    const a = lookup[cleanedString.charCodeAt(i)] || 0;
    const b = lookup[cleanedString.charCodeAt(i + 1)] || 0;
    const c = lookup[cleanedString.charCodeAt(i + 2)] || 0;
    const d = lookup[cleanedString.charCodeAt(i + 3)] || 0;

    const triplet = (a << 18) | (b << 12) | (c << 6) | d;

    if (j < outputLen) result[j++] = (triplet >> 16) & 0xff;
    if (j < outputLen) result[j++] = (triplet >> 8) & 0xff;
    if (j < outputLen) result[j++] = triplet & 0xff;
  }

  // Avoid spreading large arrays, which overflows the JS call stack on RN/Hermes.
  let output = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < result.length; i += chunkSize) {
    output += String.fromCharCode(...result.subarray(i, i + chunkSize));
  }
  return output;
}

export function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return encodeBase64(binary);
}

function base64ToUint8Array(value: string): Uint8Array {
  const binary = decodeBase64(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// ============================================================================
// Text encoding utilities (React Native compatible)
// ============================================================================

/**
 * Encode string to UTF-8 bytes (React Native compatible TextEncoder)
 */
function encodeUtf8(str: string): Uint8Array {
  const utf8: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let charcode = str.charCodeAt(i);
    if (charcode < 0x80) {
      utf8.push(charcode);
    } else if (charcode < 0x800) {
      utf8.push(0xc0 | (charcode >> 6), 0x80 | (charcode & 0x3f));
    } else if (charcode < 0xd800 || charcode >= 0xe000) {
      utf8.push(0xe0 | (charcode >> 12), 0x80 | ((charcode >> 6) & 0x3f), 0x80 | (charcode & 0x3f));
    } else {
      // Surrogate pair
      i++;
      charcode = 0x10000 + (((charcode & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
      utf8.push(
        0xf0 | (charcode >> 18),
        0x80 | ((charcode >> 12) & 0x3f),
        0x80 | ((charcode >> 6) & 0x3f),
        0x80 | (charcode & 0x3f)
      );
    }
  }
  return new Uint8Array(utf8);
}

/**
 * Decode UTF-8 bytes to string (React Native compatible TextDecoder)
 */
function decodeUtf8(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const byte1 = bytes[i++];
    if (byte1 < 0x80) {
      result += String.fromCharCode(byte1);
    } else if (byte1 < 0xe0) {
      const byte2 = bytes[i++];
      result += String.fromCharCode(((byte1 & 0x1f) << 6) | (byte2 & 0x3f));
    } else if (byte1 < 0xf0) {
      const byte2 = bytes[i++];
      const byte3 = bytes[i++];
      result += String.fromCharCode(
        ((byte1 & 0x0f) << 12) | ((byte2 & 0x3f) << 6) | (byte3 & 0x3f)
      );
    } else {
      const byte2 = bytes[i++];
      const byte3 = bytes[i++];
      const byte4 = bytes[i++];
      const codepoint =
        ((byte1 & 0x07) << 18) | ((byte2 & 0x3f) << 12) | ((byte3 & 0x3f) << 6) | (byte4 & 0x3f);
      // Convert to surrogate pair
      const surrogate = codepoint - 0x10000;
      result += String.fromCharCode(0xd800 + (surrogate >> 10), 0xdc00 + (surrogate & 0x3ff));
    }
  }
  return result;
}

// ============================================================================
// Ed25519 Signing (using tweetnacl)
// ============================================================================

/**
 * SPKI DER prefix for Ed25519 public keys.
 * Format: SEQUENCE { SEQUENCE { OID(ed25519) }, BIT STRING { publicKey } }
 * OID 1.3.101.112 = Ed25519
 */
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30,
  0x2a, // SEQUENCE, 42 bytes
  0x30,
  0x05, // SEQUENCE, 5 bytes (algorithm identifier)
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70, // OID 1.3.101.112 (Ed25519)
  0x03,
  0x21,
  0x00, // BIT STRING, 33 bytes, 0 unused bits
]);

/**
 * PKCS8 DER prefix for Ed25519 private keys.
 * Format: SEQUENCE { INTEGER(0), SEQUENCE { OID(ed25519) }, OCTET STRING { OCTET STRING { seed } } }
 * Total: 16 bytes prefix + 32 bytes seed = 48 bytes
 */
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30,
  0x2e, // SEQUENCE, 46 bytes
  0x02,
  0x01,
  0x00, // INTEGER 0 (version)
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
  0x20, // OCTET STRING, 32 bytes (the actual seed)
]);

export interface Ed25519KeyPair {
  /** Private key as base64 (for storage) */
  privateKeyBase64: string;
  /** Public key in SPKI DER format, base64 (for server registration) */
  publicKeyBase64: string;
}

/**
 * Generate a new Ed25519 keypair.
 * Private key is returned as base64 for secure storage.
 * Public key is in SPKI DER format (base64) matching Web Crypto API output.
 */
export function generateEd25519KeyPair(): Ed25519KeyPair {
  const keyPair = nacl.sign.keyPair();

  // Wrap public key in SPKI DER format to match Web Crypto API
  const spkiPublicKey = new Uint8Array(ED25519_SPKI_PREFIX.length + keyPair.publicKey.length);
  spkiPublicKey.set(ED25519_SPKI_PREFIX);
  spkiPublicKey.set(keyPair.publicKey, ED25519_SPKI_PREFIX.length);

  return {
    privateKeyBase64: arrayBufferToBase64(keyPair.secretKey),
    publicKeyBase64: arrayBufferToBase64(spkiPublicKey),
  };
}

/**
 * Normalize an Ed25519 private key to TweetNaCl's 64-byte format.
 * Handles multiple input formats:
 * - 64 bytes: TweetNaCl format (32-byte seed + 32-byte public key), use as-is
 * - 48 bytes: PKCS8 DER format (16-byte prefix + 32-byte seed), extract seed and derive
 * - 32 bytes: Raw seed, derive full keypair
 * - Other lengths: Try to extract 32-byte seed by finding PKCS8 structure
 */
function normalizeEd25519PrivateKey(keyBytes: Uint8Array): Uint8Array {
  if (keyBytes.length === 64) {
    // Already in TweetNaCl format
    return keyBytes;
  }

  if (keyBytes.length === 48) {
    // Standard PKCS8 format: extract the 32-byte seed (last 32 bytes)
    const seed = keyBytes.slice(16, 48);
    const keyPair = nacl.sign.keyPair.fromSeed(seed);
    return keyPair.secretKey;
  }

  if (keyBytes.length === 32) {
    // Raw seed: derive full keypair
    const keyPair = nacl.sign.keyPair.fromSeed(keyBytes);
    return keyPair.secretKey;
  }

  // For non-standard lengths, try to find the Ed25519 OID and extract seed
  // Ed25519 OID: 06 03 2b 65 70 (1.3.101.112)
  // The seed follows: 04 22 04 20 [32 bytes seed]
  const oidPattern = [0x06, 0x03, 0x2b, 0x65, 0x70];
  let seedStart = -1;

  for (let i = 0; i < keyBytes.length - oidPattern.length - 36; i++) {
    let match = true;
    for (let j = 0; j < oidPattern.length; j++) {
      if (keyBytes[i + j] !== oidPattern[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      // Found OID, look for the seed (should be: 04 22 04 20 followed by 32 bytes)
      const afterOid = i + oidPattern.length;
      if (
        keyBytes[afterOid] === 0x04 &&
        keyBytes[afterOid + 2] === 0x04 &&
        keyBytes[afterOid + 3] === 0x20
      ) {
        seedStart = afterOid + 4;
        break;
      }
    }
  }

  if (seedStart >= 0 && seedStart + 32 <= keyBytes.length) {
    const seed = keyBytes.slice(seedStart, seedStart + 32);
    const keyPair = nacl.sign.keyPair.fromSeed(seed);
    return keyPair.secretKey;
  }

  // Last resort: if length > 32, try using the last 32 bytes as seed
  if (keyBytes.length > 32) {
    console.warn(
      `[crypto] Unknown Ed25519 key format (${keyBytes.length} bytes), attempting to extract seed from last 32 bytes`
    );
    const seed = keyBytes.slice(keyBytes.length - 32);
    const keyPair = nacl.sign.keyPair.fromSeed(seed);
    return keyPair.secretKey;
  }

  throw new Error(
    `Invalid Ed25519 private key length: expected 64 (TweetNaCl), 48 (PKCS8), or 32 (seed) bytes, got ${keyBytes.length}`
  );
}

/**
 * Sign data with an Ed25519 private key.
 * Produces a detached signature (64 bytes) matching Web Crypto API.
 *
 * @param privateKeyBase64 - Base64-encoded secret key (64, 48, or 32 bytes)
 * @param data - Data to sign (string will be UTF-8 encoded)
 * @returns Base64-encoded signature
 */
export function signWithEd25519(privateKeyBase64: string, data: string): string {
  const keyBytes = base64ToUint8Array(privateKeyBase64);
  const secretKey = normalizeEd25519PrivateKey(keyBytes);
  const message = encodeUtf8(data);
  const signature = nacl.sign.detached(message, secretKey);
  return arrayBufferToBase64(signature);
}

/**
 * Sign data with an RSA-SHA256 private key (PKCS8, base64).
 *
 * @param privateKeyBase64 - Base64-encoded PKCS8 private key
 * @param data - Data to sign (string will be UTF-8 encoded)
 * @returns Base64-encoded signature
 */
export function signWithRsaSha256(privateKeyBase64: string, data: string): string {
  const der = forge.util.decode64(privateKeyBase64);
  const asn1 = forge.asn1.fromDer(der);
  const privateKey = forge.pki.privateKeyFromAsn1(asn1);
  const md = forge.md.sha256.create();
  md.update(data, 'utf8');
  const signature = privateKey.sign(md);
  return encodeBase64(signature);
}

/**
 * Sign a request body with nonce (matches web app's signRequest format).
 *
 * @param privateKeyBase64 - Base64-encoded secret key
 * @param body - Request body (will be JSON.stringify'd)
 * @param nonce - UUID nonce for this request
 * @returns Base64-encoded signature
 */
export function signRequest(
  privateKeyBase64: string,
  body: unknown,
  nonce: string,
  algorithm: 'Ed25519' | 'RSA-SHA256' = 'Ed25519'
): string {
  const dataToSign = JSON.stringify(body) + nonce;
  return algorithm === 'RSA-SHA256'
    ? signWithRsaSha256(privateKeyBase64, dataToSign)
    : signWithEd25519(privateKeyBase64, dataToSign);
}

/**
 * Sign an arbitrary string payload (used for URL signatures in WebView).
 *
 * @param privateKeyBase64 - Base64-encoded secret key
 * @param dataToSign - Raw string to sign
 * @param algorithm - Signing algorithm
 * @returns Base64-encoded signature
 */
export function signRaw(
  privateKeyBase64: string,
  dataToSign: string,
  algorithm: 'Ed25519' | 'RSA-SHA256' = 'Ed25519'
): string {
  return algorithm === 'RSA-SHA256'
    ? signWithRsaSha256(privateKeyBase64, dataToSign)
    : signWithEd25519(privateKeyBase64, dataToSign);
}

// ============================================================================
// ECDH P-256 Key Exchange (using @noble/curves)
// ============================================================================

/**
 * SPKI DER prefix for P-256 public keys.
 * Format: SEQUENCE { SEQUENCE { OID(ecPublicKey), OID(P-256) }, BIT STRING { publicKey } }
 */
const P256_SPKI_PREFIX = new Uint8Array([
  0x30,
  0x59, // SEQUENCE, 89 bytes
  0x30,
  0x13, // SEQUENCE, 19 bytes (algorithm identifier)
  0x06,
  0x07,
  0x2a,
  0x86,
  0x48,
  0xce,
  0x3d,
  0x02,
  0x01, // OID 1.2.840.10045.2.1 (ecPublicKey)
  0x06,
  0x08,
  0x2a,
  0x86,
  0x48,
  0xce,
  0x3d,
  0x03,
  0x01,
  0x07, // OID 1.2.840.10045.3.1.7 (P-256)
  0x03,
  0x42,
  0x00, // BIT STRING, 66 bytes, 0 unused bits
]);

export interface ECDHKeyPair {
  /** Private key as base64 (for storage) */
  privateKeyBase64: string;
  /** Public key in SPKI DER format, base64 (for server registration) */
  publicKeyBase64: string;
}

export interface RSAKeyPair {
  /** Private key in PKCS8 DER, base64 encoded */
  privateKeyBase64: string;
  /** Public key in SPKI DER, base64 encoded */
  publicKeyBase64: string;
}

/**
 * Generate a new RSA keypair for request signing (PKCS8 private, SPKI public).
 */
export function generateRSAKeyPair(): RSAKeyPair {
  const keypair = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const privateKeyAsn1 = forge.pki.privateKeyToAsn1(keypair.privateKey);
  const privateKeyInfo = forge.pki.wrapRsaPrivateKey(privateKeyAsn1);
  const privateKeyDer = forge.asn1.toDer(privateKeyInfo).getBytes();
  const publicKeyInfo = forge.pki.publicKeyToSubjectPublicKeyInfo(keypair.publicKey);
  const publicKeyDer = forge.asn1.toDer(publicKeyInfo).getBytes();
  return {
    privateKeyBase64: encodeBase64(privateKeyDer),
    publicKeyBase64: encodeBase64(publicKeyDer),
  };
}

/**
 * Generate a new RSA keypair asynchronously to avoid blocking the UI thread.
 */
export function generateRSAKeyPairAsync(): Promise<RSAKeyPair> {
  return new Promise((resolve, reject) => {
    forge.pki.rsa.generateKeyPair(
      { bits: 2048, e: 0x10001, workers: -1 },
      (err: unknown, keypair: unknown) => {
        if (err || !keypair) {
          reject(err ?? new Error('Failed to generate RSA keypair'));
          return;
        }
        try {
          const typedKeypair = keypair as {
            privateKey: unknown;
            publicKey: unknown;
          };
          const privateKeyAsn1 = forge.pki.privateKeyToAsn1(typedKeypair.privateKey);
          const privateKeyInfo = forge.pki.wrapRsaPrivateKey(privateKeyAsn1);
          const privateKeyDer = forge.asn1.toDer(privateKeyInfo).getBytes();
          const publicKeyInfo = forge.pki.publicKeyToSubjectPublicKeyInfo(typedKeypair.publicKey);
          const publicKeyDer = forge.asn1.toDer(publicKeyInfo).getBytes();
          resolve({
            privateKeyBase64: encodeBase64(privateKeyDer),
            publicKeyBase64: encodeBase64(publicKeyDer),
          });
        } catch (innerError) {
          reject(innerError);
        }
      }
    );
  });
}
/**
 * Generate a new ECDH P-256 keypair.
 * Private key is returned as base64 for secure storage.
 * Public key is in SPKI DER format (base64) matching Web Crypto API output.
 */
export function generateECDHKeyPair(): ECDHKeyPair {
  // Use our own randomBytes (backed by tweetnacl) instead of p256.utils.randomPrivateKey()
  // because the latter uses crypto.getRandomValues which isn't available in React Native
  const privateKey = randomBytes(32);
  const publicKey = p256.getPublicKey(privateKey, false); // Uncompressed format (65 bytes)

  // Wrap public key in SPKI DER format to match Web Crypto API
  const spkiPublicKey = new Uint8Array(P256_SPKI_PREFIX.length + publicKey.length);
  spkiPublicKey.set(P256_SPKI_PREFIX);
  spkiPublicKey.set(publicKey, P256_SPKI_PREFIX.length);

  return {
    privateKeyBase64: arrayBufferToBase64(privateKey),
    publicKeyBase64: arrayBufferToBase64(spkiPublicKey),
  };
}

export function deriveECDHPublicKeyBase64(privateKeyBase64: string): string {
  const privateKey = base64ToUint8Array(privateKeyBase64);
  if (privateKey.length !== 32) {
    throw new Error(`Invalid ECDH private key length: expected 32 bytes, got ${privateKey.length}`);
  }
  const publicKey = p256.getPublicKey(privateKey, false);
  const spkiPublicKey = new Uint8Array(P256_SPKI_PREFIX.length + publicKey.length);
  spkiPublicKey.set(P256_SPKI_PREFIX);
  spkiPublicKey.set(publicKey, P256_SPKI_PREFIX.length);
  return arrayBufferToBase64(spkiPublicKey);
}

/**
 * Extract raw P-256 public key from SPKI DER format or accept raw key.
 */
function extractP256PublicKeyFromSPKI(spkiBytes: Uint8Array): Uint8Array {
  // Full SPKI format: 26-byte prefix + 65-byte public key = 91 bytes
  if (spkiBytes.length === 91) {
    return spkiBytes.slice(26);
  }

  // Raw uncompressed public key format: 65 bytes (04 || x || y)
  if (spkiBytes.length === 65 && spkiBytes[0] === 0x04) {
    return spkiBytes;
  }

  // Compressed public key format: 33 bytes (02/03 || x)
  if (spkiBytes.length === 33 && (spkiBytes[0] === 0x02 || spkiBytes[0] === 0x03)) {
    return spkiBytes;
  }

  throw new Error(
    `Invalid P-256 key format: expected 91 (SPKI), 65 (uncompressed), or 33 (compressed) bytes, got ${spkiBytes.length}`
  );
}

/**
 * Derive a shared secret from ECDH key exchange and derive an AES key.
 *
 * @param privateKeyBase64 - Our private key (base64)
 * @param serverPublicKeyBase64 - Server's public key in SPKI format (base64)
 * @returns 256-bit AES key as Uint8Array
 */
export function deriveAESKey(privateKeyBase64: string, serverPublicKeyBase64: string): Uint8Array {
  let privateKey = base64ToUint8Array(privateKeyBase64);
  const serverSpki = base64ToUint8Array(serverPublicKeyBase64);
  const serverPublicKey = extractP256PublicKeyFromSPKI(serverSpki);

  // Handle base64 padding issues - 44 base64 chars without proper '=' padding
  // decodes to 33 bytes instead of 32. Trim the trailing zero byte if present.
  if (privateKey.length === 33 && privateKey[32] === 0) {
    console.log('[crypto] Trimming ECDH private key from 33 to 32 bytes (base64 padding issue)');
    privateKey = privateKey.slice(0, 32);
  }

  // Validate private key length
  if (privateKey.length !== 32) {
    throw new Error(`Invalid ECDH private key length: expected 32 bytes, got ${privateKey.length}`);
  }

  // Validate server public key format
  if (serverPublicKey.length !== 65 && serverPublicKey.length !== 33) {
    throw new Error(
      `Invalid server public key length: expected 65 or 33 bytes, got ${serverPublicKey.length}`
    );
  }

  // Compute ECDH shared secret
  let sharedPoint: Uint8Array;
  try {
    sharedPoint = p256.getSharedSecret(privateKey, serverPublicKey);
  } catch (error) {
    console.error('[crypto] ECDH getSharedSecret failed:', {
      privateKeyLength: privateKey.length,
      serverPublicKeyLength: serverPublicKey.length,
      serverPublicKeyFormat: serverPublicKey[0],
      error,
    });
    throw error;
  }

  // The shared secret is the x-coordinate (first 32 bytes after the prefix byte)
  // p256.getSharedSecret returns 65 bytes (04 || x || y), we need just x
  const sharedSecret = sharedPoint.slice(1, 33);

  // Hash the shared secret with SHA-256 to derive the AES key
  return sha256(sharedSecret);
}

// ============================================================================
// AES-256-GCM Encryption (using @noble/ciphers)
// ============================================================================

export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: typeof ENCRYPTED_PAYLOAD_ALGORITHM;
  nonce: string;
  ciphertext: string;
}

/**
 * Encrypt a payload using AES-256-GCM.
 * Format matches web app's encryptPayloadForSession output.
 *
 * @param aesKey - 256-bit AES key (from deriveAESKey)
 * @param payload - Payload to encrypt (will be JSON.stringify'd)
 * @returns Encrypted envelope
 */
export function encryptPayload(aesKey: Uint8Array, payload: unknown): EncryptedPayloadEnvelope {
  const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
  const plaintext = encodeUtf8(JSON.stringify(payload ?? {}));

  const cipher = gcm(aesKey, nonce);
  const ciphertext = cipher.encrypt(plaintext);

  return {
    _aglitEncrypted: true,
    algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
    nonce: arrayBufferToBase64(nonce),
    ciphertext: arrayBufferToBase64(ciphertext),
  };
}

/**
 * Decrypt a payload using AES-256-GCM.
 *
 * @param aesKey - 256-bit AES key (from deriveAESKey)
 * @param envelope - Encrypted envelope
 * @returns Decrypted payload
 */
export function decryptPayload(aesKey: Uint8Array, envelope: EncryptedPayloadEnvelope): unknown {
  const nonce = base64ToUint8Array(envelope.nonce);
  const ciphertext = base64ToUint8Array(envelope.ciphertext);

  const cipher = gcm(aesKey, nonce);
  const plaintext = cipher.decrypt(ciphertext);

  const decoded = decodeUtf8(plaintext);
  return JSON.parse(decoded);
}

/**
 * Check if a payload is an encrypted envelope.
 */
export function isEncryptedEnvelope(payload: unknown): payload is EncryptedPayloadEnvelope {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const envelope = payload as Partial<EncryptedPayloadEnvelope>;
  return envelope._aglitEncrypted === true && envelope.algorithm === ENCRYPTED_PAYLOAD_ALGORITHM;
}

// ============================================================================
// Combined key generation for 2FA setup
// ============================================================================

export interface MobileKeyBundle {
  /** Ed25519 signing key pair */
  signing: Ed25519KeyPair;
  /** ECDH P-256 encryption key pair */
  encryption: ECDHKeyPair;
}

/**
 * Generate all keys needed for mobile remote access.
 * Call this after 2FA verification completes.
 */
export function generateMobileKeyBundle(): MobileKeyBundle {
  return {
    signing: generateEd25519KeyPair(),
    encryption: generateECDHKeyPair(),
  };
}

/**
 * Generate a random UUID for request nonces.
 * Uses randomBytes from @noble/ciphers for secure randomness.
 */
export function generateNonce(): string {
  // Generate UUID v4 manually using secure random bytes
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // Version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // Variant 1

  const hex = Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}
