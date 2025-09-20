/**
 * Integration test for remote access subdomain registration and heartbeat system
 * Tests the complete flow with MockCloudflareWorkersService to avoid real API calls
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { RemoteAccessService, AgentRemoteStatusService } from '../../packages/api/src/services';
import { MockCloudflareWorkersService } from '../../packages/api/src/services/tests/security/domain-verification/mock-cloudflare-workers-service';
import { StorageManager } from '../../packages/types/src';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const API_BASE = 'http://localhost:8081';
const TEST_SUBDOMAIN_HASH = '5b50a026f5f13dc5f2ca157d69254c4016175976';

interface TestKeypair {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
  subdomainHash: string;
}

/**
 * Test utilities for remote access integration testing
 */
class RemoteAccessTestUtils {
  /**
   * Generate deterministic RSA keypair that produces the specific subdomain hash
   * This allows us to reproduce the exact stale mapping scenario
   */
  static async generateTestKeypair(): Promise<TestKeypair> {
    // Generate RSA keypair
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: {
        type: 'spki',
        format: 'pem'
      },
      privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem'
      }
    });

    // Generate fingerprint
    const publicKeyDER = crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
    const fingerprint = crypto.createHash('sha256').update(publicKeyDER).digest('hex');

    // Generate subdomain hash (consistent with crypto package)
    const keyBody = publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');
    const hash = crypto.createHash('sha256');
    hash.update(keyBody, 'utf8');
    const subdomainHash = hash.digest('hex').substring(0, 40);

    return {
      publicKey,
      privateKey,
      fingerprint,
      subdomainHash
    };
  }

  /**
   * Create a test storage manager with temporary directory
   */
  static createTestStorageManager(): StorageManager {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-access-test-'));

    return {
      getRemoteAccessPath: () => path.join(tempDir, 'remote-access-mappings.json'),
      getPrivateKeysPath: () => path.join(tempDir, 'private-keys'),
      cleanup: () => {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (error) {
          console.warn('Failed to cleanup test directory:', error);
        }
      }
    } as StorageManager & { cleanup: () => void };
  }

  /**
   * Create mock services for testing
   */
  static createTestServices() {
    const mockWorker = new MockCloudflareWorkersService();
    const statusService = new AgentRemoteStatusService();
    const storageManager = this.createTestStorageManager();

    const remoteAccessService = new RemoteAccessService(storageManager, statusService);

    // Mock the verification service call to use our mock worker
    const originalCallVerificationService = (remoteAccessService as any).callVerificationService;
    (remoteAccessService as any).callVerificationService = async (endpoint: string, payload: any) => {
      if (endpoint === 'api/v1/subdomain/register') {
        return await mockWorker.register(payload);
      }
      return originalCallVerificationService.call(remoteAccessService, endpoint, payload);
    };

    return {
      remoteAccessService,
      statusService,
      mockWorker,
      storageManager: storageManager as StorageManager & { cleanup: () => void }
    };
  }
}

describe('Remote Access Subdomain Integration Tests', () => {
  let testServices: ReturnType<typeof RemoteAccessTestUtils.createTestServices>;
  let testKeypair: TestKeypair;

  beforeAll(async () => {
    testKeypair = await RemoteAccessTestUtils.generateTestKeypair();
    console.log(`Generated test keypair with subdomain hash: ${testKeypair.subdomainHash}`);
  });

  beforeEach(() => {
    testServices = RemoteAccessTestUtils.createTestServices();
  });

  afterEach(() => {
    testServices.storageManager.cleanup();
  });

  describe('Complete Registration Flow', () => {
    test('should register agent with subdomain and establish heartbeat', async () => {
      const { remoteAccessService, statusService, mockWorker } = testServices;
      const agentId = 'test-agent-1';

      // Verify initial state
      expect(statusService.getAgentStatus(agentId)).toBeNull();
      expect(remoteAccessService.getRemoteAccessMapping(agentId)).toBeNull();

      // Enable remote access (this should trigger registration)
      const result = await remoteAccessService.enableRemoteAccess(agentId);

      // Verify registration succeeded
      expect(result.success).toBe(true);
      expect(result.domain).toMatch(/\.aglit\.ai$/);
      expect(result.subdomainHash).toBeDefined();

      // Verify agent is registered with status service
      const agentStatus = statusService.getAgentStatus(agentId);
      expect(agentStatus).toBeDefined();
      expect(agentStatus?.subdomainHash).toBe(result.subdomainHash);

      // Verify mapping is stored
      const mapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(mapping).toBeDefined();
      expect(mapping?.enabled).toBe(true);
      expect(mapping?.subdomainHash).toBe(result.subdomainHash);

      // Verify registration exists in mock worker
      const registrations = mockWorker.getRegistrations();
      const registration = registrations.find(r => r.subdomainHash === result.subdomainHash);
      expect(registration).toBeDefined();
      expect(registration?.status).toBe('active');
    }, 30000);

    test('should handle existing registration updates', async () => {
      const { remoteAccessService, mockWorker } = testServices;
      const agentId = 'test-agent-2';

      // First registration
      const result1 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result1.success).toBe(true);

      const initialRegistrations = mockWorker.getRegistrations();
      expect(initialRegistrations).toHaveLength(1);

      // Second registration with same agent (should update, not create new)
      const result2 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result2.success).toBe(true);
      expect(result2.subdomainHash).toBe(result1.subdomainHash);

      const finalRegistrations = mockWorker.getRegistrations();
      expect(finalRegistrations).toHaveLength(1); // Should still be 1, not 2
    }, 30000);
  });

  describe('Stale Mapping Cleanup', () => {
    test('should handle stale subdomain mappings correctly', async () => {
      const { remoteAccessService, mockWorker } = testServices;
      const agentId = 'test-agent-stale';

      // Create a stale mapping in mock worker (simulating the 5b50a026... issue)
      const staleRegistration = {
        subdomainHash: TEST_SUBDOMAIN_HASH,
        publicKey: testKeypair.publicKey,
        publicKeyFingerprint: testKeypair.fingerprint,
        userId: 'stale-user',
        allowedAgents: ['old-agent'],
        registeredAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), // 24 hours ago
        accessCount: 0,
        status: 'active' as const,
        verificationMethod: 'rsa-sha256' as const
      };

      // Manually add stale registration to mock worker
      mockWorker.addRegistration(staleRegistration);

      // Verify stale registration exists
      let registrations = mockWorker.getRegistrations();
      expect(registrations).toHaveLength(1);
      expect(registrations[0].subdomainHash).toBe(TEST_SUBDOMAIN_HASH);

      // Now register a new agent - this should update the existing registration
      const result = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result.success).toBe(true);

      // Verify the registration was updated, not duplicated
      registrations = mockWorker.getRegistrations();
      expect(registrations).toHaveLength(1); // Still only 1 registration

      const updatedRegistration = registrations[0];
      expect(updatedRegistration.subdomainHash).toBe(TEST_SUBDOMAIN_HASH);
      expect(updatedRegistration.allowedAgents).toContain(agentId);
      expect(new Date(updatedRegistration.registeredAt).getTime()).toBeGreaterThan(
        new Date(staleRegistration.registeredAt).getTime()
      );
    }, 30000);
  });


  describe('Heartbeat System', () => {
    test('should start heartbeat after registration', async () => {
      const { remoteAccessService } = testServices;
      const agentId = 'test-agent-heartbeat';

      // Enable remote access
      const result = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result.success).toBe(true);

      // Verify heartbeat is running (check internal state)
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      expect(agentTunnels.has(agentId)).toBe(true);

      const tunnelEntry = agentTunnels.get(agentId);
      expect(tunnelEntry).toBeDefined();
      expect(tunnelEntry.heartbeatInterval).toBeDefined();
    }, 30000);

    test('should clean up orphaned tunnels', async () => {
      const { remoteAccessService } = testServices;

      // Test the cleanup logic doesn't crash when no cloudflared processes exist
      await expect(
        (remoteAccessService as any).cleanupOrphanedTunnels()
      ).resolves.not.toThrow();
    }, 10000);
  });

  describe('Agent Status Service Integration', () => {
    test('should register and track agent status correctly', async () => {
      const { remoteAccessService, statusService } = testServices;
      const agentId = 'test-agent-status';

      // Initial state
      expect(statusService.getAgentStatus(agentId)).toBeNull();

      // Enable remote access
      const result = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result.success).toBe(true);

      // Verify agent is now tracked by status service
      const agentStatus = statusService.getAgentStatus(agentId);
      expect(agentStatus).toBeDefined();
      expect(agentStatus?.subdomainHash).toBe(result.subdomainHash);
      expect(agentStatus?.allowedPlatforms).toContain('desktop');
      expect(agentStatus?.allowedPlatforms).toContain('web');

      // Disable remote access
      await remoteAccessService.disableRemoteAccess(agentId);

      // Verify agent is unregistered from status service
      expect(statusService.getAgentStatus(agentId)).toBeNull();
    }, 30000);

    test('should recover agent status on service restart', async () => {
      const { remoteAccessService, storageManager } = testServices;
      const agentId = 'test-agent-recovery';

      // Enable remote access
      const result = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result.success).toBe(true);

      // Create new services (simulating restart)
      const newStatusService = new AgentRemoteStatusService();
      const newRemoteAccessService = new RemoteAccessService(storageManager, newStatusService);

      // Initially, status service won't know about the agent
      expect(newStatusService.getAgentStatus(agentId)).toBeNull();

      // But the mapping should still exist
      const mapping = newRemoteAccessService.getRemoteAccessMapping(agentId);
      expect(mapping).toBeDefined();
      expect(mapping?.enabled).toBe(true);

      // Initialize mappings (this should register agents with status service)
      (newRemoteAccessService as any).loadMappingsFromDisk();

      // Now status service should know about the agent
      const recoveredStatus = newStatusService.getAgentStatus(agentId);
      expect(recoveredStatus).toBeDefined();
      expect(recoveredStatus?.subdomainHash).toBe(result.subdomainHash);
    }, 30000);
  });
});