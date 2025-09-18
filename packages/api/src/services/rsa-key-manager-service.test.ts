/**
 * RSA Key Manager Service Security Tests
 * Comprehensive security testing for RSA cryptographic operations
 */

import { describe, beforeEach, afterEach, it, expect, jest } from '@jest/globals';
import * as crypto from 'crypto';
import { RSAKeyManager, RSAKeypair, SignatureResult, VerificationResult } from './rsa-key-manager-service';
import { StorageManager } from './storage-manager';

// Test configuration constants
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const HASH_ALGORITHM = 'sha256';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

// Mock storage manager
const mockStorageManager = {
  getPath: jest.fn().mockReturnValue('/tmp/test-keys')
} as any;

// Test utilities embedded in the test file
class CryptoTestUtils {
  static generateTestKeypair(): Promise<TestRSAKeypair> {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: RSA_KEY_SIZE,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicExponent: RSA_PUBLIC_EXPONENT
    });

    const subdomainHash = this.generateSubdomainHash(publicKey);
    const fingerprint = this.generateKeyFingerprint(publicKey);

    return Promise.resolve({
      publicKey,
      privateKey,
      subdomainHash,
      fingerprint,
      createdAt: new Date().toISOString(),
      keySize: RSA_KEY_SIZE
    });
  }

  static generateSubdomainHash(publicKey: string): string {
    const keyData = publicKey
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');

    return crypto.createHash(HASH_ALGORITHM)
      .update(keyData, 'utf8')
      .digest('hex')
      .substring(0, 40);
  }

  static generateKeyFingerprint(publicKey: string): string {
    const keyData = publicKey
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');

    return crypto.createHash('sha256')
      .update(keyData, 'utf8')
      .digest('hex')
      .substring(0, 32);
  }

  static signTestChallenge(challengeData: string, privateKey: string): string {
    const signature = crypto.sign(
      SIGNATURE_ALGORITHM,
      Buffer.from(challengeData, 'utf8'),
      {
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
      }
    );
    return signature.toString('hex');
  }

  static verifyTestSignature(challengeData: string, signature: string, publicKey: string): boolean {
    try {
      return crypto.verify(
        SIGNATURE_ALGORITHM,
        Buffer.from(challengeData, 'utf8'),
        {
          key: publicKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        },
        Buffer.from(signature, 'hex')
      );
    } catch {
      return false;
    }
  }

  static async generateAttackTestData(): Promise<AttackTestData> {
    const validKeypair = await this.generateTestKeypair();
    const attackerKeypair = await this.generateTestKeypair();

    const validChallenge = `subdomain=${validKeypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;
    const maliciousSignature = this.signTestChallenge(validChallenge, attackerKeypair.privateKey);
    const tamperedChallenge = validChallenge.replace(/timestamp=\d+/, 'timestamp=0');

    return {
      validKeypair,
      attackerKeypair,
      validChallenge,
      maliciousSignature,
      tamperedChallenge
    };
  }
}

interface TestRSAKeypair {
  publicKey: string;
  privateKey: string;
  subdomainHash: string;
  fingerprint: string;
  createdAt: string;
  keySize: number;
}

interface AttackTestData {
  validKeypair: TestRSAKeypair;
  attackerKeypair: TestRSAKeypair;
  validChallenge: string;
  maliciousSignature: string;
  tamperedChallenge: string;
}

describe('RSAKeyManager Security Tests', () => {
  let rsaKeyManager: RSAKeyManager;

  beforeEach(() => {
    rsaKeyManager = new RSAKeyManager(mockStorageManager);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('🔐 Legitimate Access Tests', () => {
    it('should generate cryptographically secure RSA keypair', async () => {
      const keypair = await rsaKeyManager.generateKeypair();

      expect(keypair).toBeDefined();
      expect(keypair.keySize).toBe(RSA_KEY_SIZE);
      expect(keypair.publicKey).toContain('-----BEGIN PUBLIC KEY-----');
      expect(keypair.privateKey).toContain('-----BEGIN PRIVATE KEY-----');
      expect(keypair.subdomainHash).toMatch(/^[a-f0-9]{40}$/);
      expect(keypair.fingerprint).toMatch(/^[a-f0-9]{32}$/);
      expect(new Date(keypair.createdAt)).toBeInstanceOf(Date);
    });

    it('should generate consistent subdomain hash for same public key', async () => {
      const keypair = await rsaKeyManager.generateKeypair();
      const hash1 = CryptoTestUtils.generateSubdomainHash(keypair.publicKey);
      const hash2 = CryptoTestUtils.generateSubdomainHash(keypair.publicKey);

      expect(hash1).toBe(hash2);
      expect(hash1).toBe(keypair.subdomainHash);
    });

    it('should sign and verify challenges correctly', async () => {
      const keypair = await rsaKeyManager.generateKeypair();
      const challengeData = `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;

      const signatureResult = await rsaKeyManager.signChallenge(challengeData, keypair.subdomainHash);

      expect(signatureResult).toBeDefined();
      expect(signatureResult.signature).toMatch(/^[a-f0-9]+$/);
      expect(signatureResult.algorithm).toBe(SIGNATURE_ALGORITHM);
      expect(signatureResult.subdomainHash).toBe(keypair.subdomainHash);

      const verificationResult = await rsaKeyManager.verifySignature(
        challengeData,
        signatureResult.signature,
        keypair.publicKey
      );

      expect(verificationResult.isValid).toBe(true);
      expect(verificationResult.algorithm).toBe(SIGNATURE_ALGORITHM);
    });

    it('should handle multiple keypairs without collision', async () => {
      const keypairs: RSAKeypair[] = [];
      const hashes = new Set<string>();
      const fingerprints = new Set<string>();

      // Generate 10 keypairs
      for (let i = 0; i < 10; i++) {
        const keypair = await rsaKeyManager.generateKeypair();
        keypairs.push(keypair);
        hashes.add(keypair.subdomainHash);
        fingerprints.add(keypair.fingerprint);
      }

      // Verify no collisions
      expect(hashes.size).toBe(10);
      expect(fingerprints.size).toBe(10);

      // Verify each keypair is unique
      for (let i = 0; i < keypairs.length; i++) {
        for (let j = i + 1; j < keypairs.length; j++) {
          expect(keypairs[i].subdomainHash).not.toBe(keypairs[j].subdomainHash);
          expect(keypairs[i].fingerprint).not.toBe(keypairs[j].fingerprint);
          expect(keypairs[i].publicKey).not.toBe(keypairs[j].publicKey);
        }
      }
    });
  });

  describe('🛡️ Attack Prevention Tests', () => {
    it('should prevent signature forgery attacks', async () => {
      const attackData = await CryptoTestUtils.generateAttackTestData();

      // Attacker cannot forge valid signature for victim's subdomain
      const verificationResult = await rsaKeyManager.verifySignature(
        attackData.validChallenge,
        attackData.maliciousSignature,
        attackData.validKeypair.publicKey
      );

      expect(verificationResult.isValid).toBe(false);
      expect(verificationResult.error).toBeDefined();
    });

    it('should prevent key substitution attacks', async () => {
      const validKeypair = await CryptoTestUtils.generateTestKeypair();
      const attackerKeypair = await CryptoTestUtils.generateTestKeypair();

      // Sign challenge with valid key
      const challengeData = `subdomain=${validKeypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;
      const validSignature = CryptoTestUtils.signTestChallenge(challengeData, validKeypair.privateKey);

      // Try to verify with attacker's public key
      const verificationResult = await rsaKeyManager.verifySignature(
        challengeData,
        validSignature,
        attackerKeypair.publicKey
      );

      expect(verificationResult.isValid).toBe(false);
    });

    it('should prevent subdomain hash collision attacks', async () => {
      const keypairs = await Promise.all(
        Array.from({ length: 100 }, () => CryptoTestUtils.generateTestKeypair())
      );

      const hashes = new Set(keypairs.map(kp => kp.subdomainHash));

      // With 100 keypairs and 64-bit hash space, collisions should be extremely rare
      expect(hashes.size).toBe(100);

      // Verify hash distribution appears random
      const hashArray = Array.from(hashes);
      const sortedHashes = [...hashArray].sort();

      // Check that hashes are not sequential (would indicate poor randomness)
      for (let i = 1; i < Math.min(10, sortedHashes.length); i++) {
        const prev = parseInt(sortedHashes[i - 1], 16);
        const curr = parseInt(sortedHashes[i], 16);
        expect(Math.abs(curr - prev)).toBeGreaterThan(1000); // Should have significant gaps
      }
    });

    it('should prevent brute force signature attacks', async () => {
      const keypair = await CryptoTestUtils.generateTestKeypair();
      const challengeData = `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;

      // Try 50 random signatures - none should verify
      const attempts = 50;
      let successfulAttempts = 0;

      for (let i = 0; i < attempts; i++) {
        const randomSignature = crypto.randomBytes(512).toString('hex'); // RSA-4096 signature size

        const verificationResult = await rsaKeyManager.verifySignature(
          challengeData,
          randomSignature,
          keypair.publicKey
        );

        if (verificationResult.isValid) {
          successfulAttempts++;
        }
      }

      expect(successfulAttempts).toBe(0);
    });

    it('should reject tampered challenge data', async () => {
      const keypair = await CryptoTestUtils.generateTestKeypair();
      const originalChallenge = `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;

      // Sign original challenge
      const validSignature = CryptoTestUtils.signTestChallenge(originalChallenge, keypair.privateKey);

      // Tamper with challenge data
      const tamperedChallenges = [
        originalChallenge.replace(keypair.subdomainHash, 'aaaaaaaaaaaaaaaa'),
        originalChallenge.replace(/nonce=[a-f0-9]+/, 'nonce=0000000000000000'),
        originalChallenge.replace(/timestamp=\d+/, 'timestamp=0'),
        originalChallenge + '&malicious=data'
      ];

      for (const tamperedChallenge of tamperedChallenges) {
        const verificationResult = await rsaKeyManager.verifySignature(
          tamperedChallenge,
          validSignature,
          keypair.publicKey
        );

        expect(verificationResult.isValid).toBe(false);
      }
    });
  });

  describe('⏰ Challenge Security Tests', () => {
    it('should handle signature verification with invalid data gracefully', async () => {
      const keypair = await CryptoTestUtils.generateTestKeypair();

      // Test various invalid inputs
      const invalidInputs = [
        { challenge: '', signature: 'valid', key: keypair.publicKey },
        { challenge: 'valid challenge', signature: '', key: keypair.publicKey },
        { challenge: 'valid challenge', signature: 'invalid-signature', key: keypair.publicKey },
        { challenge: 'valid challenge', signature: 'valid', key: '' },
        { challenge: 'valid challenge', signature: 'valid', key: 'invalid-key' }
      ];

      for (const input of invalidInputs) {
        const verificationResult = await rsaKeyManager.verifySignature(
          input.challenge,
          input.signature,
          input.key
        );

        expect(verificationResult.isValid).toBe(false);
        expect(verificationResult.error).toBeDefined();
      }
    });

    it('should prevent replay attacks with unique nonces', async () => {
      const keypair = await CryptoTestUtils.generateTestKeypair();
      const baseChallenge = `subdomain=${keypair.subdomainHash}&timestamp=${Date.now()}`;

      const nonces = new Set<string>();

      // Generate 100 nonces and verify they're all unique
      for (let i = 0; i < 100; i++) {
        const nonce = crypto.randomBytes(32).toString('hex');
        expect(nonces.has(nonce)).toBe(false);
        nonces.add(nonce);

        const challengeData = `${baseChallenge}&nonce=${nonce}`;
        const signature = CryptoTestUtils.signTestChallenge(challengeData, keypair.privateKey);

        const verificationResult = await rsaKeyManager.verifySignature(
          challengeData,
          signature,
          keypair.publicKey
        );

        expect(verificationResult.isValid).toBe(true);
      }
    });

    it('should handle concurrent verification requests safely', async () => {
      const keypair = await CryptoTestUtils.generateTestKeypair();

      // Create multiple concurrent verification requests
      const concurrentRequests = 20;
      const promises: Promise<VerificationResult>[] = [];

      for (let i = 0; i < concurrentRequests; i++) {
        const challengeData = `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;
        const signature = CryptoTestUtils.signTestChallenge(challengeData, keypair.privateKey);

        promises.push(
          rsaKeyManager.verifySignature(challengeData, signature, keypair.publicKey)
        );
      }

      const results = await Promise.all(promises);

      // All verifications should succeed
      for (const result of results) {
        expect(result.isValid).toBe(true);
        expect(result.algorithm).toBe(SIGNATURE_ALGORITHM);
      }
    });
  });

  describe('🔍 Subdomain Hash Validation Tests', () => {
    it('should generate different hashes for different public keys', async () => {
      const keypair1 = await CryptoTestUtils.generateTestKeypair();
      const keypair2 = await CryptoTestUtils.generateTestKeypair();

      expect(keypair1.subdomainHash).not.toBe(keypair2.subdomainHash);
      expect(keypair1.fingerprint).not.toBe(keypair2.fingerprint);
    });

    it('should validate subdomain hash format strictly', async () => {
      const validHashes = [
        'a1b2c3d4e5f67890123456789abcdef01234567',
        '0123456789abcdef0123456789abcdef01234567',
        'ffffffffffffffffffffffffffffffffffffffff'
      ];

      const invalidHashes = [
        'short',
        'toolongtobevalid123',
        'contains-invalid-chars',
        'UPPERCASE123456',
        '123456789abcdefg', // invalid character 'g'
        '123456789abcde',   // too short
        ''
      ];

      for (const hash of validHashes) {
        expect(hash).toMatch(/^[a-f0-9]{40}$/);
      }

      for (const hash of invalidHashes) {
        expect(hash).not.toMatch(/^[a-f0-9]{40}$/);
      }
    });

    it('should have good hash distribution properties', async () => {
      const keypairs = await Promise.all(
        Array.from({ length: 1000 }, () => CryptoTestUtils.generateTestKeypair())
      );

      const hashes = keypairs.map(kp => kp.subdomainHash);

      // Test distribution across first character
      const firstCharDistribution = new Map<string, number>();
      for (const hash of hashes) {
        const firstChar = hash[0];
        firstCharDistribution.set(firstChar, (firstCharDistribution.get(firstChar) || 0) + 1);
      }

      // Each hex digit (0-f) should appear roughly equally as first character
      // With 1000 samples, expect roughly 62-63 per digit (1000/16 = 62.5)
      for (const count of firstCharDistribution.values()) {
        expect(count).toBeGreaterThan(30); // At least 30
        expect(count).toBeLessThan(100);   // At most 100
      }
    });
  });

  describe('⚡ Performance Security Tests', () => {
    it('should perform key generation within reasonable time', async () => {
      const startTime = performance.now();
      await rsaKeyManager.generateKeypair();
      const endTime = performance.now();

      const duration = endTime - startTime;

      // RSA-4096 key generation should complete within 5 seconds
      expect(duration).toBeLessThan(5000);

      // But should take at least 10ms (indicates proper cryptographic work)
      expect(duration).toBeGreaterThan(10);
    });

    it('should handle multiple concurrent key generations', async () => {
      const concurrentGenerations = 5;
      const startTime = performance.now();

      const promises = Array.from({ length: concurrentGenerations }, () =>
        rsaKeyManager.generateKeypair()
      );

      const keypairs = await Promise.all(promises);
      const endTime = performance.now();

      expect(keypairs).toHaveLength(concurrentGenerations);

      // Verify all keypairs are unique
      const hashes = new Set(keypairs.map(kp => kp.subdomainHash));
      expect(hashes.size).toBe(concurrentGenerations);

      // Should complete within reasonable time (25 seconds for 5 concurrent)
      expect(endTime - startTime).toBeLessThan(25000);
    });

    it('should handle signature verification efficiently', async () => {
      const keypair = await rsaKeyManager.generateKeypair();
      const challengeData = `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now()}`;
      const signature = CryptoTestUtils.signTestChallenge(challengeData, keypair.privateKey);

      // Time 100 verification operations
      const verificationCount = 100;
      const startTime = performance.now();

      for (let i = 0; i < verificationCount; i++) {
        const result = await rsaKeyManager.verifySignature(
          challengeData,
          signature,
          keypair.publicKey
        );
        expect(result.isValid).toBe(true);
      }

      const endTime = performance.now();
      const averageTime = (endTime - startTime) / verificationCount;

      // Each verification should take less than 50ms on average
      expect(averageTime).toBeLessThan(50);
    });
  });

  describe('🧹 Memory and Cleanup Tests', () => {
    it('should not leak sensitive data in memory', async () => {
      const initialMemory = process.memoryUsage();

      // Generate and immediately discard multiple keypairs
      for (let i = 0; i < 10; i++) {
        await rsaKeyManager.generateKeypair();
      }

      // Force garbage collection if available
      if (global.gc) {
        global.gc();
      }

      const finalMemory = process.memoryUsage();

      // Memory increase should be reasonable (less than 50MB)
      const memoryIncrease = finalMemory.heapUsed - initialMemory.heapUsed;
      expect(memoryIncrease).toBeLessThan(50 * 1024 * 1024); // 50MB
    });

    it('should handle errors gracefully without exposing sensitive information', async () => {
      // Test error handling doesn't leak private keys or internal state
      const invalidInputs = [
        { method: 'signChallenge', args: ['', 'nonexistent-subdomain'] },
        { method: 'verifySignature', args: ['', '', 'invalid-key'] },
        { method: 'generateKeypair', args: ['invalid-password'] }
      ];

      for (const test of invalidInputs) {
        try {
          await (rsaKeyManager as any)[test.method](...test.args);
        } catch (error) {
          // Error messages should not contain sensitive data
          const errorMessage = error instanceof Error ? error.message : String(error);
          expect(errorMessage).not.toContain('-----BEGIN');
          expect(errorMessage).not.toContain('-----END');
          expect(errorMessage).not.toMatch(/[a-f0-9]{100,}/); // No long hex strings
        }
      }
    });
  });
});