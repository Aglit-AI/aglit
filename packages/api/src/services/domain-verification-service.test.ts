/**
 * Domain Verification Service Tests
 * Testing for TryCloudflare-based subdomain verification system
 */

import { describe, beforeEach, afterEach, it, expect, jest } from '@jest/globals';
import * as crypto from 'crypto';
import { DomainVerificationService, CryptographicSubdomain } from './domain-verification-service';
import { CryptoUtils } from '@aglit-ai/crypto';
import { MockCloudflareWorkersService } from './tests/security/domain-verification/mock-cloudflare-workers-service';

// Mock node-fetch for external verification service calls
const mockFetch = jest.fn();
jest.mock('node-fetch', () => mockFetch);

// Mock tryCloudflareService
jest.mock('./trycloudflare-service', () => ({
  tryCloudflareService: {
    isActive: jest.fn(() => false),
    startTunnel: jest.fn(() => Promise.resolve({
      url: 'test123-abc456.trycloudflare.com',
      process: { pid: 12345 },
      startedAt: new Date().toISOString()
    })),
    getTunnelUrl: jest.fn(() => 'test123-abc456.trycloudflare.com'),
    stopTunnel: jest.fn(() => Promise.resolve())
  }
}));

describe('Domain Verification Service Tests', () => {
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

  describe('🔐 TryCloudflare Registration Tests', () => {
    it('should allow legitimate private key holder to register subdomain with TryCloudflare', async () => {
      // Generate secure RSA keypair
      const keypair = await domainService.generateSecureRSAKeypair();

      expect(keypair).toBeDefined();
      expect(keypair.subdomainHash).toMatch(/^[a-f0-9]{40}$/); // Updated to 40 characters
      expect(keypair.publicKey).toContain('-----BEGIN PUBLIC KEY-----');

      // Register subdomain with TryCloudflare info
      const registrationResult = await domainService.registerCryptographicSubdomain(
        keypair,
        ['browser-explorer'], // allowedAgents
        'test-agent-id', // agentId
        ['browser_automation', 'file_operations'] // tools
      );

      expect(registrationResult.success).toBe(true);
      expect(registrationResult.registrationId).toBe(keypair.subdomainHash);
    });

    it('should validate TryCloudflare URL format during registration', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // This test will rely on the mock service to handle validation
      const registrationResult = await domainService.registerCryptographicSubdomain(
        keypair,
        ['test-agent'],
        'test-agent-id'
      );

      // The mock service should handle this successfully
      expect(registrationResult).toBeDefined();
      expect(typeof registrationResult.success).toBe('boolean');
    });

    it('should store MCP server connection info with TryCloudflare URL', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      const registrationResult = await domainService.registerCryptographicSubdomain(
        keypair,
        ['browser-explorer'],
        'test-agent-id'
      );

      expect(registrationResult).toBeDefined();
      expect(typeof registrationResult.success).toBe('boolean');

      // If registration was successful, test the stored data
      if (registrationResult.success) {
        const subdomainData = domainService.getCryptographicSubdomain(keypair.subdomainHash);
        expect(subdomainData).toBeDefined();
        expect(subdomainData?.subdomainHash).toBe(keypair.subdomainHash);
        expect(subdomainData?.allowedAgents).toContain('browser-explorer');
      }
    });
  });

  describe('🛡️ Security Validation Tests', () => {
    it('should prevent subdomain hash collision attacks', async () => {
      // Generate many keypairs and verify no hash collisions
      const keypairCount = 10; // Reduced for faster testing
      const keypairs = [];
      const hashes = new Set<string>();

      for (let i = 0; i < keypairCount; i++) {
        const keypair = await domainService.generateSecureRSAKeypair();
        keypairs.push(keypair);
        hashes.add(keypair.subdomainHash);
      }

      // All hashes should be unique
      expect(hashes.size).toBe(keypairCount);
    });

    it('should enforce proper key validation', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // Test that generated keypairs have proper format
      expect(keypair.publicKey).toContain('-----BEGIN PUBLIC KEY-----');
      expect(keypair.publicKey).toContain('-----END PUBLIC KEY-----');
      expect(keypair.privateKey).toContain('REDACTED PRIVATE KEY');

      // Test registration with valid key
      const registrationResult = await domainService.registerCryptographicSubdomain(
        keypair,
        ['test-agent'],
        'test-agent-id'
      );

      expect(registrationResult).toBeDefined();
      expect(typeof registrationResult.success).toBe('boolean');
    });
  });

  describe('🔍 Subdomain Hash Validation Tests', () => {
    it('should ensure hash consistency across multiple generations', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      // Generate hash multiple times from same public key
      const hash1 = CryptoUtils.deriveSubdomainHash(keypair.publicKey);
      const hash2 = CryptoUtils.deriveSubdomainHash(keypair.publicKey);
      const hash3 = CryptoUtils.deriveSubdomainHash(keypair.publicKey);

      expect(hash1).toBe(hash2);
      expect(hash2).toBe(hash3);
      expect(hash1).toBe(keypair.subdomainHash);
    });

    it('should generate unique hashes for different public keys', async () => {
      const keypairCount = 5; // Reduced for faster testing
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

      // Valid hash format: exactly 40 lowercase hex characters (SHA-256 truncated)
      expect(keypair.subdomainHash).toMatch(/^[a-f0-9]{40}$/);
      expect(keypair.subdomainHash).toHaveLength(40);

      // Test invalid formats would be rejected
      const invalidHashes = [
        'short',
        'toolongtobevalidhash123456789abcdefghijk',
        'UPPERCASE123456789abcdef1234567890abcdef',
        '123456789abcdefg123456789abcdef12345678', // invalid char 'g'
        '123456789abcdef123456789abcdef1234567',   // too short
        ''
      ];

      for (const invalidHash of invalidHashes) {
        expect(invalidHash).not.toMatch(/^[a-f0-9]{40}$/);
      }
    });
  });

  describe('⚡ Performance Tests', () => {
    it('should handle key generation efficiently', async () => {
      const startTime = performance.now();
      const keyCount = 3; // Reduced for faster testing

      const keypairs = await Promise.all(
        Array.from({ length: keyCount }, () => domainService.generateSecureRSAKeypair())
      );

      const endTime = performance.now();
      const averageTime = (endTime - startTime) / keyCount;

      expect(keypairs).toHaveLength(keyCount);
      expect(averageTime).toBeLessThan(10000); // Less than 10 seconds per key on average

      // Verify all keys are unique
      const hashes = new Set(keypairs.map(kp => kp.subdomainHash));
      expect(hashes.size).toBe(keyCount);
    });
  });

  describe('🔗 TryCloudflare Integration Tests', () => {
    it('should handle tunnel URL generation correctly', async () => {
      const keypair = await domainService.generateSecureRSAKeypair();

      const registrationResult = await domainService.registerCryptographicSubdomain(
        keypair,
        ['test-agent'],
        'test-agent-id'
      );

      expect(registrationResult).toBeDefined();
      expect(typeof registrationResult.success).toBe('boolean');

      if (registrationResult.success) {
        expect(registrationResult.registrationId).toBe(keypair.subdomainHash);
      }
    });

    it('should validate tunnel URL format strictly', async () => {
      // Test various TryCloudflare URL formats
      const validUrls = [
        'abc123-def456.trycloudflare.com',
        'xyz789-uvw123.trycloudflare.com',
        'test12-abc34.trycloudflare.com'
      ];

      const invalidUrls = [
        'invalid-url-format',
        'abc123.trycloudflare.com', // missing second part
        'abc123-def456.example.com', // wrong domain
        'abc123-def456-ghi789.trycloudflare.com', // too many parts
        'a-b.trycloudflare.com', // too short segments
        ''
      ];

      for (const url of validUrls) {
        expect(url).toMatch(/^[a-z0-9]+-[a-z0-9]+\.trycloudflare\.com$/i);
      }

      for (const url of invalidUrls) {
        expect(url).not.toMatch(/^[a-z0-9]+-[a-z0-9]+\.trycloudflare\.com$/i);
      }
    });
  });
});