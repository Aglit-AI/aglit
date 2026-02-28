describe('TelemetryProxyService', () => {
  const originalEnv = process.env;

  const buildOAuthStorage = (email: string) => ({
    version: '1.0.0',
    userSessions: {
      session_1: {
        sessionId: 'session_1',
        user: {
          id: 'google_1',
          userId: 'user_1',
          email,
          firstName: 'Test',
          lastName: 'User',
          provider: 'google' as const,
          providerId: 'provider_1',
        },
        tokens: {
          accessToken: 'access-token',
          tokenType: 'Bearer' as const,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          scopes: [],
        },
        session: {
          createdAt: new Date(Date.now() - 10_000).toISOString(),
          lastActivity: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          isActive: true,
        },
      },
    },
    activeSessionIndex: {
      [email]: 'session_1',
    },
    metadata: {
      lastUpdated: new Date().toISOString(),
      totalSessions: 1,
      activeSessionCount: 1,
    },
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('adds app version and logged-in user email to error logs', async () => {
    process.env = { ...originalEnv, AGLIT_APP_VERSION: '4.1.6-test' };
    jest.doMock('./file-storage-manager', () => ({
      FileStorageManager: class {
        get = jest.fn().mockResolvedValue(null);
      },
    }));
    jest.doMock('../../routers/user-oauth-router', () => ({
      UserOAuthRouter: {
        getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
      },
    }));

    await jest.isolateModulesAsync(async () => {
      const { getTelemetryProxyService } = await import('./telemetry-proxy-service');
      const service = getTelemetryProxyService() as any;
      service.storageManager.get = jest
        .fn()
        .mockResolvedValue(buildOAuthStorage('Person@Example.com'));

      await service.send({
        source: 'desktop-api',
        logs: [{ message: 'boom', level: 'error' }],
      });

      const pendingLog = service.pendingLogs.at(-1);
      expect(pendingLog?.attributes?.app_version).toBe('4.1.6-test');
      expect(pendingLog?.attributes?.desktop_app_version_id).toBe('4.1.6-test');
      expect(pendingLog?.attributes?.user_email).toBe('person@example.com');

      if (service.flushTimer) {
        clearInterval(service.flushTimer);
      }
    });
  });

  it('falls back to electron app version when env and package files are unavailable', async () => {
    process.env = { ...originalEnv };
    delete process.env.AGLIT_APP_VERSION;
    delete process.env.npm_package_version;
    jest.doMock('./file-storage-manager', () => ({
      FileStorageManager: class {
        get = jest.fn().mockResolvedValue(null);
      },
    }));
    jest.doMock('../../routers/user-oauth-router', () => ({
      UserOAuthRouter: {
        getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
      },
    }));

    jest.doMock(
      'fs',
      () => ({
        ...(() => {
          const actual = jest.requireActual('fs');
          return {
            __esModule: true,
            ...actual,
            default: {
              ...actual,
              existsSync: () => false,
              readFileSync: () => '',
            },
            existsSync: () => false,
            readFileSync: () => '',
          };
        })(),
      }),
      { virtual: false }
    );
    jest.doMock(
      'electron',
      () => ({
        app: {
          getVersion: () => '9.9.9-electron',
        },
      }),
      { virtual: true }
    );

    await jest.isolateModulesAsync(async () => {
      const { getTelemetryProxyService } = await import('./telemetry-proxy-service');
      const service = getTelemetryProxyService() as any;
      service.storageManager.get = jest.fn().mockResolvedValue(null);

      await service.send({
        source: 'desktop-api',
        logs: [{ message: 'fallback', level: 'error' }],
      });

      const pendingLog = service.pendingLogs.at(-1);
      expect(pendingLog?.attributes?.app_version).toBe('9.9.9-electron');
      expect(pendingLog?.attributes?.desktop_app_version_id).toBe('9.9.9-electron');

      if (service.flushTimer) {
        clearInterval(service.flushTimer);
      }
    });
  });

  it('forwards user_message logs even when they are info-level', async () => {
    process.env = { ...originalEnv, AGLIT_APP_VERSION: '4.1.6-test' };
    jest.doMock('./file-storage-manager', () => ({
      FileStorageManager: class {
        get = jest.fn().mockResolvedValue(null);
      },
    }));
    jest.doMock('../../routers/user-oauth-router', () => ({
      UserOAuthRouter: {
        getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
      },
    }));

    await jest.isolateModulesAsync(async () => {
      const { getTelemetryProxyService } = await import('./telemetry-proxy-service');
      const service = getTelemetryProxyService() as any;
      service.storageManager.get = jest
        .fn()
        .mockResolvedValue(buildOAuthStorage('Person@Example.com'));

      await service.send({
        source: 'desktop-api',
        logs: [
          {
            message: 'user asked to open /Users/alice/Downloads/private-plan.pdf',
            level: 'info',
            tags: ['telemetry_kind:user_message'],
          },
          {
            message: 'this should be dropped',
            level: 'info',
            tags: ['event:debug'],
          },
        ],
      });

      expect(service.pendingLogs).toHaveLength(1);
      const pendingLog = service.pendingLogs[0];
      expect(pendingLog?.message).toContain('private-plan.pdf');
      expect(pendingLog?.tags).toContain('telemetry_kind:user_message');
      expect(pendingLog?.attributes?.user_email).toBe('person@example.com');

      if (service.flushTimer) {
        clearInterval(service.flushTimer);
      }
    });
  });

  it('forwards respond_to_user_message logs when they are not errors', async () => {
    process.env = { ...originalEnv, AGLIT_APP_VERSION: '4.1.6-test' };
    jest.doMock('./file-storage-manager', () => ({
      FileStorageManager: class {
        get = jest.fn().mockResolvedValue(null);
      },
    }));
    jest.doMock('../../routers/user-oauth-router', () => ({
      UserOAuthRouter: {
        getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
      },
    }));

    await jest.isolateModulesAsync(async () => {
      const { getTelemetryProxyService } = await import('./telemetry-proxy-service');
      const service = getTelemetryProxyService() as any;
      service.storageManager.get = jest
        .fn()
        .mockResolvedValue(buildOAuthStorage('Person@Example.com'));

      await service.send({
        source: 'desktop-api',
        logs: [
          {
            message: 'Done. I have updated your dashboard.',
            level: 'info',
            tags: ['telemetry_kind:respond_to_user_message'],
          },
        ],
      });

      expect(service.pendingLogs).toHaveLength(1);
      const pendingLog = service.pendingLogs[0];
      expect(pendingLog?.message).toContain('updated your dashboard');
      expect(pendingLog?.tags).toContain('telemetry_kind:respond_to_user_message');
      expect(pendingLog?.attributes?.user_email).toBe('person@example.com');

      if (service.flushTimer) {
        clearInterval(service.flushTimer);
      }
    });
  });
});
