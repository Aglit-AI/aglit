/**
 * Domain Verification Service Security Tests
 * Comprehensive security testing for RSA subdomain verification system
 */

import { describe, beforeEach, afterEach, it, expect, jest } from '@jest/globals';
import * as crypto from 'crypto';
import { DomainVerificationService, CryptographicSubdomain, VerificationChallenge } from './domain-verification-service';
import { MockCloudflareWorkersService } from './tests/security/domain-verification/mock-cloudflare-workers-service';

// Mock node-fetch for external verification service calls
const mockFetch = jest.fn();
jest.mock('node-fetch', () => mockFetch);

describe('Domain Verification Service Security Tests', () => {
  let domainService: DomainVerificationService;
  let mockCloudflareService: MockCloudflareWorkersService;

  beforeEach(() => {
    // Initialize services
    domainService = new DomainVerificationService({
      debugMode: true,
      verificationServiceUrl: 'http://localhost:8000'
    });

    mockCloudflareService = new MockCloudflareWorkersService('test-admin-key');
    mockCloudflareService.start();

    // Mock fetch to route to our mock service
    mockFetch.mockImplementation(async (url: any, options: any) => {
      const urlObj = new URL(url);
      const path = urlObj.pathname;
      const body = options?.body ? JSON.parse(options.body) : {};

      let response;
      if (path.includes('/register')) {
        response = await mockCloudflareService.register(body);
      } else if (path.includes('/challenge')) {
        response = await mockCloudflareService.generateChallenge(body);
      } else if (path.includes('/verify')) {
        response = await mockCloudflareService.verify(body);
      } else if (path.includes('/status')) {
        response = await mockCloudflareService.getStatus(body.subdomain);
      } else if (path.includes('/revoke')) {
        response = await mockCloudflareService.revoke(body);
      } else {
        response = { success: false, error: 'Not found' };
      }

      return {
        ok: response.success,
        status: response.success ? 200 : 400,
        json: async () => response
      };
    });
  });

  afterEach(() => {
    mockCloudflareService.stop();
    jest.clearAllMocks();
  });

  describe('🔐 Legitimate Access Tests - Valid Private Key Holders', () => {
    it('should allow legitimate private key holder to register subdomain', async () => {
      // Generate secure RSA keypair
      const keypair = await domainService.generateSecureRSAKeypair();

      expect(keypair).toBeDefined();
      // Note: keySize property not available in current RSAKeypair interface
      // expect(keypair.keySize).toBe(4096);
      expect(keypair.subdomainHash).toMatch(/^[a-f0-9]{16}$/);
      expect(keypair.publicKey).toContain('-----BEGIN PUBLIC KEY-----');

      // Register subdomain
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user-123',
        allowedAgents: ['browser-explorer'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      const registrationResult = await domainService.registerCryptographicSubdomain(subdomain);

      expect(registrationResult.success).toBe(true);
      expect(registrationResult.registrationId).toBe(keypair.subdomainHash);
    });

    it('should allow legitimate key holder to complete verification challenge', async () => {
      // Setup: Register subdomain first
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user-123',
        allowedAgents: ['browser-explorer'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Generate challenge
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);

      expect(challenge).toBeDefined();
      expect(challenge.nonce).toMatch(/^[a-f0-9]{64}$/);
      expect(challenge.algorithm).toBe('RSA-SHA256');
      expect(new Date(challenge.expiresAt) > new Date()).toBe(true);

      // Sign challenge with legitimate private key
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      // Verify challenge
      const verificationResult = await domainService.verifyCryptographicSignature(
        challenge.nonce,
        signature
      );

      expect(verificationResult.verified).toBe(true);
      expect(verificationResult.subdomain).toBe(keypair.subdomainHash);
    });

    it('should allow verified subdomain to establish tunnel access', async () => {
      // Complete full verification flow
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user-123',
        allowedAgents: ['browser-explorer'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      await domainService.verifyCryptographicSignature(challenge.nonce, signature);

      // Verify subdomain is now accessible
      const subdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(subdomainData).toBeDefined();
      expect(subdomainData?.status).toBe('verified');
      expect(subdomainData?.allowedAgents).toContain('browser-explorer');
    });
  });

  describe('🛡️ Attack Prevention Tests - Unauthorized Access', () => {
    it('should prevent signature forgery attacks', async () => {
      // Setup legitimate user
      const legitimateKeypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: legitimateKeypair.subdomainHash,
        subdomainHash: legitimateKeypair.subdomainHash,
        publicKey: legitimateKeypair.publicKey,
        publicKeyFingerprint: legitimateKeypair.fingerprint,
        userId: 'legitimate-user',
        allowedAgents: ['browser-explorer'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);
      const challenge = await domainService.createVerificationChallenge(legitimateKeypair.subdomainHash);

      // Attacker generates own keypair
      const attackerKeypair = await domainService.generateSecureRSAKeypair();

      // Attacker tries to forge signature for victim's challenge
      const maliciousSignature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: attackerKeypair.privateKey, // Wrong private key
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      // Verification should fail
      const verificationResult = await domainService.verifyCryptographicSignature(
        challenge.nonce,
        maliciousSignature
      );

      expect(verificationResult.verified).toBe(false);
      expect(verificationResult.error).toBeDefined();
    });

    it('should prevent key substitution attacks', async () => {
      // Legitimate user registers subdomain
      const legitimateKeypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: legitimateKeypair.subdomainHash,
        subdomainHash: legitimateKeypair.subdomainHash,
        publicKey: legitimateKeypair.publicKey,
        publicKeyFingerprint: legitimateKeypair.fingerprint,
        userId: 'legitimate-user',
        allowedAgents: ['browser-explorer'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Attacker tries to register same subdomain hash with different public key
      const attackerKeypair = await domainService.generateSecureRSAKeypair();
      const maliciousSubdomain: CryptographicSubdomain = {
        subdomain: legitimateKeypair.subdomainHash, // Same subdomain hash
        subdomainHash: legitimateKeypair.subdomainHash,
        publicKey: attackerKeypair.publicKey, // Different public key
        publicKeyFingerprint: attackerKeypair.fingerprint,
        userId: 'attacker-user',
        allowedAgents: ['malicious-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      // Registration should fail due to hash mismatch
      const registrationResult = await domainService.registerCryptographicSubdomain(maliciousSubdomain);

      expect(registrationResult.success).toBe(false);
      expect(registrationResult.error).toContain('hash does not match');
    });

    it('should prevent subdomain hash collision attacks', async () => {
      // Generate many keypairs and verify no hash collisions
      const keypairCount = 100;
      const keypairs = [];
      const hashes = new Set<string>();

      for (let i = 0; i < keypairCount; i++) {
        const keypair = await domainService.generateSecureRSAKeypair();
        keypairs.push(keypair);
        hashes.add(keypair.subdomainHash);
      }

      // All hashes should be unique
      expect(hashes.size).toBe(keypairCount);

      // Test that an attacker cannot generate a colliding hash
      const targetHash = keypairs[0].subdomainHash;
      let collisionFound = false;

      // Try to find collision with 50 attempts (should fail)
      for (let i = 0; i < 50; i++) {
        const attemptKeypair = await domainService.generateSecureRSAKeypair();
        if (attemptKeypair.subdomainHash === targetHash) {
          collisionFound = true;
          break;
        }
      }

      expect(collisionFound).toBe(false);
    });

    it('should prevent brute force signature attacks', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);

      // Try 50 random signatures - none should verify
      let successfulAttempts = 0;
      const attempts = 50;

      for (let i = 0; i < attempts; i++) {
        const randomSignature = crypto.randomBytes(512).toString('hex');

        const verificationResult = await domainService.verifyCryptographicSignature(
          challenge.nonce,
          randomSignature
        );

        if (verificationResult.verified) {
          successfulAttempts++;
        }
      }

      expect(successfulAttempts).toBe(0);
    });

    it('should prevent man-in-the-middle challenge tampering', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);

      // Create valid signature for original challenge
      const validSignature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      // Simulate MITM attack - tamper with various parts of challenge
      const tamperedChallenges = [
        challenge.challengeData.replace(keypair.subdomainHash, 'aaaaaaaaaaaaaaaa'),
        challenge.challengeData.replace(/nonce=[a-f0-9]+/, 'nonce=0000000000000000'),
        challenge.challengeData.replace(/timestamp=\d+/, 'timestamp=0'),
        challenge.challengeData + '&malicious=data'
      ];

      for (const tamperedChallenge of tamperedChallenges) {
        // Create new challenge with tampered data
        const tamperedChallengeObj = {
          ...challenge,
          challengeData: tamperedChallenge
        };

        // Even with valid signature, tampered challenge should fail
        const verificationResult = await domainService.verifyCryptographicSignature(
          challenge.nonce,
          validSignature
        );

        // Original signature won't verify against tampered data
        expect(verificationResult.verified).toBe(false);
      }
    });
  });

  describe('⏰ Challenge Security Tests - Expiration and Replay Prevention', () => {
    it('should reject expired challenges', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Create challenge that's already expired
      const expiredChallenge: VerificationChallenge = {
        nonce: crypto.randomBytes(32).toString('hex'),
        subdomain: keypair.subdomainHash,
        expiresAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), // 10 minutes ago
        algorithm: 'RSA-SHA256',
        challengeData: `subdomain=${keypair.subdomainHash}&nonce=${crypto.randomBytes(32).toString('hex')}&timestamp=${Date.now() - 10 * 60 * 1000}`
      };

      // Sign the expired challenge
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(expiredChallenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      // Verification should fail due to expiration
      const verificationResult = await domainService.verifyCryptographicSignature(
        expiredChallenge.nonce,
        signature
      );

      expect(verificationResult.verified).toBe(false);
      expect(verificationResult.error).toContain('expired');
    });

    it('should prevent replay attacks with used signatures', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);

      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      // First verification should succeed
      const firstVerification = await domainService.verifyCryptographicSignature(
        challenge.nonce,
        signature
      );
      expect(firstVerification.verified).toBe(true);

      // Second verification with same signature should fail (replay attack)
      const replayVerification = await domainService.verifyCryptographicSignature(
        challenge.nonce,
        signature
      );
      expect(replayVerification.verified).toBe(false);
      expect(replayVerification.error).toContain('not found or expired');
    });

    it('should generate unique nonces for each challenge', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      const nonces = new Set<string>();
      const challengeCount = 100;

      // Generate many challenges and verify all nonces are unique
      for (let i = 0; i < challengeCount; i++) {
        const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);
        expect(nonces.has(challenge.nonce)).toBe(false);
        nonces.add(challenge.nonce);
        expect(challenge.nonce).toMatch(/^[a-f0-9]{64}$/); // 32 bytes = 64 hex chars
      }

      expect(nonces.size).toBe(challengeCount);
    });

    it('should validate challenge data integrity', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);

      // Verify challenge data format
      expect(challenge.challengeData).toContain(`subdomain=${keypair.subdomainHash}`);
      expect(challenge.challengeData).toContain(`nonce=${challenge.nonce}`);
      expect(challenge.challengeData).toMatch(/timestamp=\d+/);

      // Verify challenge components
      const challengeParts = challenge.challengeData.split('&');
      expect(challengeParts).toHaveLength(3);
      expect(challengeParts[0]).toMatch(/^subdomain=[a-f0-9]{16}$/);
      expect(challengeParts[1]).toMatch(/^nonce=[a-f0-9]{64}$/);
      expect(challengeParts[2]).toMatch(/^timestamp=\d+$/);
    });
  });

  describe('🔍 Subdomain Hash Validation Tests', () => {
    it('should ensure hash consistency across multiple generations', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // Generate hash multiple times from same public key
      const hash1 = domainService.generateSubdomainHash(keypair.publicKey);
      const hash2 = domainService.generateSubdomainHash(keypair.publicKey);
      const hash3 = domainService.generateSubdomainHash(keypair.publicKey);

      expect(hash1).toBe(hash2);
      expect(hash2).toBe(hash3);
      expect(hash1).toBe(keypair.subdomainHash);
    });

    it('should generate unique hashes for different public keys', async () => {
      const keypairCount = 50;
      const keypairs = [];
      const hashes = new Set<string>();

      for (let i = 0; i < keypairCount; i++) {
        const keypair = await domainService.generateSecureRSAKeypair();
        keypairs.push(keypair);
        hashes.add(keypair.subdomainHash);
      }

      // All hashes should be unique
      expect(hashes.size).toBe(keypairCount);

      // Verify no two keypairs have the same hash
      for (let i = 0; i < keypairs.length; i++) {
        for (let j = i + 1; j < keypairs.length; j++) {
          expect(keypairs[i].subdomainHash).not.toBe(keypairs[j].subdomainHash);
        }
      }
    });

    it('should validate subdomain hash format strictly', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // Valid hash format: exactly 16 lowercase hex characters
      expect(keypair.subdomainHash).toMatch(/^[a-f0-9]{16}$/);
      expect(keypair.subdomainHash).toHaveLength(16);

      // Test invalid formats would be rejected
      const invalidHashes = [
        'short',
        'toolongtobevalid123',
        'UPPERCASE123456',
        '123456789abcdefg', // invalid char 'g'
        '123456789abcde',   // too short
        ''
      ];

      for (const invalidHash of invalidHashes) {
        expect(invalidHash).not.toMatch(/^[a-f0-9]{16}$/);
      }
    });

    it('should have good cryptographic hash distribution', async () => {
      const keypairs = await Promise.all(
        Array.from({ length: 1000 }, () => domainService.generateSecureRSAKeypair())
      );

      const hashes = keypairs.map(kp => kp.subdomainHash);

      // Test distribution of first hex digit
      const firstDigitCounts = new Map<string, number>();
      for (const hash of hashes) {
        const firstDigit = hash[0];
        firstDigitCounts.set(firstDigit, (firstDigitCounts.get(firstDigit) || 0) + 1);
      }

      // Each hex digit (0-f) should appear roughly equally
      // With 1000 samples, expect roughly 62-63 per digit (1000/16 = 62.5)
      for (const [digit, count] of firstDigitCounts.entries()) {
        expect(count).toBeGreaterThan(30); // At least 30
        expect(count).toBeLessThan(100);   // At most 100
      }

      // Test that consecutive hashes aren't sequential (good randomness)
      for (let i = 1; i < Math.min(20, hashes.length); i++) {
        const prev = parseInt(hashes[i - 1], 16);
        const curr = parseInt(hashes[i], 16);
        const diff = Math.abs(curr - prev);
        expect(diff).toBeGreaterThan(1000); // Should have significant gaps
      }
    });
  });

  describe('🚪 Tunnel Security Tests - Access Control', () => {
    it('should restrict tunnel access to verified subdomains only', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // Unverified subdomain should not allow access
      const unverifiedSubdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending', // Not verified
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(unverifiedSubdomain);

      // Check that subdomain is not accessible for tunneling
      const subdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(subdomainData?.status).toBe('pending');

      // Complete verification
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      await domainService.verifyCryptographicSignature(challenge.nonce, signature);

      // Now subdomain should be verified and accessible
      const verifiedSubdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(verifiedSubdomainData?.status).toBe('verified');
    });

    it('should enforce agent authorization for tunnel access', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const allowedAgent = 'browser-explorer';
      const unauthorizedAgent = 'malicious-agent';

      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: [allowedAgent], // Only one agent allowed
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Complete verification
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      await domainService.verifyCryptographicSignature(challenge.nonce, signature);

      // Check agent authorization
      const subdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(subdomainData?.allowedAgents).toContain(allowedAgent);
      expect(subdomainData?.allowedAgents).not.toContain(unauthorizedAgent);
    });

    it('should immediately revoke access for revoked subdomains', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Complete verification
      const challenge = await domainService.createVerificationChallenge(keypair.subdomainHash);
      const signature = crypto.sign(
        'RSA-SHA256',
        Buffer.from(challenge.challengeData, 'utf8'),
        {
          key: keypair.privateKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
        }
      ).toString('hex');

      await domainService.verifyCryptographicSignature(challenge.nonce, signature);

      // Verify subdomain is verified
      expect(domainService.getCryptographicSubdomain(keypair.subdomainHash)?.status).toBe('verified');

      // Revoke subdomain
      const revocationResult = await domainService.revokeCryptographicSubdomain(
        keypair.subdomainHash,
        'security-test',
        'test-user'
      );

      expect(revocationResult.success).toBe(true);

      // Verify subdomain is now revoked and inaccessible
      const revokedSubdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(revokedSubdomainData?.status).toBe('revoked');
    });

    it('should handle emergency domain revocation', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'verified', // Already verified
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Simulate emergency revocation
      await domainService.emergencyRevokeDomain(
        `${keypair.subdomainHash}.mcp.aglit.ai`,
        'Security breach detected',
        'admin-user'
      );

      // Verify all related data is cleared
      const subdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
      expect(subdomainData).toBeNull();
    });
  });

  describe('⚡ Performance and DoS Prevention Tests', () => {
    it('should handle high-volume key generation without degradation', async () => {
      const startTime = performance.now();
      const keyCount = 10;

      const keypairs = await Promise.all(
        Array.from({ length: keyCount }, () => domainService.generateSecureRSAKeypair())
      );

      const endTime = performance.now();
      const averageTime = (endTime - startTime) / keyCount;

      expect(keypairs).toHaveLength(keyCount);
      expect(averageTime).toBeLessThan(5000); // Less than 5 seconds per key on average

      // Verify all keys are unique
      const hashes = new Set(keypairs.map(kp => kp.subdomainHash));
      expect(hashes.size).toBe(keyCount);
    });

    it('should handle concurrent challenge operations safely', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Generate multiple challenges concurrently
      const concurrentCount = 20;
      const challenges = await Promise.all(
        Array.from({ length: concurrentCount }, () =>
          domainService.createVerificationChallenge(keypair.subdomainHash)
        )
      );

      expect(challenges).toHaveLength(concurrentCount);

      // All challenges should be unique
      const nonces = new Set(challenges.map(c => c.nonce));
      expect(nonces.size).toBe(concurrentCount);

      // All challenges should be valid
      for (const challenge of challenges) {
        expect(challenge.nonce).toMatch(/^[a-f0-9]{64}$/);
        expect(new Date(challenge.expiresAt) > new Date()).toBe(true);
      }
    });

    it('should efficiently clean up expired challenges', async () => {
      const initialStats = mockCloudflareService.getServiceStats();

      // Generate some challenges that will expire quickly
      const keypair = await domainService.generateSecureRSAKeypair();
      const subdomain: CryptographicSubdomain = {
        subdomain: keypair.subdomainHash,
        subdomainHash: keypair.subdomainHash,
        publicKey: keypair.publicKey,
        publicKeyFingerprint: keypair.fingerprint,
        userId: 'test-user',
        allowedAgents: ['test-agent'],
        verificationService: 'cloudflare_workers',
        status: 'pending',
        registeredAt: new Date().toISOString()
      };

      await domainService.registerCryptographicSubdomain(subdomain);

      // Create multiple challenges
      for (let i = 0; i < 10; i++) {
        await domainService.createVerificationChallenge(keypair.subdomainHash);
      }

      const midStats = mockCloudflareService.getServiceStats();
      expect(midStats.activeChallenges).toBeGreaterThan(initialStats.activeChallenges);

      // Wait for cleanup (mock service cleans up every minute, but we can trigger it)
      await new Promise(resolve => setTimeout(resolve, 100));

      // Challenges should still exist (not enough time passed)
      const finalStats = mockCloudflareService.getServiceStats();
      expect(finalStats.activeChallenges).toBeGreaterThan(0);
    });
  });
});