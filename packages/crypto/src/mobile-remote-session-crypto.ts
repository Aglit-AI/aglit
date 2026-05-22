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
import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  remoteSessionBase64ToBytes,
  remoteSessionBinaryStringToBytes,
  remoteSessionBytesToBase64,
  remoteSessionEncodeUtf8,
  type RemoteSessionEncryptedPayloadEnvelope,
} from './remote-session-crypto';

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

export function arrayBufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  return remoteSessionBytesToBase64(buffer);
}

function base64ToUint8Array(value: string): Uint8Array {
  return remoteSessionBase64ToBytes(value);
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
  const message = remoteSessionEncodeUtf8(data);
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
  return arrayBufferToBase64(remoteSessionBinaryStringToBytes(signature));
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
    privateKeyBase64: arrayBufferToBase64(remoteSessionBinaryStringToBytes(privateKeyDer)),
    publicKeyBase64: arrayBufferToBase64(remoteSessionBinaryStringToBytes(publicKeyDer)),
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
            privateKeyBase64: arrayBufferToBase64(remoteSessionBinaryStringToBytes(privateKeyDer)),
            publicKeyBase64: arrayBufferToBase64(remoteSessionBinaryStringToBytes(publicKeyDer)),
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
 * Derive a shared secret from ECDH key exchange and derive an AES key.
 *
 * @param privateKeyBase64 - Our private key (base64)
 * @param serverPublicKeyBase64 - Server's public key in SPKI format (base64)
 * @returns 256-bit AES key as Uint8Array
 */
export function deriveAESKey(privateKeyBase64: string, serverPublicKeyBase64: string): Uint8Array {
  return deriveRemoteSessionAesKeyFromEcdh({ privateKeyBase64, serverPublicKeyBase64 });
}

// ============================================================================
// AES-256-GCM Encryption (using @noble/ciphers)
// ============================================================================

export type EncryptedPayloadEnvelope = RemoteSessionEncryptedPayloadEnvelope;

/**
 * Encrypt a payload using AES-256-GCM.
 * Format matches web app's encryptPayloadForSession output.
 *
 * @param aesKey - 256-bit AES key (from deriveAESKey)
 * @param payload - Payload to encrypt (will be JSON.stringify'd)
 * @returns Encrypted envelope
 */
export function encryptPayload(aesKey: Uint8Array, payload: unknown): EncryptedPayloadEnvelope {
  return encryptRemoteSessionPayload(payload, aesKey, randomBytes);
}

/**
 * Decrypt a payload using AES-256-GCM.
 *
 * @param aesKey - 256-bit AES key (from deriveAESKey)
 * @param envelope - Encrypted envelope
 * @returns Decrypted payload
 */
export function decryptPayload(aesKey: Uint8Array, envelope: EncryptedPayloadEnvelope): unknown {
  return decryptRemoteSessionPayload(aesKey, envelope);
}

/**
 * Check if a payload is an encrypted envelope.
 */
export function isEncryptedEnvelope(payload: unknown): payload is EncryptedPayloadEnvelope {
  return isRemoteSessionEncryptedPayload(payload);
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
