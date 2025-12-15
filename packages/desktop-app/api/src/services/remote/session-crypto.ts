/**
 * Session cryptography abstraction layer.
 *
 * Provides a unified interface for session signing and encryption that can be
 * implemented with either:
 * - Asymmetric crypto (Ed25519 + ECDH) for user chats
 * - Symmetric crypto (HMAC + HKDF) for public chats using API keys
 *
 * This allows the same middleware and request handling code to work with both
 * approaches while keeping the cryptographic implementations separate.
 */

import {
  CipherGCM,
  CipherGCMOptions,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  DecipherGCM,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'crypto';

// AES-GCM constants
const AES_GCM_NONCE_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;
const ENCRYPTED_PAYLOAD_ALGORITHM = 'AES-256-GCM';

/**
 * Result of signature verification
 */
export interface SignatureVerificationResult {
  valid: boolean;
  reason?: 'invalid_signature' | 'missing_signature' | 'invalid_key' | 'verification_error';
}

/**
 * Encrypted payload envelope format
 */
export interface EncryptedPayloadEnvelope {
  _aglitEncrypted: true;
  algorithm: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}

/**
 * Abstract interface for session cryptography operations.
 * Implementations handle the specific cryptographic primitives.
 */
export interface SessionCrypto {
  /**
   * Sign data and return a base64-encoded signature
   */
  sign(data: Buffer): Buffer;

  /**
   * Verify a signature against data
   */
  verify(data: Buffer, signature: Buffer): SignatureVerificationResult;

  /**
   * Encrypt plaintext and return an envelope
   */
  encrypt(plaintext: Buffer): EncryptedPayloadEnvelope;

  /**
   * Decrypt an envelope and return plaintext
   */
  decrypt(envelope: EncryptedPayloadEnvelope): Buffer;

  /**
   * Get the algorithm identifier for this crypto implementation
   */
  getAlgorithm(): 'asymmetric' | 'symmetric';

  /**
   * Get the server's public key (for asymmetric) or key hint (for symmetric)
   * Used in response headers so client knows which key material to use
   */
  getServerKeyInfo(): string;
}

/**
 * Asymmetric session crypto using Ed25519 for signing and ECDH P-256 for encryption.
 * Used for user chats with full 2FA authentication.
 */
export class AsymmetricSessionCrypto implements SessionCrypto {
  private derivedEncryptionKey: Buffer | null = null;

  constructor(
    private readonly clientSigningPublicKey: string | null, // Base64 SPKI DER
    private readonly clientEncryptionPublicKey: string, // Base64 SPKI DER
    private readonly serverEncryptionPublicKey: string, // Base64 SPKI DER
    private readonly serverEncryptionPrivateKey: string // Base64 PKCS8 DER
  ) {}

  sign(_data: Buffer): Buffer {
    // Server doesn't sign with Ed25519 - only client signs, server verifies
    throw new Error('Asymmetric signing is client-side only');
  }

  verify(data: Buffer, signature: Buffer): SignatureVerificationResult {
    if (!this.clientSigningPublicKey) {
      // Session doesn't require signing
      return { valid: true };
    }

    try {
      const publicKey = createPublicKey({
        key: Buffer.from(this.clientSigningPublicKey, 'base64'),
        format: 'der',
        type: 'spki',
      });

      const isValid = verify(null, data, publicKey, signature);
      return isValid ? { valid: true } : { valid: false, reason: 'invalid_signature' };
    } catch (error) {
      console.warn('[AsymmetricSessionCrypto] Signature verification error:', error);
      return { valid: false, reason: 'verification_error' };
    }
  }

  encrypt(plaintext: Buffer): EncryptedPayloadEnvelope {
    const key = this.getEncryptionKey();
    const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
    const cipher = createCipheriv(ENCRYPTED_PAYLOAD_ALGORITHM, key, nonce, {
      authTagLength: AES_GCM_TAG_LENGTH,
    } as CipherGCMOptions) as CipherGCM;
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      _aglitEncrypted: true,
      algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(envelope: EncryptedPayloadEnvelope): Buffer {
    const key = this.getEncryptionKey();
    const nonce = Buffer.from(envelope.nonce, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');

    const decipher = createDecipheriv(ENCRYPTED_PAYLOAD_ALGORITHM, key, nonce, {
      authTagLength: AES_GCM_TAG_LENGTH,
    } as CipherGCMOptions) as DecipherGCM;
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  getAlgorithm(): 'asymmetric' {
    return 'asymmetric';
  }

  getServerKeyInfo(): string {
    return this.serverEncryptionPublicKey;
  }

  private getEncryptionKey(): Buffer {
    if (this.derivedEncryptionKey) {
      return this.derivedEncryptionKey;
    }

    const clientPublicKey = createPublicKey({
      key: Buffer.from(this.clientEncryptionPublicKey, 'base64'),
      format: 'der',
      type: 'spki',
    });

    const serverPrivateKey = createPrivateKey({
      key: Buffer.from(this.serverEncryptionPrivateKey, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });

    const sharedSecret = diffieHellman({
      privateKey: serverPrivateKey,
      publicKey: clientPublicKey,
    });

    this.derivedEncryptionKey = createHash('sha256').update(sharedSecret).digest();
    return this.derivedEncryptionKey;
  }
}

/**
 * Symmetric session crypto using HMAC-SHA256 for signing and HKDF-derived AES-256-GCM for encryption.
 * Used for public chats where the API key serves as the shared secret.
 *
 * The API key is never transmitted in plaintext after initial session establishment.
 * Instead, it's used to derive separate signing and encryption keys via HKDF.
 */
export class SymmetricSessionCrypto implements SessionCrypto {
  private signingKey: Buffer | null = null;
  private encryptionKey: Buffer | null = null;
  private readonly keyHint: string;

  /**
   * Create a symmetric session crypto instance.
   *
   * @param apiKey - The shared API key (never transmitted after session creation)
   * @param sessionSalt - Session-specific salt (sessionId) for key derivation
   */
  constructor(
    private readonly apiKey: string,
    private readonly sessionSalt: string
  ) {
    // Key hint is first 8 chars of SHA-256(apiKey) - allows server to identify which key without exposing it
    this.keyHint = createHash('sha256').update(apiKey).digest('hex').slice(0, 8);
  }

  sign(data: Buffer): Buffer {
    const key = this.getSigningKey();
    return createHmac('sha256', key).update(data).digest();
  }

  verify(data: Buffer, signature: Buffer): SignatureVerificationResult {
    if (signature.length !== 32) {
      return { valid: false, reason: 'invalid_signature' };
    }

    try {
      const expectedSignature = this.sign(data);

      // Use timing-safe comparison to prevent timing attacks
      const isValid = timingSafeEqual(signature, expectedSignature);
      return isValid ? { valid: true } : { valid: false, reason: 'invalid_signature' };
    } catch (error) {
      console.warn('[SymmetricSessionCrypto] Signature verification error:', error);
      return { valid: false, reason: 'verification_error' };
    }
  }

  encrypt(plaintext: Buffer): EncryptedPayloadEnvelope {
    const key = this.getEncryptionKey();
    const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
    const cipher = createCipheriv(ENCRYPTED_PAYLOAD_ALGORITHM, key, nonce, {
      authTagLength: AES_GCM_TAG_LENGTH,
    } as CipherGCMOptions) as CipherGCM;
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      _aglitEncrypted: true,
      algorithm: ENCRYPTED_PAYLOAD_ALGORITHM,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    };
  }

  decrypt(envelope: EncryptedPayloadEnvelope): Buffer {
    const key = this.getEncryptionKey();
    const nonce = Buffer.from(envelope.nonce, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');

    const decipher = createDecipheriv(ENCRYPTED_PAYLOAD_ALGORITHM, key, nonce, {
      authTagLength: AES_GCM_TAG_LENGTH,
    } as CipherGCMOptions) as DecipherGCM;
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  getAlgorithm(): 'symmetric' {
    return 'symmetric';
  }

  getServerKeyInfo(): string {
    // Return the key hint so client can verify it's using the right API key
    return this.keyHint;
  }

  private getSigningKey(): Buffer {
    if (this.signingKey) {
      return this.signingKey;
    }

    // Derive signing key using HKDF
    // HKDF(apiKey, sessionSalt, "aglit-signing-v1") -> 32 bytes for HMAC-SHA256
    this.signingKey = Buffer.from(
      hkdfSync('sha256', this.apiKey, this.sessionSalt, 'aglit-signing-v1', 32)
    );
    return this.signingKey;
  }

  private getEncryptionKey(): Buffer {
    if (this.encryptionKey) {
      return this.encryptionKey;
    }

    // Derive encryption key using HKDF
    // HKDF(apiKey, sessionSalt, "aglit-encryption-v1") -> 32 bytes for AES-256-GCM
    this.encryptionKey = Buffer.from(
      hkdfSync('sha256', this.apiKey, this.sessionSalt, 'aglit-encryption-v1', 32)
    );
    return this.encryptionKey;
  }
}

/**
 * Generate ECDH P-256 keypair for asymmetric encryption.
 * Used when creating user chat sessions.
 */
export function generateECDHKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });

  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const privateKeyDer = privateKey.export({ type: 'pkcs8', format: 'der' });

  return {
    publicKey: Buffer.from(publicKeyDer).toString('base64'),
    privateKey: Buffer.from(privateKeyDer).toString('base64'),
  };
}

/**
 * Validate an ECDH P-256 public key in SPKI DER format.
 */
export function isValidECDHPublicKey(publicKeyBase64: string): boolean {
  try {
    const der = Buffer.from(publicKeyBase64, 'base64');
    createPublicKey({ key: der, format: 'der', type: 'spki' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate an Ed25519 public key in SPKI DER format.
 */
export function isValidEd25519PublicKey(publicKeyBase64: string): boolean {
  try {
    const der = Buffer.from(publicKeyBase64, 'base64');
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519';
  } catch {
    return false;
  }
}

/**
 * Check if a payload is an encrypted envelope.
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
 * Compute a key hint from an API key (first 8 chars of SHA-256 hash).
 * Used to identify which API key to use without exposing the key itself.
 */
export function computeApiKeyHint(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 8);
}
