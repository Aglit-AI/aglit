import {
  buildRuntimeGenerationPinKeys,
  RuntimeGenerationSupervisor,
  shouldInstallManagedAppViaCanonicalPath,
} from './runtime-generation-supervisor';

describe('RuntimeGenerationSupervisor routing pins', () => {
  it('pins drain-reported ids across every routed session key namespace', () => {
    expect(buildRuntimeGenerationPinKeys('session-123').sort()).toEqual(
      [
        'chatSessionId:session-123',
        'sessionId:session-123',
        'streamId:session-123',
        'webrtcSessionId:session-123',
        'windowId:session-123',
      ].sort()
    );
  });

  it('pins both raw and unprefixed values when drain reports a prefixed id', () => {
    expect(buildRuntimeGenerationPinKeys('provider-invocations:stream-456')).toEqual(
      expect.arrayContaining([
        'streamId:provider-invocations:stream-456',
        'streamId:stream-456',
        'sessionId:stream-456',
        'windowId:stream-456',
      ])
    );
  });

  it('ignores empty drain ids', () => {
    expect(buildRuntimeGenerationPinKeys('   ')).toEqual([]);
  });
});

describe('RuntimeGenerationSupervisor managed app paths', () => {
  it('keeps canonical mac app launches on the canonical path', () => {
    expect(
      shouldInstallManagedAppViaCanonicalPath(
        '/Applications/.aglit-deploys/deploy-1.stage/Aglit AI.app',
        '/Applications/Aglit AI.app'
      )
    ).toBe(process.platform === 'darwin');
  });

  it('does not canonicalize non-app executables or already canonical bundles', () => {
    expect(
      shouldInstallManagedAppViaCanonicalPath(
        '/Applications/Aglit AI.app',
        '/Applications/Aglit AI.app'
      )
    ).toBe(false);
    expect(
      shouldInstallManagedAppViaCanonicalPath('/tmp/aglit-runtime', '/Applications/Aglit AI.app')
    ).toBe(false);
  });
});

describe('RuntimeGenerationSupervisor zero-outage routing', () => {
  const makeSupervisor = () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    supervisor.persistState = jest.fn();
    return supervisor;
  };

  const request = (url: string) =>
    ({
      url,
      headers: { host: '127.0.0.1:49118' },
    }) as any;

  it('keeps existing active session traffic on the draining generation and sends new sessions to the promoted generation', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: Object.fromEntries(
        buildRuntimeGenerationPinKeys('chat-old').map(key => [key, 'old'])
      ),
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now() - 60_000,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          desktopCaptureReady: true,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 1,
      activeTerminalSessions: 1,
      activeWebRtcSessions: 1,
      activeSessionIds: ['chat-old', 'terminal-old', 'stream-old'],
    });
    supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([]);

    await supervisor.promoteGeneration('next');

    expect(supervisor.state.activeGenerationId).toBe('next');
    expect(supervisor.state.generations.old.status).toBe('draining');
    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-old'))
    ).resolves.toMatchObject({ id: 'old' });
    expect(
      await supervisor.selectGeneration(
        request('/remote-access/api/terminal-sessions/terminal-old?windowId=terminal-old')
      )
    ).toMatchObject({ id: 'next' });
    expect(
      await supervisor.selectGeneration(request('/remote-access/api/sessions/stream-old'))
    ).toMatchObject({ id: 'old' });
    expect(
      await supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-new'))
    ).toMatchObject({ id: 'next' });
  });

  it('does not route pinned traffic to a generation whose saved process has exited', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: Object.fromEntries(
        buildRuntimeGenerationPinKeys('chat-old').map(key => [key, 'old'])
      ),
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'draining',
          startedAt: Date.now() - 120_000,
          drainingSince: Date.now() - 120_000,
          pid: 999999999,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          desktopCaptureReady: true,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };

    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-old'))
    ).resolves.toMatchObject({ id: 'next' });
    expect(supervisor.state.generations.old.status).toBe('failed');
    expect(supervisor.state.sessionPins['sessionId:chat-old']).toBe('next');
  });

  it('keeps routing to the active generation during transient fresh remote health failure', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
      lastHealth: {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now() - 60_000,
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { active },
    };
    supervisor.checkGenerationHealth = jest.fn().mockResolvedValue({
      ok: false,
      mainOk: false,
      remoteOk: false,
      checkedAt: Date.now(),
      error: 'main or remote health check failed',
    });
    supervisor.recoverActiveGeneration = jest.fn().mockResolvedValue(undefined);

    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-new'))
    ).resolves.toMatchObject({ id: 'active' });

    expect(supervisor.checkGenerationHealth).toHaveBeenCalledWith(active, {
      includePublicAlias: false,
      timeoutMs: 10000,
      recoveryMode: 'threshold',
    });
  });

  it('repairs the Cloudflare connector instead of restarting the generation when only the public alias fails', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { active },
    };
    supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);
    supervisor.recoverActiveGeneration = jest.fn().mockResolvedValue(undefined);

    await supervisor.recoverActiveGenerationAfterHealthFailure(active, {
      ok: false,
      mainOk: true,
      remoteOk: true,
      publicAliasOk: false,
      publicAliasUrl: 'https://device-api.aglit.ai/remote-access/api/health',
      publicAliasStatus: 530,
      checkedAt: Date.now(),
      error: 'public alias health check failed with 530',
    });

    expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledWith(
      'public alias health check failed with 530'
    );
    expect(supervisor.recoverActiveGeneration).not.toHaveBeenCalled();
  });

  it('treats public alias failure as tunnel degradation, not failed generation health', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    const fetchMock = jest.fn(async (url: URL | RequestInfo) => {
      const rawUrl = String(url);
      if (rawUrl.startsWith('https://device-api.aglit.ai/')) {
        return { ok: false, status: 502, json: async () => ({}) } as any;
      }
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) } as any;
    });
    global.fetch = fetchMock as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.monitorCloudflareTunnel = jest.fn().mockResolvedValue(undefined);
      const active = {
        id: 'active',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'ready',
        startedAt: Date.now() - 60_000,
      };
      supervisor.state = {
        activeGenerationId: 'active',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: { active },
      };

      const health = await supervisor.checkGenerationHealth(active, {
        includePublicAlias: true,
        recoveryMode: 'none',
      });

      expect(health.ok).toBe(true);
      expect(health.mainOk).toBe(true);
      expect(health.remoteOk).toBe(true);
      expect(health.publicAliasOk).toBe(false);
      expect(supervisor.monitorCloudflareTunnel).toHaveBeenCalled();
      expect(supervisor.state.activeGenerationId).toBe('active');
    } finally {
      global.fetch = originalFetch;
      if (previousAliasUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousAliasUrl;
      }
    }
  });

  it('does not kill a draining generation until drain status is idle', async () => {
    const supervisor = makeSupervisor();
    const child = { kill: jest.fn() };
    supervisor.children.set('old', child);
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'draining',
          startedAt: Date.now() - 120_000,
          drainingSince: Date.now() - 120_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          desktopCaptureReady: true,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;
    supervisor.getDrainStatus = jest
      .fn()
      .mockResolvedValueOnce({
        activeProviderInvocations: 1,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: ['chat-old'],
      })
      .mockResolvedValueOnce({
        activeProviderInvocations: 1,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: ['chat-old'],
      })
      .mockResolvedValue({
        activeProviderInvocations: 0,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: [],
      });

    await supervisor.reapDrainedGenerations();
    expect(child.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');

    await supervisor.reapDrainedGenerations();
    expect(supervisor.state.generations.old.status).toBe('stopped');
    expect(supervisor.state.sessionPins).toEqual({});
  });

  it('restarts the active generation after an unexpected child exit', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.state = {
        activeGenerationId: 'active',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: {
          active: {
            id: 'active',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49217,
            remotePort: 49218,
            status: 'ready',
            startedAt: Date.now() - 60_000,
          },
        },
      };
      supervisor.children.set('active', { kill: jest.fn() });
      supervisor.spawnGeneration = jest.fn().mockResolvedValue({
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
      });
      supervisor.waitForGenerationReady = jest.fn().mockResolvedValue({});
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      supervisor.handleGenerationExit('active', 1, null);

      expect(supervisor.state.activeGenerationId).toBeNull();
      expect(supervisor.state.generations.active.status).toBe('failed');
      expect(supervisor.children.has('active')).toBe(false);

      await jest.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();

      expect(supervisor.spawnGeneration).toHaveBeenCalledWith({
        id: expect.stringMatching(/^gen-.+-recovery$/),
        appPath: '/Applications/Aglit AI.app',
      });
      expect(supervisor.waitForGenerationReady).toHaveBeenCalledWith('replacement', 180_000);
      expect(supervisor.promoteGeneration).toHaveBeenCalledWith('replacement');
    } finally {
      jest.useRealTimers();
    }
  });

  it('activates a live fallback generation immediately when the active child exits', () => {
    const supervisor = makeSupervisor();
    supervisor.recoverActiveGenerationAfterExit = jest.fn().mockResolvedValue(undefined);
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        active: {
          id: 'active',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now() - 60_000,
        },
        previous: {
          id: 'previous',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'draining',
          startedAt: Date.now() - 120_000,
          promotedAt: Date.now() - 120_000,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };

    supervisor.handleGenerationExit('active', 1, null);

    expect(supervisor.state.activeGenerationId).toBe('previous');
    expect(supervisor.state.generations.previous.status).toBe('ready');
    expect(supervisor.state.generations.active.status).toBe('failed');
  });

  it('restarts the active generation when health checks fail but the child stays alive', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      const child = { kill: jest.fn() };
      const active = {
        id: 'active',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'ready',
        startedAt: Date.now() - 60_000,
      };
      supervisor.state = {
        activeGenerationId: 'active',
        updatedAt: Date.now(),
        sessionPins: { 'sessionId:stale': 'active' },
        generations: {
          active,
        },
      };
      supervisor.children.set('active', child);
      supervisor.spawnGeneration = jest.fn().mockResolvedValue({
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
      });
      supervisor.waitForGenerationReady = jest.fn().mockResolvedValue({});
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      const failedHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: Date.now(),
        error: 'main or remote health check failed',
      };

      await supervisor.recoverActiveGenerationAfterHealthFailure(active, failedHealth);
      await supervisor.recoverActiveGenerationAfterHealthFailure(active, failedHealth);
      const recoveryPromise = supervisor.recoverActiveGenerationAfterHealthFailure(
        active,
        failedHealth
      );

      await jest.advanceTimersByTimeAsync(2_000);
      await recoveryPromise;

      expect(supervisor.spawnGeneration).toHaveBeenCalledWith({
        id: expect.stringMatching(/^gen-.+-recovery$/),
        appPath: '/Applications/Aglit AI.app',
      });
      expect(supervisor.waitForGenerationReady).toHaveBeenCalledWith('replacement', 180_000);
      expect(supervisor.promoteGeneration).toHaveBeenCalledWith('replacement');
    } finally {
      jest.useRealTimers();
    }
  });

  it('caps active generation restarts to avoid a crash loop', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.spawnGeneration = jest.fn().mockResolvedValue({
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
      });
      supervisor.waitForGenerationReady = jest.fn().mockResolvedValue({});
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      for (const id of ['active-1', 'active-2', 'active-3', 'active-4']) {
        supervisor.state = {
          activeGenerationId: id,
          updatedAt: Date.now(),
          sessionPins: {},
          generations: {
            [id]: {
              id,
              appPath: '/Applications/Aglit AI.app',
              mainPort: 49217,
              remotePort: 49218,
              status: 'ready',
              startedAt: Date.now() - 60_000,
            },
          },
        };
        supervisor.handleGenerationExit(id, 1, null);
        await jest.advanceTimersByTimeAsync(2_000);
        await Promise.resolve();
      }

      expect(supervisor.spawnGeneration).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});
