/**
 * Integration test for heartbeat system
 * Tests tunnel reuse, subdomain registration, and cleanup behavior
 */

import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as unknown as { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

const remoteAccessModule =
  require('./remote-access-service') as typeof import('./remote-access-service');
const {
  PUBLIC_CHAT_EMAIL_SESSION_TTL_MS,
  PUBLIC_CHAT_SESSION_TTL_MS,
  RemoteAccessService,
  sanitizeRegisteredDeviceModelText,
} = remoteAccessModule;
type RemoteAccessServiceInstance = InstanceType<typeof remoteAccessModule.RemoteAccessService>;

const previousRemoteAccessSkipAutoInit = process.env.AGLIT_REMOTE_ACCESS_SKIP_AUTO_INIT;

beforeEach(() => {
  process.env.AGLIT_REMOTE_ACCESS_SKIP_AUTO_INIT = '1';
});

afterEach(() => {
  if (previousRemoteAccessSkipAutoInit === undefined) {
    delete process.env.AGLIT_REMOTE_ACCESS_SKIP_AUTO_INIT;
  } else {
    process.env.AGLIT_REMOTE_ACCESS_SKIP_AUTO_INIT = previousRemoteAccessSkipAutoInit;
  }
});

describe('sanitizeRegisteredDeviceModelText', () => {
  test('removes Tart virtual Mac model identifiers so chip labels can be used instead', () => {
    expect(sanitizeRegisteredDeviceModelText('VirtualMac2,1')).toBeUndefined();
    expect(sanitizeRegisteredDeviceModelText('Apple M1 Pro')).toBe('Apple M1 Pro');
  });
});

// Simple mock for StorageManager
const createMockStorageManager = (tempDir: string) => {
  const databases = new Map<string, Record<string, unknown>>();
  databases.set('systemSettings', {
    settings: {
      enableAnywhereAccess: true,
    },
  });

  return {
    userDataPath: tempDir,
    getRemoteAccessPath: () => path.join(tempDir, 'remote-access-mappings.json'),
    getPrivateKeysPath: () => path.join(tempDir, 'private-keys'),
    getFullFilePath: (segments: string[], options?: { ensureParent?: boolean }) => {
      const fullPath = path.join(tempDir, ...segments);
      if (options?.ensureParent) {
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      }
      return fullPath;
    },
    // Add other required methods as minimal mocks
    paths: {},
    isElectronContext: false,
    isDevelopment: true,
    detectElectronContext: () => false,
    generatePath: () => tempDir,
    ensureDirectoryExists: () => {},
    getPath: () => tempDir,
    async get(database: string, key: string) {
      const db = databases.get(database);
      if (!db) {
        return null;
      }
      return db[key] ?? null;
    },
    async put(database: string, key: string, value: unknown) {
      const db = databases.get(database) ?? {};
      db[key] = value;
      databases.set(database, db);
    },
    async delete(database: string, key: string) {
      const db = databases.get(database);
      if (db && key in db) {
        delete db[key];
      }
    },
    async list(database: string) {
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
    const remoteAccessService = new RemoteAccessService(storageManager as any);
    (remoteAccessService as any).agentTunnelProvisioningAllowed = true;
    (remoteAccessService as any).registerAgentRouting = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(true);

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
      const tunnelUrl = `https://mock-tunnel-${tunnelCounter++}-api.aglit.ai`;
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
      if (endpoint === 'api/subdomains/register-chat') {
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
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('returns true when health endpoint returns non-JSON content', async () => {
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
      'https://mock-tunnel-api.aglit.ai'
    );

    expect(result).toBe(true);
  });

  test('returns true when health endpoint JSON parsing fails', async () => {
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
      'https://mock-tunnel-api.aglit.ai'
    );

    expect(result).toBe(true);
  });

  test('checks the origin remote-access health route for managed user tunnels', async () => {
    const fetchSpy = jest.spyOn(global as any, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: () => 'application/json',
      },
      json: async () => ({ status: 'ok', server: 'remote-access' }),
    } as any);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://17c125cde5b5f413-api.aglit.ai',
      '__user_remote_access__'
    );

    expect(result).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://17c125cde5b5f413-api.aglit.ai/remote-access/api/health',
      expect.objectContaining({
        method: 'GET',
      })
    );
  });

  test('reuses a successful managed user tunnel health check for thirty seconds', async () => {
    const fetchSpy = jest.spyOn(global as any, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: () => 'application/json',
      },
      json: async () => ({ status: 'ok', server: 'remote-access' }),
    } as any);

    const tunnelUrl = 'https://17c125cde5b5f413-api.aglit.ai';
    await (remoteAccessService as any).checkTunnelReachability(tunnelUrl, '__user_remote_access__');
    const cachedResult = await (remoteAccessService as any).checkTunnelReachability(
      tunnelUrl,
      '__user_remote_access__'
    );

    expect(cachedResult).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('returns false when Cloudflare reports the tunnel origin is unreachable', async () => {
    jest.spyOn(global as any, 'fetch').mockResolvedValue({
      ok: false,
      status: 502,
      headers: {
        get: () => 'text/html',
      },
    } as any);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://17c125cde5b5f413-api.aglit.ai',
      '__user_remote_access__'
    );

    expect(result).toBe(false);
  });

  test('returns false when managed tunnel health check hits a transient network outage', async () => {
    const networkError = new TypeError('fetch failed') as any;
    networkError.cause = { code: 'EAI_AGAIN' };
    jest.spyOn(global as any, 'fetch').mockRejectedValue(networkError);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://17c125cde5b5f413-api.aglit.ai',
      '__user_remote_access__'
    );

    expect(result).toBe(false);
  });

  test('returns false for unknown fetch failures on managed tunnel health checks', async () => {
    const networkError = new TypeError('socket disconnected') as any;
    networkError.cause = { code: 'SOME_UNKNOWN_SOCKET_ERROR' };
    jest.spyOn(global as any, 'fetch').mockRejectedValue(networkError);

    const result = await (remoteAccessService as any).checkTunnelReachability(
      'https://17c125cde5b5f413-api.aglit.ai',
      '__user_remote_access__'
    );

    expect(result).toBe(false);
  });
});

describe('managed supervisor tunnel port', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
  });

  test('uses the stable supervisor port for supervised generation tunnels', async () => {
    process.env = {
      ...originalEnv,
      AGLIT_SUPERVISED_GENERATION: '1',
      AGLIT_RUNTIME_SUPERVISOR_PORT: '49118',
      REMOTE_ACCESS_SERVER_PORT: '49238',
    };
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-port-'));
    const storageManager = createMockStorageManager(tempDir);
    const remoteAccessService = new RemoteAccessService(storageManager as any);

    try {
      expect((remoteAccessService as any).tunnelConfig.localPort).toBe(49118);
    } finally {
      await remoteAccessService.shutdown();
      storageManager.cleanup();
    }
  });
});

describe('getUserRemoteAccessSetting', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('keeps default-user blocked when system flag is false', async () => {
    await storageManager.put('users', 'default-user', {
      id: 'default-user',
      enableAnywhereAccess: true,
    });
    (remoteAccessService as any).resolveSystemSettingsService = jest
      .fn<() => Promise<{ isAnywhereAccessEnabled: () => Promise<boolean> }>>()
      .mockResolvedValue({
        isAnywhereAccessEnabled: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      });

    await expect(remoteAccessService.getUserRemoteAccessSetting('default-user')).resolves.toBe(
      false
    );
  });

  test('keeps non-default users blocked when system flag is false', async () => {
    await storageManager.put('users', 'google_123', {
      id: 'google_123',
      enableAnywhereAccess: true,
    });
    (remoteAccessService as any).resolveSystemSettingsService = jest
      .fn<() => Promise<{ isAnywhereAccessEnabled: () => Promise<boolean> }>>()
      .mockResolvedValue({
        isAnywhereAccessEnabled: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      });

    await expect(remoteAccessService.getUserRemoteAccessSetting('google_123')).resolves.toBe(false);
  });

  test('allows managed devices when system anywhere access is enabled', async () => {
    const originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
    const originalIsPackaged = process.env.AGLIT_IS_PACKAGED;
    const originalRuntimeMode = process.env.AGLIT_RUNTIME_MODE;
    try {
      process.env.AGLIT_MANAGED_DEVICE = '1';
      process.env.AGLIT_IS_PACKAGED = '1';
      process.env.AGLIT_RUNTIME_MODE = 'production';
      (remoteAccessService as any).resolveSystemSettingsService = jest
        .fn<() => Promise<{ isAnywhereAccessEnabled: () => Promise<boolean> }>>()
        .mockResolvedValue({
          isAnywhereAccessEnabled: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
        });

      await expect(remoteAccessService.getUserRemoteAccessSetting('google_123')).resolves.toBe(
        true
      );
    } finally {
      if (originalManagedDevice === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE;
      } else {
        process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
      }
      if (originalIsPackaged === undefined) {
        delete process.env.AGLIT_IS_PACKAGED;
      } else {
        process.env.AGLIT_IS_PACKAGED = originalIsPackaged;
      }
      if (originalRuntimeMode === undefined) {
        delete process.env.AGLIT_RUNTIME_MODE;
      } else {
        process.env.AGLIT_RUNTIME_MODE = originalRuntimeMode;
      }
    }
  });

  test('refuses managed device tunnel token requests outside packaged managed runtime', async () => {
    const originalRemoteAccessDeviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
    const originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
    const originalPackaged = process.env.AGLIT_IS_PACKAGED;
    const originalRuntimeMode = process.env.AGLIT_RUNTIME_MODE;
    try {
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'managed-test-device';
      delete process.env.AGLIT_MANAGED_DEVICE_ID;
      delete process.env.AGLIT_MANAGED_DEVICE;
      delete process.env.AGLIT_IS_PACKAGED;
      process.env.AGLIT_RUNTIME_MODE = 'development';

      await expect(
        (remoteAccessService as any).requestUserRemoteAccessTunnelToken({
          deviceId: 'managed-test-device',
          deviceName: 'Managed Test Device',
        })
      ).rejects.toThrow(/outside packaged managed runtime/);
    } finally {
      if (originalRemoteAccessDeviceId === undefined) {
        delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
      } else {
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = originalRemoteAccessDeviceId;
      }
      if (originalManagedDeviceId === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE_ID;
      } else {
        process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
      }
      if (originalManagedDevice === undefined) {
        delete process.env.AGLIT_MANAGED_DEVICE;
      } else {
        process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
      }
      if (originalPackaged === undefined) {
        delete process.env.AGLIT_IS_PACKAGED;
      } else {
        process.env.AGLIT_IS_PACKAGED = originalPackaged;
      }
      if (originalRuntimeMode === undefined) {
        delete process.env.AGLIT_RUNTIME_MODE;
      } else {
        process.env.AGLIT_RUNTIME_MODE = originalRuntimeMode;
      }
    }
  });
});

describe('public chat session TTLs', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('keeps email sessions fixed to 24 hours without sliding expiry', () => {
    jest.useFakeTimers();
    const createdAt = new Date('2026-04-01T12:00:00.000Z');
    jest.setSystemTime(createdAt);

    const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
      'workspace-agent',
      'user@example.com'
    );

    expect(expiresAt).toBe(createdAt.getTime() + PUBLIC_CHAT_EMAIL_SESSION_TTL_MS);

    jest.setSystemTime(createdAt.getTime() + 30 * 60 * 1000);
    const validated = remoteAccessService.validatePublicChatSession('workspace-agent', sessionId);

    expect(validated).not.toBeNull();
    expect(validated?.authMode).toBe('email');
    expect(validated?.expiresAt).toBe(expiresAt);
  });

  test('supports overriding email session ttl for audit links', () => {
    jest.useFakeTimers();
    const createdAt = new Date('2026-04-01T12:00:00.000Z');
    jest.setSystemTime(createdAt);

    const { sessionId, expiresAt } = remoteAccessService.createPublicChatEmailSession(
      'workspace-agent',
      'user@example.com',
      { ttlMs: PUBLIC_CHAT_SESSION_TTL_MS }
    );

    expect(expiresAt).toBe(createdAt.getTime() + PUBLIC_CHAT_SESSION_TTL_MS);

    jest.setSystemTime(createdAt.getTime() + 30 * 60 * 1000);
    const validated = remoteAccessService.validatePublicChatSession('workspace-agent', sessionId);

    expect(validated).not.toBeNull();
    expect(validated?.authMode).toBe('email');
    expect(validated?.expiresAt).toBe(expiresAt);
  });

  test('keeps api key sessions on the existing sliding expiry', () => {
    jest.useFakeTimers();
    const createdAt = new Date('2026-04-01T12:00:00.000Z');
    jest.setSystemTime(createdAt);

    const { sessionId, expiresAt } = remoteAccessService.createPublicChatSession(
      'workspace-agent',
      'test-api-key'
    );

    expect(expiresAt).toBe(createdAt.getTime() + PUBLIC_CHAT_SESSION_TTL_MS);

    jest.setSystemTime(createdAt.getTime() + 30 * 60 * 1000);
    const validated = remoteAccessService.validatePublicChatSession('workspace-agent', sessionId);

    expect(validated).not.toBeNull();
    expect(validated?.authMode).toBe('api_key');
    expect(validated?.expiresAt).toBe(
      createdAt.getTime() + 30 * 60 * 1000 + PUBLIC_CHAT_SESSION_TTL_MS
    );
  });

  test('resolves a public chat session across agent maps when task sessions move to root-agent', () => {
    const { sessionId } = remoteAccessService.createPublicChatSession(
      'root-agent',
      'test-api-key',
      {
        workspaceId: 'ws_demo_workspace',
      } as any
    );

    expect(remoteAccessService.resolvePublicChatSessionAgentId('workspace-agent', sessionId)).toBe(
      'root-agent'
    );
    expect(remoteAccessService.resolvePublicChatSessionAgentId('root-agent', sessionId)).toBe(
      'root-agent'
    );
  });

  test('reloads persisted sessions only after the minimum interval and an mtime change', () => {
    jest.useFakeTimers();
    const currentTime = new Date('2026-04-01T12:00:00.000Z');
    jest.setSystemTime(currentTime);

    const service = remoteAccessService as any;
    const sharedRuntimeState = service.sharedRuntimeState;
    const persistencePath = service.publicChatSessionsPersistencePath as string;
    const writePersistedSession = (sessionId: string, mtimeOffsetMs: number) => {
      fs.mkdirSync(path.dirname(persistencePath), { recursive: true });
      fs.writeFileSync(
        persistencePath,
        JSON.stringify({
          'workspace-agent': [
            {
              sessionId,
              authMode: 'api_key',
              expiresAt: Date.now() + PUBLIC_CHAT_SESSION_TTL_MS,
            },
          ],
        }),
        'utf8'
      );
      const mtime = new Date(currentTime.getTime() + mtimeOffsetMs);
      fs.utimesSync(persistencePath, mtime, mtime);
    };

    try {
      sharedRuntimeState.publicChatSessionsLoadedFromDiskAt = 0;
      sharedRuntimeState.publicChatSessionsPersistenceMtimeMs = null;
      service.publicChatSessions.clear();

      writePersistedSession('session-before-ttl', 1000);
      service.loadPersistedPublicChatSessionsFromDisk();
      expect(service.publicChatSessions.get('workspace-agent')?.has('session-before-ttl')).toBe(
        true
      );

      writePersistedSession('session-after-ttl', 2000);
      service.loadPersistedPublicChatSessionsFromDisk();
      expect(service.publicChatSessions.get('workspace-agent')?.has('session-before-ttl')).toBe(
        true
      );
      expect(service.publicChatSessions.get('workspace-agent')?.has('session-after-ttl')).toBe(
        false
      );

      jest.advanceTimersByTime(1001);
      service.loadPersistedPublicChatSessionsFromDisk();
      expect(service.publicChatSessions.get('workspace-agent')?.has('session-before-ttl')).toBe(
        false
      );
      expect(service.publicChatSessions.get('workspace-agent')?.has('session-after-ttl')).toBe(
        true
      );
    } finally {
      service.publicChatSessions.clear();
      sharedRuntimeState.publicChatSessionsLoadedFromDiskAt = 0;
      sharedRuntimeState.publicChatSessionsPersistenceMtimeMs = null;
    }
  });
});

describe('extractTunnelUrlFromOutput', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('does not accept legacy trycloudflare quick tunnel output for managed Cloudflare tunnels', () => {
    const provider = {
      id: 'trycloudflare',
      urlPatterns: [
        /https?:\/\/([a-z0-9-]+\.trycloudflare\.com)/i,
        /([a-z0-9-]+\.trycloudflare\.com)/i,
      ],
      normalizeUrl: (rawUrl: string) => rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''),
      isManagedHostname: (hostname: string) => hostname === '17c125cde5b5f413-api.aglit.ai',
    } as any;

    const output = [
      'INF Requesting new quick Tunnel on https://api.trycloudflare.com',
      'INF +--------------------------------------------+',
      'INF |  https://pepper-river-123.trycloudflare.com |',
      'INF +--------------------------------------------+',
    ].join('\n');

    const result = (remoteAccessService as any).extractTunnelUrlFromOutput(output, provider);
    expect(result).toBeNull();
  });

  test('accepts only the configured managed tunnel hostname when a provider emits a URL', () => {
    const provider = {
      id: 'trycloudflare',
      urlPatterns: [/https?:\/\/([a-z0-9-]+-api\.aglit\.ai)/i, /([a-z0-9-]+-api\.aglit\.ai)/i],
      normalizeUrl: (rawUrl: string) => rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, ''),
      isManagedHostname: (hostname: string) => hostname === '17c125cde5b5f413-api.aglit.ai',
    } as any;

    const output = 'INF Connector registered for https://17c125cde5b5f413-api.aglit.ai';
    const result = (remoteAccessService as any).extractTunnelUrlFromOutput(output, provider);
    expect(result).toBe('17c125cde5b5f413-api.aglit.ai');
  });
});

describe('Worker mode gating', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('disabling worker mode tears down tunnels without creating new ones', async () => {
    const remoteAccessServiceAny = remoteAccessService as any;
    remoteAccessServiceAny.workerModeEnabled = true;
    remoteAccessServiceAny.agentTunnelProvisioningAllowed = true;
    const shutdownSpy = jest
      .spyOn(remoteAccessServiceAny, 'shutdownAllAgentTunnels')
      .mockResolvedValue(undefined);
    const disableSpy = jest
      .spyOn(remoteAccessServiceAny, 'disableUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);
    const ensureAgentSpy = jest
      .spyOn(remoteAccessServiceAny, 'ensureAgentTunnelInitialized')
      .mockResolvedValue('https://should-not-run-api.aglit.ai');

    await remoteAccessService.setWorkerModeEnabled(false);

    expect(remoteAccessServiceAny.agentTunnelProvisioningAllowed).toBe(false);
    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(disableSpy).toHaveBeenCalledWith(true);
    expect(ensureAgentSpy).not.toHaveBeenCalled();
  });

  test('enabling worker mode reconciles tunnels for enabled agents', async () => {
    const remoteAccessServiceAny = remoteAccessService as any;
    remoteAccessServiceAny.workerModeEnabled = false;
    remoteAccessServiceAny.remoteGatewayReady = true;
    remoteAccessServiceAny.enabledAgents.add('agent-123');
    remoteAccessServiceAny.agentTunnelProvisioningAllowed = true;

    const ensureUserSpy = jest
      .spyOn(remoteAccessServiceAny, 'ensureUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);
    const ensureAgentSpy = jest
      .spyOn(remoteAccessServiceAny, 'ensureAgentTunnelInitialized')
      .mockResolvedValue('https://reconcile-api.aglit.ai');
    const startHeartbeatsSpy = jest
      .spyOn(remoteAccessServiceAny, 'startEnabledAgentHeartbeats')
      .mockResolvedValue(undefined);
    const shutdownSpy = jest
      .spyOn(remoteAccessServiceAny, 'shutdownAllAgentTunnels')
      .mockResolvedValue(undefined);
    const disableSpy = jest
      .spyOn(remoteAccessServiceAny, 'disableUserRemoteAccessForOwner')
      .mockResolvedValue(undefined);

    await remoteAccessService.setWorkerModeEnabled(true);

    expect(remoteAccessServiceAny.workerModeEnabled).toBe(true);
    expect(remoteAccessServiceAny.agentTunnelProvisioningAllowed).toBe(true);
    expect(ensureUserSpy).toHaveBeenCalled();
    expect(ensureAgentSpy).toHaveBeenCalledWith('agent-123');
    expect(startHeartbeatsSpy).toHaveBeenCalled();
    expect(shutdownSpy).not.toHaveBeenCalled();
    expect(disableSpy).not.toHaveBeenCalled();
  });
});

describe('User remote access tunnel restoration', () => {
  let storageManager: any;
  let remoteAccessService: RemoteAccessServiceInstance;

  beforeEach(() => {
    storageManager = HeartbeatTestUtils.createTestStorageManager();
    remoteAccessService = new RemoteAccessService(storageManager);
    (remoteAccessService as any).userRemoteAccessUserId = 'test-user';
    (remoteAccessService as any).remoteGatewayReady = true;
    (remoteAccessService as any).tunnelProvider = null;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (remoteAccessService) {
      await remoteAccessService.shutdown();
    }
    storageManager.cleanup();
  });

  test('reuses persisted tunnel when it remains reachable', async () => {
    const userId = 'test-user';
    const tunnelUrl = 'https://persisted-api.aglit.ai';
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
    const staleUrl = 'https://stale-api.aglit.ai';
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
      url: 'https://fresh-api.aglit.ai',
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

  test('does not reuse managed stored tunnel without a running connector process', async () => {
    const userId = 'test-user';
    const staleUrl = 'https://managed-device-api.aglit.ai';
    const savedAt = new Date(Date.now() - 60_000).toISOString();
    await (remoteAccessService as any).saveUserTunnelState(userId, {
      tunnelUrl: staleUrl,
      localPort: 49118,
      savedAt,
      lastSeenAt: savedAt,
    });

    (remoteAccessService as any).tunnelProvider = {
      getConfiguredTunnelUrl: () => staleUrl,
      normalizeUrl: (value: string) => value,
    };
    (remoteAccessService as any).getRegisteredDeviceInfo = jest
      .fn<() => Promise<any>>()
      .mockResolvedValue({
        deviceId: 'managed-device',
        deviceName: 'Managed Device',
      });

    const reachabilitySpy = jest.spyOn(remoteAccessService as any, 'checkTunnelReachability');
    const newInfo = {
      targetType: 'user' as const,
      agentId: undefined,
      userId,
      url: 'https://managed-device-api.aglit.ai',
      localPort: 49118,
      startedAt: new Date().toISOString(),
      lastHeartbeat: new Date().toISOString(),
      status: 'active' as const,
    };
    const startupSpy = jest
      .spyOn(remoteAccessService as any, 'startUserRemoteAccessTunnelProcess')
      .mockResolvedValue(newInfo);

    const info = await (remoteAccessService as any).ensureUserRemoteAccessTunnelInitialized(userId);

    expect(info).toBe(newInfo);
    expect(reachabilitySpy).not.toHaveBeenCalled();
    expect(startupSpy).toHaveBeenCalledWith(userId);
  });

  test('marks restored tunnel for immediate verification when gateway is still initializing', async () => {
    const userId = 'test-user';
    const tunnelUrl = 'https://persisted-api.aglit.ai';
    const savedAt = new Date().toISOString();
    (remoteAccessService as any).remoteGatewayReady = false;

    await (remoteAccessService as any).saveUserTunnelState(userId, {
      tunnelUrl,
      pid: 3210,
      localPort: 49118,
      savedAt,
      lastSeenAt: savedAt,
    });

    const killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    const reachabilitySpy = jest.spyOn(remoteAccessService as any, 'checkTunnelReachability');

    const info = await (remoteAccessService as any).ensureUserRemoteAccessTunnelInitialized(userId);

    expect(info.url).toBe(tunnelUrl);
    expect(killSpy).toHaveBeenCalledWith(3210, 0);
    expect(reachabilitySpy).not.toHaveBeenCalled();
    expect((remoteAccessService as any).userRemoteAccessPendingReachabilityVerification).toBe(true);
  });

  test('replaces restored stale tunnel immediately on first post-ready health check', async () => {
    const userId = 'test-user';
    const staleUrl = 'https://stale-api.aglit.ai';
    const freshUrl = 'https://fresh-api.aglit.ai';
    const savedAt = new Date(Date.now() - 60_000).toISOString();

    (remoteAccessService as any).remoteGatewayReady = true;
    (remoteAccessService as any).userTunnelCooldownUntil = null;
    (remoteAccessService as any).userRemoteAccessTunnel = {
      process: {
        pid: 6543,
        kill: () => true,
        killed: false,
      },
      info: {
        targetType: 'user',
        agentId: undefined,
        userId,
        url: staleUrl,
        localPort: 49118,
        startedAt: savedAt,
        lastHeartbeat: savedAt,
        status: 'active',
      },
    };
    (remoteAccessService as any).userRemoteAccessPendingReachabilityVerification = true;

    jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    jest.spyOn(remoteAccessService as any, 'checkTunnelReachability').mockResolvedValue(false);

    const newInfo = {
      targetType: 'user' as const,
      agentId: undefined,
      userId,
      url: freshUrl,
      localPort: 49118,
      startedAt: new Date().toISOString(),
      lastHeartbeat: new Date().toISOString(),
      status: 'active' as const,
    };

    const startupSpy = jest
      .spyOn(remoteAccessService as any, 'ensureUserRemoteAccessTunnelInitialized')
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
          tunnelUrl: freshUrl,
          pid: 9876,
          localPort: newInfo.localPort,
          savedAt: newInfo.startedAt,
          lastSeenAt: newInfo.lastHeartbeat,
        });
        return newInfo;
      });

    await (remoteAccessService as any).monitorUserRemoteAccessTunnel();

    expect(startupSpy).toHaveBeenCalledWith(userId);
    expect((remoteAccessService as any).userRemoteAccessFailureCount).toBe(0);
    expect((remoteAccessService as any).userRemoteAccessPendingReachabilityVerification).toBe(
      false
    );

    const storedState = await storageManager.get('remote-access/user-tunnels', userId);
    expect(storedState?.tunnelUrl).toBe(freshUrl);
  });

  test('keeps retry loop armed when startup fails while anywhere access is enabled', async () => {
    const userId = 'test-user';
    const remoteAccessServiceAny = remoteAccessService as any;

    remoteAccessServiceAny.resolveUserRemoteAccessOwnerId = jest
      .fn<() => Promise<string>>()
      .mockResolvedValue(userId);
    remoteAccessServiceAny.getUserRemoteAccessSetting = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(true);
    remoteAccessServiceAny.anyUserHasAnywhereAccessEnabled = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(false);
    remoteAccessServiceAny.enableUserRemoteAccess = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error('Verification service unreachable: network offline'));
    const heartbeatSpy = jest
      .spyOn(remoteAccessServiceAny, 'startUserRemoteAccessHeartbeat')
      .mockImplementation(() => undefined);
    const recoverySpy = jest
      .spyOn(remoteAccessServiceAny, 'scheduleUserRemoteAccessConnectorRecovery')
      .mockImplementation(() => undefined);

    await remoteAccessServiceAny.doEnsureUserRemoteAccessForOwner();

    expect(remoteAccessServiceAny.agentTunnelProvisioningAllowed).toBe(true);
    expect(remoteAccessServiceAny.userRemoteAccessUserId).toBe(userId);
    expect(remoteAccessServiceAny.userRemoteAccessPendingReachabilityVerification).toBe(true);
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);
    expect(recoverySpy).toHaveBeenCalledWith(
      expect.stringContaining('user remote access ensure failed'),
      60_000
    );
  });

  test('keeps retry loop armed when tunnel provider dependencies are unavailable', async () => {
    const userId = 'test-user';
    const remoteAccessServiceAny = remoteAccessService as any;

    remoteAccessServiceAny.resolveUserRemoteAccessOwnerId = jest
      .fn<() => Promise<string>>()
      .mockResolvedValue(userId);
    remoteAccessServiceAny.getUserRemoteAccessSetting = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(true);
    remoteAccessServiceAny.anyUserHasAnywhereAccessEnabled = jest
      .fn<() => Promise<boolean>>()
      .mockResolvedValue(false);
    remoteAccessServiceAny.enableUserRemoteAccess = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error('Tunnel provider dependencies are unavailable'));
    const heartbeatSpy = jest
      .spyOn(remoteAccessServiceAny, 'startUserRemoteAccessHeartbeat')
      .mockImplementation(() => undefined);
    const recoverySpy = jest
      .spyOn(remoteAccessServiceAny, 'scheduleUserRemoteAccessConnectorRecovery')
      .mockImplementation(() => undefined);

    await remoteAccessServiceAny.doEnsureUserRemoteAccessForOwner();

    expect(remoteAccessServiceAny.userRemoteAccessPendingReachabilityVerification).toBe(true);
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);
    expect(recoverySpy).toHaveBeenCalledWith(
      expect.stringContaining('user remote access ensure failed'),
      60_000
    );
  });

  test('does not expose user tunnel URL before startup reachability succeeds', async () => {
    const remoteAccessServiceAny = remoteAccessService as any;
    remoteAccessServiceAny.resolveUserRemoteAccessOwnerId = jest
      .fn<() => Promise<null>>()
      .mockResolvedValue(null);
    remoteAccessServiceAny.userRemoteAccessTunnel = {
      process: {
        pid: 1234,
        kill: () => true,
        killed: false,
      },
      info: {
        targetType: 'user',
        agentId: undefined,
        userId: 'test-user',
        url: 'https://starting-api.aglit.ai',
        localPort: 49118,
        startedAt: new Date().toISOString(),
        status: 'starting',
      },
    };

    const info = await remoteAccessService.getUserRemoteAccessInfo();

    expect(info.enabled).toBe(true);
    expect(info.tunnelUrl).toBeNull();
  });

  test('retries user tunnel startup reachability before returning success', async () => {
    jest.useFakeTimers();
    const remoteAccessServiceAny = remoteAccessService as any;
    const reachabilitySpy = jest
      .spyOn(remoteAccessServiceAny, 'checkTunnelReachability')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const waitPromise = remoteAccessServiceAny.waitForUserRemoteAccessTunnelReachability(
      'https://starting-api.aglit.ai'
    );

    await Promise.resolve();
    expect(reachabilitySpy).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(2_000);

    await expect(waitPromise).resolves.toBe(true);
    expect(reachabilitySpy).toHaveBeenCalledTimes(2);
  });

  test('re-arms connector recovery while verification remains pending', async () => {
    jest.useFakeTimers();
    const remoteAccessServiceAny = remoteAccessService as any;

    remoteAccessServiceAny.userRemoteAccessUserId = 'test-user';
    remoteAccessServiceAny.userRemoteAccessPendingReachabilityVerification = true;
    const monitorSpy = jest
      .spyOn(remoteAccessServiceAny, 'monitorUserRemoteAccessTunnel')
      .mockResolvedValue(undefined);

    remoteAccessServiceAny.scheduleUserRemoteAccessConnectorRecovery('network outage');

    expect(remoteAccessServiceAny.userRemoteAccessRecoveryTimer).not.toBeNull();

    await jest.advanceTimersByTimeAsync(10_000);

    expect(monitorSpy).toHaveBeenCalledTimes(1);
    expect(remoteAccessServiceAny.userRemoteAccessRecoveryTimer).not.toBeNull();
  });
});
