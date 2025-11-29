import * as crypto from 'crypto';

/**
 * Ed25519 signature operations for request signing.
 *
 * Ed25519 is preferred over RSA for request signing because:
 * - Faster: ~20x faster than RSA-2048 for signing/verification
 * - Smaller keys: 32 bytes vs 256+ bytes for RSA
 * - Constant-time operations: resistant to timing attacks
 * - Deterministic signatures: same input always produces same output
 */

export interface Ed25519KeyPair {
  /** Raw public key bytes, base64 encoded */
  publicKey: string;
  /** Raw private key bytes, base64 encoded (only for server-side use) */
  privateKey: string;
}

export interface Ed25519SignResult {
  /** Signature bytes, base64 encoded */
  signature: string;
  /** Timestamp when signature was created */
  timestamp: string;
}

export interface Ed25519VerifyResult {
  /** Whether the signature is valid */
  isValid: boolean;
  /** Timestamp when verification was performed */
  timestamp: string;
  /** Error message if verification failed */
  error?: string;
}

/**
 * Ed25519 cryptographic operations for request signing.
 *
 * Key formats supported:
 * - Raw 32-byte keys (base64 encoded)
 * - SPKI/PKCS8 DER format (base64 encoded) - for WebCrypto compatibility
 */
export class Ed25519Operations {
  /**
   * Generate a new Ed25519 keypair.
   * Returns raw keys in base64 format.
   */
  static generateKeyPair(): Ed25519KeyPair {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    });

    return {
      publicKey: publicKey.toString('base64'),
      privateKey: privateKey.toString('base64'),
    };
  }

  /**
   * Sign data using Ed25519.
   *
   * @param data - The data to sign (will be UTF-8 encoded)
   * @param privateKey - Base64 encoded private key (PKCS8 DER format)
   * @returns Signature result with base64 encoded signature
   */
  static sign(data: string, privateKey: string): Ed25519SignResult {
    try {
      const privateKeyBuffer = Buffer.from(privateKey, 'base64');
      const keyObject = crypto.createPrivateKey({
        key: privateKeyBuffer,
        format: 'der',
        type: 'pkcs8',
      });

      const signature = crypto.sign(null, Buffer.from(data, 'utf8'), keyObject);

      return {
        signature: signature.toString('base64'),
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown signing error';
      throw new Error(`Ed25519 signing failed: ${errorMessage}`);
    }
  }

  /**
   * Verify an Ed25519 signature.
   *
   * @param data - The original data that was signed
   * @param signature - Base64 encoded signature
   * @param publicKey - Base64 encoded public key (SPKI DER format)
   * @returns Verification result
   */
  static verify(data: string, signature: string, publicKey: string): Ed25519VerifyResult {
    try {
      const publicKeyBuffer = Buffer.from(publicKey, 'base64');
      const signatureBuffer = Buffer.from(signature, 'base64');

      const keyObject = crypto.createPublicKey({
        key: publicKeyBuffer,
        format: 'der',
        type: 'spki',
      });

      const isValid = crypto.verify(null, Buffer.from(data, 'utf8'), keyObject, signatureBuffer);

      return {
        isValid,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      return {
        isValid: false,
        timestamp: new Date().toISOString(),
        error: errorMessage,
      };
    }
  }

  /**
   * Verify a signed request payload.
   *
   * The signature should be over: JSON.stringify(body) + nonce
   *
   * @param body - The request body (will be JSON stringified)
   * @param nonce - The unique nonce for this request
   * @param signature - Base64 encoded signature
   * @param publicKey - Base64 encoded public key (SPKI DER format)
   * @returns Verification result
   */
  static verifyRequest(
    body: unknown,
    nonce: string,
    signature: string,
    publicKey: string
  ): Ed25519VerifyResult {
    const dataToVerify = JSON.stringify(body) + nonce;
    return this.verify(dataToVerify, signature, publicKey);
  }

  /**
   * Validate that a public key is a valid Ed25519 key.
   *
   * @param publicKey - Base64 encoded public key
   * @returns Whether the key is valid
   */
  static isValidPublicKey(publicKey: string): boolean {
    try {
      const publicKeyBuffer = Buffer.from(publicKey, 'base64');
      const keyObject = crypto.createPublicKey({
        key: publicKeyBuffer,
        format: 'der',
        type: 'spki',
      });

      // Check that it's an Ed25519 key
      return keyObject.asymmetricKeyType === 'ed25519';
    } catch {
      return false;
    }
  }

  /**
   * Get the fingerprint of a public key (first 16 bytes of SHA-256 hash).
   * Useful for display/identification purposes.
   *
   * @param publicKey - Base64 encoded public key
   * @returns Hex encoded fingerprint
   */
  static getPublicKeyFingerprint(publicKey: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(publicKey, 'utf8');
    return hash.digest('hex').substring(0, 32);
  }
}
