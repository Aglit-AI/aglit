import * as crypto from 'crypto';

/**
 * Centralized helper for crypto key derivation + validation logic.
 * We keep this as a service instead of a generic util module so that
 * future key management behaviours are all routed through the same API.
 */
export class CryptoKeyService {
  /**
   * Generate subdomain hash from public key + agent ID for unique per-agent subdomains
   */
  static deriveSubdomainHash(publicKey: string, employeeId: string): string {
    // Remove PEM headers and whitespace for consistent hashing
    const keyBody = publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');

    // Combine public key and agent ID for unique hash
    const combinedData = `${keyBody}:${employeeId}`;
    const hash = crypto.createHash('sha256');
    hash.update(combinedData, 'utf8');
    return hash.digest('hex').substring(0, 40);
  }

  /**
   * Generate public key fingerprint (consistent with existing implementation)
   */
  static derivePublicKeyFingerprint(publicKey: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(publicKey, 'utf8');
    return hash.digest('hex').substring(0, 32);
  }

  /**
   * Normalize public key format for consistent processing
   */
  static normalizePublicKey(publicKey: string): string {
    return publicKey.replace(/\r\n/g, '\n').trim();
  }

  /**
   * Validate RSA public key strength (must be at least 2048 bits)
   */
  static validateKeyStrength(publicKey: string): boolean {
    try {
      // Extract the key size from the public key
      const keyBody = publicKey
        .replace(/-----BEGIN PUBLIC KEY-----/, '')
        .replace(/-----END PUBLIC KEY-----/, '')
        .replace(/\s/g, '');

      // Base64 decode and check approximate size
      // 2048-bit RSA public key is approximately 270-300 bytes when DER encoded
      const keyBytes = Buffer.from(keyBody, 'base64').length;

      // Rough validation: 2048-bit keys should be at least 270 bytes
      // 4096-bit keys are around 550 bytes
      return keyBytes >= 270;
    } catch (error) {
      console.log(`❌ Key strength validation error: ${error}`);
      return false;
    }
  }

  /**
   * Create challenge data string (subdomainHash:timestamp)
   */
  static createChallengeData(subdomainHash: string, timestamp: number): string {
    return `${subdomainHash}:${timestamp}`;
  }

  /**
   * Validate timestamp (must be within 5 minutes, not future)
   */
  static validateTimestamp(timestamp: number): { valid: boolean; error?: string } {
    const now = Date.now();
    const timestampAge = now - timestamp;

    if (timestampAge < 0) {
      return { valid: false, error: 'Timestamp is in the future' };
    }

    if (timestampAge > 5 * 60 * 1000) {
      return { valid: false, error: 'Timestamp is too old (more than 5 minutes)' };
    }

    return { valid: true };
  }

  /**
   * Generate secure random hex string
   */
  static generateRandomHex(bytes: number = 32): string {
    return crypto.randomBytes(bytes).toString('hex');
  }

  /**
   * Hash string with SHA-256
   */
  static sha256(data: string): string {
    return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
  }

  /**
   * Hash buffer with SHA-256
   */
  static sha256Buffer(data: Buffer): string {
    return crypto.createHash('sha256').update(data).digest('hex');
  }
}
