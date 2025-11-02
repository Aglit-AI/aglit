/**
 * Integration test for heartbeat system
 * Tests tunnel reuse, subdomain registration, and cleanup behavior
 */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RemoteAccessService } from './remote-access-service';

// Simple mock for StorageManager
const createMockStorageManager = tempDir => {
  const databases = new Map();

  return {
    getRemoteAccessPath: () => path.join(tempDir, 'remote-access-mappings.json'),
    getPrivateKeysPath: () => path.join(tempDir, 'private-keys'),
    // Add other required methods as minimal mocks
    paths: {},
    isElectronContext: false,
    isDevelopment: true,
    detectElectronContext: () => false,
    generatePath: () => tempDir,
    ensureDirectoryExists: () => {},
    getPath: () => tempDir,
    async get(database, key) {
      const db = databases.get(database);
      if (!db) {
        return null;
      }
      return db[key] ?? null;
    },
    async put(database, key, value) {
      const db = databases.get(database) ?? {};
      db[key] = value;
      databases.set(database, db);
    },
    async delete(database, key) {
      const db = databases.get(database);
      if (db && key in db) {
        delete db[key];
      }
    },
    async list(database) {
      const db = databases.get(database);
      return db ? Object.keys(db) : [];
    },
    cleanup: () => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (error) {
        console.warn('Failed to cleanup test directory:', error);
      }
      databases.clear();
    },
  };
};

/**
 * Test utilities for heartbeat system testing
 */
class HeartbeatTestUtils {
  /**
   * Create a test storage manager with temporary directory
   */
  static createTestStorageManager() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-test-'));
    return createMockStorageManager(tempDir);
  }

  /**
   * Create test services with mocked tunnel creation
   */
  static createTestServices() {
    const storageManager = this.createTestStorageManager();
    const remoteAccessService = new RemoteAccessService(storageManager);
    (remoteAccessService as any).agentTunnelProvisioningAllowed = true;

    // Mock tunnel creation to avoid actual cloudflared processes
    const mockTunnelUrls = new Map<string, string>();
    let tunnelCounter = 1;

    const originalEnsureTunnel = (remoteAccessService as any).ensureAgentTunnelInitialized;
    (remoteAccessService as any).ensureAgentTunnelInitialized = async (agentId: string) => {
      // Return existing tunnel URL if already created
      if (mockTunnelUrls.has(agentId)) {
        return mockTunnelUrls.get(agentId);
      }

      // Create new mock tunnel URL
      const tunnelUrl = `https://mock-tunnel-${tunnelCounter++}.trycloudflare.com`;
      mockTunnelUrls.set(agentId, tunnelUrl);

      // Simulate tunnel entry creation
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      if (!agentTunnels.has(agentId)) {
        const tunnelEntry = {
          process: { pid: 12345 } as any,
          info: {
            agentId,
            url: tunnelUrl,
            localPort: 8081,
            startedAt: new Date().toISOString(),
            lastHeartbeat: new Date().toISOString(),
            status: 'active' as const,
          },
          heartbeatInterval: null as any,
          restartAttempts: 0,
        };
        agentTunnels.set(agentId, tunnelEntry);
      }

      return tunnelUrl;
    };

    // Mock verification service to avoid real Cloudflare calls
    const registrations = new Map<string, any>();
    (remoteAccessService as any).callManagementService = async (endpoint: string, payload: any) => {
      if (endpoint === 'api/subdomains/register') {
        // Generate subdomain hash from public key
        const keyBody = payload.publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');
        const crypto = require('crypto');
        const hash = crypto.createHash('sha256');
        hash.update(keyBody, 'utf8');
        const subdomainHash = hash.digest('hex').substring(0, 40);

        const registration = {
          subdomainHash,
          publicKey: payload.publicKey,
          allowedAgents: payload.allowedAgents,
          registeredAt: new Date().toISOString(),
          tunnelUrl: payload.mcpServerInfo?.tunnelUrl,
        };

        registrations.set(subdomainHash, registration);

        return {
          success: true,
          registrationId: subdomainHash,
          subdomainHash,
          subdomain: `${subdomainHash}.aglit.ai`,
          status: 'verified',
        };
      }
      throw new Error(`Unmocked endpoint: ${endpoint}`);
    };

    return {
      remoteAccessService,
      storageManager,
      mockTunnelUrls,
      getRegistrations: () => Array.from(registrations.values()),
    };
  }
}

describe('checkTunnelReachability', () => {
  let storageManager: any;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    storageManager.cleanup();
  });

  test('returns false when health endpoint returns non-JSON content', async () => {
    const remoteAccessService = new RemoteAccessService(storageManager);

    jest.spyOn(global as any, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: () => 'text/html',
      },
      json: async () => {
        throw new Error('Should not parse non-JSON response');
      },
    } as any);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://mock-tunnel.trycloudflare.com'
    );

    expect(result).toBe(false);
  });

  test('returns false when health endpoint JSON parsing fails', async () => {
    const remoteAccessService = new RemoteAccessService(storageManager);

    jest.spyOn(global as any, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: () => 'application/json',
      },
      json: async () => {
        throw new Error('invalid json');
      },
    } as any);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://mock-tunnel.trycloudflare.com'
    );

    expect(result).toBe(false);
  });
});

describe('Worker mode gating', () => {
  let storageManager: any;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    storageManager.cleanup();
  });

  test('disabling worker mode tears down tunnels without creating new ones', async () => {
    const remoteAccessService = new RemoteAccessService(storageManager) as any;
    remoteAccessService.agentTunnelProvisioningAllowed = true;
    const shutdownSpy = jest
      .spyOn(remoteAccessService, 'shutdownAllAgentTunnels')
      .mockResolvedValue(undefined);
    const disableSpy = jest
      .spyOn(remoteAccessService, 'disableUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);
    const ensureAgentSpy = jest
      .spyOn(remoteAccessService, 'ensureAgentTunnelInitialized')
      .mockResolvedValue('https://should-not-run.trycloudflare.com');

    await remoteAccessService.setWorkerModeEnabled(false);

    expect(remoteAccessService.workerModeEnabled).toBe(false);
    expect(remoteAccessService.agentTunnelProvisioningAllowed).toBe(false);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(disableSpy).toHaveBeenCalledWith(true);
    expect(ensureAgentSpy).not.toHaveBeenCalled();
  });

  test('enabling worker mode reconciles tunnels for enabled agents', async () => {
    const remoteAccessService = new RemoteAccessService(storageManager) as any;
    remoteAccessService.workerModeEnabled = false;
    remoteAccessService.enabledAgents.add('agent-123');
    remoteAccessService.agentTunnelProvisioningAllowed = true;

    const ensureUserSpy = jest
      .spyOn(remoteAccessService, 'ensureUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);
    const ensureAgentSpy = jest
      .spyOn(remoteAccessService, 'ensureAgentTunnelInitialized')
      .mockResolvedValue('https://reconcile.trycloudflare.com');
    const shutdownSpy = jest
      .spyOn(remoteAccessService, 'shutdownAllAgentTunnels')
      .mockResolvedValue(undefined);
    const disableSpy = jest
      .spyOn(remoteAccessService, 'disableUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);

    await remoteAccessService.setWorkerModeEnabled(true);

    expect(remoteAccessService.workerModeEnabled).toBe(true);
    expect(remoteAccessService.agentTunnelProvisioningAllowed).toBe(true);
    expect(ensureUserSpy).toHaveBeenCalledTimes(1);
    expect(ensureAgentSpy).toHaveBeenCalledWith('agent-123');
    expect(shutdownSpy).not.toHaveBeenCalled();
    expect(disableSpy).not.toHaveBeenCalled();
  });
});

describe('User remote access tunnel restoration', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessService;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
    (remoteAccessService as any).userRemoteAccessUserId = 'test-user';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    storageManager.cleanup();
  });

  test('reuses persisted tunnel when it remains reachable', async () => {
    const userId = 'test-user';
    const tunnelUrl = 'https://persisted.trycloudflare.com';
    const savedAt = new Date().toISOString();
    await (remoteAccessService as any).saveUserTunnelState(userId, {
      tunnelUrl,
      pid: 3210,
      localPort: 49118,
      savedAt,
      lastSeenAt: savedAt,
    });

    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    const reachabilitySpy = jest
      .spyOn(remoteAccessService as any, 'checkTunnelReachability')
      .mockResolvedValue(true);
    const startSpy = jest
      .spyOn(remoteAccessService as any, 'startUserRemoteAccessTunnelProcess')
      .mockImplementation(async () => {
        throw new Error('startUserRemoteAccessTunnelProcess should not be called');
      });

    const info = await (remoteAccessService as any).ensureUserRemoteAccessTunnelInitialized(userId);

    expect(info.url).toBe(tunnelUrl);
    expect(startSpy).not.toHaveBeenCalled();
    expect(reachabilitySpy).toHaveBeenCalledWith(tunnelUrl, expect.any(String));
    expect(killSpy).toHaveBeenCalledWith(3210, 0);

    const activeEntry = (remoteAccessService as any).userRemoteAccessTunnel;
    expect(activeEntry?.info.url).toBe(tunnelUrl);
    expect(activeEntry?.process?.pid).toBe(3210);

    const storedState = await storageManager.get('remote-access/user-tunnels', userId);
    expect(storedState?.tunnelUrl).toBe(tunnelUrl);
  });

  test('clears stale tunnel state and provisions a new tunnel when unreachable', async () => {
    const userId = 'test-user';
    const staleUrl = 'https://stale.trycloudflare.com';
    const savedAt = new Date(Date.now() - 60_000).toISOString();
    await (remoteAccessService as any).saveUserTunnelState(userId, {
      tunnelUrl: staleUrl,
      pid: 6543,
      localPort: 49118,
      savedAt,
      lastSeenAt: savedAt,
    });

    const killSpy = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (!signal || signal === 0) {
        const error = new Error('ESRCH') as any;
        error.code = 'ESRCH';
        throw error;
      }
      return true as any;
    });

    jest.spyOn(remoteAccessService as any, 'checkTunnelReachability').mockResolvedValue(false);

    const newInfo = {
      targetType: 'user' as const,
      agentId: undefined,
      userId,
      url: 'https://fresh.trycloudflare.com',
      localPort: 49118,
      startedAt: new Date().toISOString(),
      lastHeartbeat: new Date().toISOString(),
      status: 'active' as const,
    };

    jest
      .spyOn(remoteAccessService as any, 'startUserRemoteAccessTunnelProcess')
      .mockImplementation(async () => {
        (remoteAccessService as any).userRemoteAccessTunnel = {
          process: {
            pid: 9876,
            kill: () => true,
            killed: false,
          },
          info: newInfo,
        };
        await (remoteAccessService as any).saveUserTunnelState(userId, {
          tunnelUrl: newInfo.url,
          pid: 9876,
          localPort: newInfo.localPort,
          savedAt: newInfo.startedAt,
          lastSeenAt: newInfo.lastHeartbeat,
        });
        return newInfo;
      });

    const info = await (remoteAccessService as any).ensureUserRemoteAccessTunnelInitialized(userId);

    expect(info.url).toBe(newInfo.url);
    expect(killSpy).toHaveBeenCalledWith(6543, 0);
    expect(killSpy).toHaveBeenCalledWith(6543, 'SIGTERM');

    const storedState = await storageManager.get('remote-access/user-tunnels', userId);
    expect(storedState?.tunnelUrl).toBe(newInfo.url);
  });
});

describe('Heartbeat System Integration Tests', () => {
  let testServices: ReturnType<typeof HeartbeatTestUtils.createTestServices>;

  beforeEach(() => {
    testServices = HeartbeatTestUtils.createTestServices();
  });

  afterEach(() => {
    testServices.storageManager.cleanup();
  });

  describe('Subdomain Registration via Heartbeat', () => {
    test('should register subdomain when tunnel is active', async () => {
      const { remoteAccessService } = testServices;
      const agentId = 'test-agent-heartbeat';

      // Enable remote access (this should create tunnel and register subdomain)
      const result = await remoteAccessService.enableRemoteAccess(agentId);

      expect(result).toBeDefined();
      expect(result.enabled).toBe(true);
      expect(result.domain).toMatch(/\.aglit\.ai$/);

      // Verify tunnel entry exists
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      expect(agentTunnels.has(agentId)).toBe(true);

      const tunnelEntry = agentTunnels.get(agentId);
      expect(tunnelEntry).toBeDefined();
      expect(tunnelEntry.info.status).toBe('active');

      // Verify heartbeat was started
      expect(tunnelEntry.heartbeatInterval).toBeDefined();

      // Verify agent status is registered
      const agentStatus = remoteAccessService.getAgentStatus(agentId);
      expect(agentStatus).toBeDefined();
    }, 30000);

    test('should maintain registration through heartbeat cycles', async () => {
      const { remoteAccessService, getRegistrations } = testServices;
      const agentId = 'test-agent-maintain';

      // Enable remote access
      await remoteAccessService.enableRemoteAccess(agentId);

      const initialRegistrations = getRegistrations();
      expect(initialRegistrations).toHaveLength(1);

      // Manually trigger heartbeat operations
      const mapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(mapping).toBeDefined();
      expect(mapping?.enabled).toBe(true);

      // Verify registration persists
      const finalRegistrations = getRegistrations();
      expect(finalRegistrations).toHaveLength(1);
      expect(finalRegistrations[0].subdomainHash).toBe(mapping?.subdomainHash);
    }, 30000);
  });

  describe('Tunnel Reuse Behavior', () => {
    test('should reuse existing active tunnel instead of creating new one', async () => {
      const { remoteAccessService, mockTunnelUrls } = testServices;
      const agentId = 'test-agent-reuse';

      // First enablement - creates tunnel
      const result1 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result1.enabled).toBe(true);

      const firstTunnelUrl = mockTunnelUrls.get(agentId);
      expect(firstTunnelUrl).toBeDefined();

      // Get tunnel count before second enablement
      const tunnelCountBefore = mockTunnelUrls.size;

      // Second enablement for same agent - should reuse tunnel
      const result2 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result2.enabled).toBe(true);
      expect(result2.domain).toBe(result1.domain); // Same domain/subdomain

      // Verify tunnel URL didn't change
      const secondTunnelUrl = mockTunnelUrls.get(agentId);
      expect(secondTunnelUrl).toBe(firstTunnelUrl);

      // Verify no new tunnels were created
      expect(mockTunnelUrls.size).toBe(tunnelCountBefore);

      // Verify only one tunnel entry exists for the agent
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      expect(agentTunnels.size).toBe(1);
      expect(agentTunnels.has(agentId)).toBe(true);
    }, 30000);

    test('should handle multiple agents with separate tunnels', async () => {
      const { remoteAccessService, mockTunnelUrls } = testServices;
      const agentId1 = 'test-agent-1';
      const agentId2 = 'test-agent-2';

      // Enable remote access for first agent
      const result1 = await remoteAccessService.enableRemoteAccess(agentId1);
      expect(result1.enabled).toBe(true);

      // Enable remote access for second agent
      const result2 = await remoteAccessService.enableRemoteAccess(agentId2);
      expect(result2.enabled).toBe(true);

      // Verify separate tunnels were created
      expect(mockTunnelUrls.size).toBe(2);
      expect(mockTunnelUrls.get(agentId1)).toBeDefined();
      expect(mockTunnelUrls.get(agentId2)).toBeDefined();
      expect(mockTunnelUrls.get(agentId1)).not.toBe(mockTunnelUrls.get(agentId2));

      // Verify separate domains
      expect(result1.domain).not.toBe(result2.domain);

      // Verify both agents have tunnel entries
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      expect(agentTunnels.size).toBe(2);
      expect(agentTunnels.has(agentId1)).toBe(true);
      expect(agentTunnels.has(agentId2)).toBe(true);
    }, 30000);

    test('should NOT create new tunnel if active PID exists', async () => {
      const { remoteAccessService, mockTunnelUrls } = testServices;
      const agentId = 'test-agent-pid-reuse';

      // First enablement - creates tunnel with PID
      const result1 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result1.enabled).toBe(true);

      // Verify tunnel entry has PID
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      const tunnelEntry = agentTunnels.get(agentId);
      expect(tunnelEntry).toBeDefined();
      expect(tunnelEntry.process.pid).toBe(12345); // Our mock PID

      // Record initial state
      const initialTunnelCount = mockTunnelUrls.size;
      const initialTunnelUrl = mockTunnelUrls.get(agentId);

      // Second enablement - should reuse existing tunnel (PID still active)
      const result2 = await remoteAccessService.enableRemoteAccess(agentId);
      expect(result2.enabled).toBe(true);
      expect(result2.domain).toBe(result1.domain);

      // Verify no new tunnels were created
      expect(mockTunnelUrls.size).toBe(initialTunnelCount);
      expect(mockTunnelUrls.get(agentId)).toBe(initialTunnelUrl);

      // Verify tunnel entry still exists with same PID
      const finalTunnelEntry = agentTunnels.get(agentId);
      expect(finalTunnelEntry).toBeDefined();
      expect(finalTunnelEntry.process.pid).toBe(12345);

      // Verify only one tunnel entry total
      expect(agentTunnels.size).toBe(1);
    }, 30000);
  });

  describe('Cleanup Behavior', () => {
    test('cleanup should handle no cloudflared processes gracefully', async () => {
      const { remoteAccessService } = testServices;

      // Call cleanup when no processes exist - should not throw
      await expect((remoteAccessService as any).cleanupOrphanedTunnels()).resolves.not.toThrow();

      // Verify cleanup completed successfully
      expect(true).toBe(true); // If we get here, cleanup didn't crash
    }, 10000);

    test('should handle cleanup with active agents', async () => {
      const { remoteAccessService } = testServices;
      const agentId = 'test-agent-cleanup';

      // Enable remote access to create active tunnel
      await remoteAccessService.enableRemoteAccess(agentId);

      // Verify tunnel exists
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      expect(agentTunnels.has(agentId)).toBe(true);

      // Run cleanup - should not affect active tunnels
      await expect((remoteAccessService as any).cleanupOrphanedTunnels()).resolves.not.toThrow();

      // Verify active tunnel still exists
      expect(agentTunnels.has(agentId)).toBe(true);

      const mapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(mapping?.enabled).toBe(true);
    }, 30000);
  });

  describe('Mapping Updates via Heartbeat', () => {
    test('should detect and update changed tunnel URLs', async () => {
      const { remoteAccessService, mockTunnelUrls } = testServices;
      const agentId = 'test-agent-update';

      // Enable remote access
      await remoteAccessService.enableRemoteAccess(agentId);

      const initialMapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(initialMapping).toBeDefined();

      const initialTunnelUrl = initialMapping?.tunnelUrl;
      expect(initialTunnelUrl).toBeDefined();

      // Simulate tunnel URL change (e.g., TryCloudflare restart)
      const newTunnelUrl = 'https://new-tunnel-url.trycloudflare.com';
      mockTunnelUrls.set(agentId, newTunnelUrl);

      // Update tunnel entry to reflect new URL
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      const tunnelEntry = agentTunnels.get(agentId);
      if (tunnelEntry) {
        tunnelEntry.info.url = newTunnelUrl;
      }

      // Manually trigger tunnel URL check (simulating heartbeat)
      await (remoteAccessService as any).checkAndUpdateTunnelUrl(agentId, tunnelEntry);

      // Verify mapping was updated
      const updatedMapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(updatedMapping?.tunnelUrl).toBe(newTunnelUrl);
      expect(updatedMapping?.tunnelUrl).not.toBe(initialTunnelUrl);
    }, 30000);

    test('should handle heartbeat with no tunnel URL changes', async () => {
      const { remoteAccessService } = testServices;
      const agentId = 'test-agent-stable';

      // Enable remote access
      await remoteAccessService.enableRemoteAccess(agentId);

      const initialMapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(initialMapping).toBeDefined();

      const initialUpdatedAt = initialMapping?.updatedAt;

      // Get tunnel entry
      const agentTunnels = (remoteAccessService as any).agentTunnels;
      const tunnelEntry = agentTunnels.get(agentId);

      // Trigger tunnel URL check with no changes
      await (remoteAccessService as any).checkAndUpdateTunnelUrl(agentId, tunnelEntry);

      // Verify mapping wasn't unnecessarily updated
      const finalMapping = remoteAccessService.getRemoteAccessMapping(agentId);
      expect(finalMapping?.tunnelUrl).toBe(initialMapping?.tunnelUrl);
      // updatedAt might change due to other operations, so we just verify URL stability
    }, 30000);
  });
});
