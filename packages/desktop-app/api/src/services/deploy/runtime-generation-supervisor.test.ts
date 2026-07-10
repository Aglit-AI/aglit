import 'reflect-metadata';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

import {
  RuntimeGenerationSupervisor,
  isLongLivedRemoteProxyRequest,
  shouldInstallManagedAppViaCanonicalPath,
} from './runtime-generation-supervisor';

describe('RuntimeGenerationSupervisor managed app paths', () => {
  it('does not treat staged mac app bundles as the canonical app path', () => {
    expect(
      shouldInstallManagedAppViaCanonicalPath(
        '/Applications/.aglit-deploys/deploy-1.stage/Aglit AI.app',
        '/Applications/Aglit AI.app'
      )
    ).toBe(false);
  });

  it('identifies the canonical managed mac app path', () => {
    expect(
      shouldInstallManagedAppViaCanonicalPath(
        '/Applications/Aglit AI.app',
        '/Applications/Aglit AI.app'
      )
    ).toBe(process.platform === 'darwin');
  });

  it('does not canonicalize non-app executables', () => {
    expect(
      shouldInstallManagedAppViaCanonicalPath('/tmp/aglit-runtime', '/Applications/Aglit AI.app')
    ).toBe(false);
  });

  it('preserves relative framework symlinks when copying staged app bundles', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-app-copy-'));
    try {
      const sourceApp = path.join(tempRoot, 'deploy.stage', 'Aglit AI.app');
      const frameworkRoot = path.join(
        sourceApp,
        'Contents',
        'Frameworks',
        'Electron Framework.framework'
      );
      fs.mkdirSync(path.join(frameworkRoot, 'Versions', 'A', 'Resources'), { recursive: true });
      fs.writeFileSync(path.join(frameworkRoot, 'Versions', 'A', 'Resources', 'icudtl.dat'), 'icu');
      fs.symlinkSync('A', path.join(frameworkRoot, 'Versions', 'Current'));
      fs.symlinkSync('Versions/Current/Resources', path.join(frameworkRoot, 'Resources'));

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      supervisor.appPath = path.join(tempRoot, 'Aglit AI.app');

      const prepared = supervisor.prepareGenerationAppPath(sourceApp, 'deploy-test', {
        preserveCanonicalApp: true,
      });
      const copiedFrameworkRoot = path.join(
        prepared.appPath,
        'Contents',
        'Frameworks',
        'Electron Framework.framework'
      );

      expect(fs.readlinkSync(path.join(copiedFrameworkRoot, 'Resources'))).toBe(
        'Versions/Current/Resources'
      );
      expect(fs.existsSync(path.join(copiedFrameworkRoot, 'Resources', 'icudtl.dat'))).toBe(true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('RuntimeGenerationSupervisor zero-outage routing', () => {
  const makeSupervisor = () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    supervisor.persistState = jest.fn();
    supervisor.storageManager = {
      ...supervisor.storageManager,
      put: jest.fn().mockResolvedValue(undefined),
    };
    supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(0);
    return supervisor;
  };

  const request = (url: string, headers: Record<string, string> = {}) =>
    ({
      url,
      headers: { host: '127.0.0.1:49118', ...headers },
    }) as any;

  it('repairs an invalid active generation id to an existing live generation', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'missing-promote-id',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        recovered: {
          id: 'recovered',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          pid: 900_001,
          status: 'starting',
          startedAt: Date.now(),
          lastHealth: {
            ok: false,
            mainOk: false,
            remoteOk: false,
            checkedAt: Date.now(),
            error: 'startup',
          },
        },
      },
    };

    supervisor.spawnGeneration = jest.fn();

    await supervisor.ensureActiveGeneration('unit test');

    expect(supervisor.state.activeGenerationId).toBe('recovered');
    expect(supervisor.state.generations.recovered.status).toBe('ready');
    expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
    expect(supervisor.persistState).toHaveBeenCalled();
  });

  it('keeps active pinned session traffic on the draining generation after promotion', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:chat-old': 'old', 'streamId:stream-old': 'old' },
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
      activeTerminalSessions: 0,
      activeWebRtcSessions: 1,
      activeSessionIds: ['chat-old', 'stream-old'],
    });
    supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([]);

    await supervisor.promoteGeneration('next');

    expect(supervisor.state.activeGenerationId).toBe('next');
    expect(supervisor.state.generations.old.status).toBe('draining');
    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-old'))
    ).resolves.toMatchObject({ id: 'old' });
    expect(
      await supervisor.selectGeneration(request('/remote-access/api/sessions/stream-old'))
    ).toMatchObject({ id: 'old' });
    expect(
      await supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-new'))
    ).toMatchObject({ id: 'next' });
  });

  it('does not resolve promotion until the active generation is durably persisted', async () => {
    const supervisor = makeSupervisor();
    let resolveWrite!: () => void;
    supervisor.storageManager.put = jest.fn(
      () =>
        new Promise<void>(resolve => {
          resolveWrite = resolve;
        })
    );
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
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
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });
    supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([]);

    let resolved = false;
    const promotion = supervisor.promoteGeneration('next').then(() => {
      resolved = true;
    });
    await new Promise(resolve => setImmediate(resolve));

    expect(supervisor.storageManager.put).toHaveBeenCalledWith(
      'deploy',
      'runtime-generations',
      expect.objectContaining({
        activeGenerationId: 'next',
        generations: expect.objectContaining({
          old: expect.objectContaining({ status: 'draining' }),
          next: expect.objectContaining({ status: 'ready' }),
        }),
      })
    );
    expect(resolved).toBe(false);

    resolveWrite();
    await promotion;

    expect(resolved).toBe(true);
  });

  it('keeps carried remote sessions available in the previous generation during rollout overlap', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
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
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });
    supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([
      {
        sessionId: 'remote-session-old',
        status: 'active',
        encryptionServerPrivateKey: 'server-private-key',
      },
    ]);
    supervisor.importRemoteSessionsToGeneration = jest.fn().mockResolvedValue(undefined);
    supervisor.pruneMigratedRemoteSessionsOnGeneration = jest.fn().mockResolvedValue(undefined);
    supervisor.reapDrainedGenerations = jest.fn().mockResolvedValue(undefined);

    await supervisor.promoteGeneration('next');

    expect(supervisor.importRemoteSessionsToGeneration).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'next' }),
      [expect.objectContaining({ sessionId: 'remote-session-old' })],
      expect.any(Number)
    );
    expect(supervisor.pruneMigratedRemoteSessionsOnGeneration).not.toHaveBeenCalled();
    expect(supervisor.reapDrainedGenerations).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');
  });

  it('keeps explicit runtime session header traffic on the draining generation after promotion', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:chat-old': 'old' },
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'draining',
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

    await expect(
      supervisor.selectGeneration(
        request('/remote-access/api/chats/remote-desktop/webrtc/connect', {
          'x-aglit-runtime-session-id': 'chat-old',
        })
      )
    ).resolves.toMatchObject({ id: 'old' });
  });

  it('promotes a healthy candidate when previous generation handoff is unresponsive', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.state = {
        activeGenerationId: 'old',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: {
          old: {
            id: 'old',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49217,
            remotePort: 49218,
            status: 'ready',
            startedAt: Date.now() - 60_000,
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
      supervisor.getDrainStatus = jest.fn().mockReturnValue(new Promise(() => {}));
      supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([]);

      const promote = supervisor.promoteGeneration('next');
      await jest.advanceTimersByTimeAsync(3_100);
      await promote;

      expect(supervisor.state.activeGenerationId).toBe('next');
      expect(supervisor.state.generations.old.status).toBe('draining');
      expect(supervisor.state.sessionPins).toEqual({});
      expect(
        await supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-new'))
      ).toMatchObject({ id: 'next' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('allows promotion while active WebRTC desktop streams stay pinned to the previous generation', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'old',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
    };
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        old: active,
      },
    };
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 1,
      activeSessionIds: ['chat-1'],
      activeWebRtcSessionIds: ['rdw-1'],
    });

    await expect(supervisor.assertPromotionWillNotInterruptActiveWebRtc(active)).resolves.toBeUndefined();
    await expect(
      supervisor.assertPromotionWillNotInterruptActiveWebRtc(active, {
        allowActiveWebRtcPromotion: true,
      })
    ).resolves.toBeUndefined();
  });

  it('refuses to promote a candidate before its public canary passes', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now() - 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/.aglit-deploys/deploy-next.stage/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };
    supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyPublicCandidateCanary = jest
      .fn()
      .mockRejectedValue(new Error('public canary failed'));
    supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

    await expect(supervisor.promoteGenerationWithRollback('next')).rejects.toThrow(
      'public canary failed'
    );

    expect(supervisor.verifyCandidateGenerationRouting).toHaveBeenCalledWith('next', 120_000);
    expect(supervisor.verifyPublicCandidateCanary).toHaveBeenCalledWith('next', 120_000);
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
    expect(supervisor.state.activeGenerationId).toBe('old');
  });

  it('refuses to promote over an active macOS generation until desktop capture is ready', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    const previousTimeoutEnv = process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS = '5';
    try {
      const supervisor = makeSupervisor();
      supervisor.state = {
        activeGenerationId: 'old',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: {
          old: {
            id: 'old',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49217,
            remotePort: 49218,
            status: 'ready',
            startedAt: Date.now() - 60_000,
            desktopCaptureReady: true,
          },
          next: {
            id: 'next',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49237,
            remotePort: 49238,
            pid: 900_005,
            status: 'ready',
            startedAt: Date.now(),
            desktopCaptureReady: false,
          },
        },
      };
      supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
      supervisor.verifyPublicCandidateCanary = jest.fn().mockResolvedValue(undefined);
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      await expect(supervisor.promoteGenerationWithRollback('next')).rejects.toThrow(
        /did not report desktop capture ready/
      );
      expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
      expect(supervisor.state.activeGenerationId).toBe('old');
    } finally {
      if (previousTimeoutEnv === undefined) {
        delete process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS;
      } else {
        process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS = previousTimeoutEnv;
      }
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  });

  it('promotes a macOS generation after it reports desktop capture ready', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.state = {
        activeGenerationId: 'old',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: {
          old: {
            id: 'old',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49217,
            remotePort: 49218,
            status: 'ready',
            startedAt: Date.now() - 60_000,
            desktopCaptureReady: true,
          },
          next: {
            id: 'next',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49237,
            remotePort: 49238,
            pid: 900_006,
            status: 'ready',
            startedAt: Date.now(),
            desktopCaptureReady: false,
          },
        },
      };
      supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
      supervisor.verifyPublicCandidateCanary = jest.fn().mockResolvedValue(undefined);
      supervisor.verifyActiveGenerationRouting = jest.fn().mockResolvedValue(undefined);
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      const promotion = supervisor.promoteGenerationWithRollback('next');
      await Promise.resolve();
      supervisor.state.generations.next.desktopCaptureReady = true;
      await jest.advanceTimersByTimeAsync(1000);

      await expect(promotion).resolves.toMatchObject({
        requestedGenerationId: 'next',
        activeGenerationId: 'next',
      });
      expect(supervisor.promoteGeneration).toHaveBeenCalledWith('next');
    } finally {
      jest.useRealTimers();
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  });

  it('does not commit canonical app replacement when deploy candidate validation fails', async () => {
    const supervisor = makeSupervisor();
    const commit = jest.fn();
    const rollback = jest.fn();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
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
      },
    };
    supervisor.prepareGenerationAppPath = jest.fn().mockReturnValue({
      appPath: '/Applications/.aglit-deploys/generations/next/Aglit AI.app',
      commit,
      rollback,
    });
    supervisor.assertPromotionWillNotInterruptActiveWebRtc = jest.fn().mockResolvedValue(undefined);
    supervisor.spawnGeneration = jest.fn().mockImplementation(async ({ id, appPath }) => {
      const generation = {
        id,
        appPath,
        mainPort: 49237,
        remotePort: 49238,
        pid: 900_002,
        status: 'starting',
        startedAt: Date.now(),
      };
      supervisor.state.generations[id] = generation;
      return generation;
    });
    supervisor.waitForGenerationReady = jest.fn().mockImplementation(async (id: string) => {
      const generation = supervisor.state.generations[id];
      generation.status = 'ready';
      generation.lastHealth = {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now(),
      };
      return generation;
    });
    supervisor.verifyCandidateGenerationRouting = jest
      .fn()
      .mockRejectedValue(new Error('candidate routed verification failed'));
    supervisor.verifyPublicCandidateCanary = jest.fn();
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn();
    supervisor.promoteGeneration = jest.fn();
    supervisor.verifyActiveGenerationRouting = jest.fn();

    const req = Readable.from([
      JSON.stringify({ appPath: '/Applications/Aglit AI.app', generationId: 'next' }),
    ]) as any;
    req.method = 'POST';
    req.url = '/__aglit/deploy/promote';
    req.headers = { host: '127.0.0.1:49118' };
    const res = {
      statusCode: 0,
      headers: {} as Record<string, string>,
      body: '',
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end(payload: string) {
        this.body = payload;
      },
    };

    await supervisor.handleRequest(req, res as any);

    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body)).toMatchObject({
      success: false,
      error: 'Generation promotion failed; active generation was preserved',
      activeGenerationId: 'old',
    });
    expect(supervisor.prepareGenerationAppPath).toHaveBeenCalledWith(
      '/Applications/Aglit AI.app',
      'next',
      { preserveCanonicalApp: true }
    );
    expect(supervisor.verifyCandidateGenerationRouting).toHaveBeenCalledWith('next', 120_000);
    expect(supervisor.verifyPublicCandidateCanary).not.toHaveBeenCalled();
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalled();
    expect(supervisor.state.activeGenerationId).toBe('old');
    expect(supervisor.state.generations.next.status).toBe('failed');
  });

  it('reports the active generation id after a successful promote request', async () => {
    const supervisor = makeSupervisor();
    const commit = jest.fn();
    const rollback = jest.fn();
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: {},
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
      },
    };
    supervisor.prepareGenerationAppPath = jest.fn().mockReturnValue({
      appPath: '/Applications/.aglit-deploys/generations/next/Aglit AI.app',
      commit,
      rollback,
    });
    supervisor.assertPromotionWillNotInterruptActiveWebRtc = jest.fn().mockResolvedValue(undefined);
    supervisor.spawnGeneration = jest.fn().mockImplementation(async ({ id, appPath }) => {
      const generation = {
        id,
        appPath,
        mainPort: 49237,
        remotePort: 49238,
        pid: 900_004,
        status: 'starting',
        startedAt: Date.now(),
      };
      supervisor.state.generations[id] = generation;
      return generation;
    });
    supervisor.waitForGenerationReady = jest.fn().mockImplementation(async (id: string) => {
      const generation = supervisor.state.generations[id];
      generation.status = 'ready';
      generation.lastHealth = {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now(),
      };
      return generation;
    });
    supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyPublicCandidateCanary = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn().mockImplementation(async (id: string) => {
      supervisor.state.activeGenerationId = id;
      supervisor.state.generations.old.status = 'draining';
      supervisor.state.generations[id].status = 'ready';
    });
    supervisor.verifyActiveGenerationRouting = jest.fn().mockResolvedValue(undefined);

    const req = Readable.from([
      JSON.stringify({ appPath: '/Applications/Aglit AI.app', generationId: 'next' }),
    ]) as any;
    req.method = 'POST';
    req.url = '/__aglit/deploy/promote';
    req.headers = { host: '127.0.0.1:49118' };
    const res = {
      statusCode: 0,
      headers: {} as Record<string, string>,
      body: '',
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end(payload: string) {
        this.body = payload;
      },
    };

    await supervisor.handleRequest(req, res as any);

    const body = JSON.parse(res.body);
    expect(res.statusCode).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestedGenerationId: 'next',
      activeGenerationId: 'next',
      generation: {
        id: 'next',
      },
      activeGeneration: {
        id: 'next',
      },
    });
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).not.toHaveBeenCalled();
  });

  it('does not create routing pins from public or remote auth cookies and headers', async () => {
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
      supervisor.selectGeneration(
        request('/remote-access/api/health', {
          cookie: 'aglit_session_id=auth-cookie; aglit_remote_session=remote-auth',
          'x-aglit-public-chat-session': 'public-auth-header',
          'x-aglit-remote-session': 'remote-auth-header',
        })
      )
    ).resolves.toMatchObject({ id: 'active' });

    expect(supervisor.state.sessionPins).toEqual({});
  });

  it('does not route desktop capture traffic to an unpromoted candidate generation', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
      desktopCaptureReady: false,
      lastHealth: {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now(),
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        active,
        candidate: {
          id: 'candidate',
          appPath: '/Applications/.aglit-deploys/generations/candidate/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          pid: 900_008,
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
    supervisor.probeGenerationDesktopCaptureReady = jest.fn().mockResolvedValue(false);

    await expect(
      supervisor.selectGeneration(
        request('/remote-access/api/chats/chat-1/live-streams/desktop/start?agentId=root-agent')
      )
    ).resolves.toMatchObject({ id: 'active' });
  });

  it('keeps long-lived WebRTC event streams on the active generation instead of a candidate', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
      desktopCaptureReady: false,
      lastHealth: {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now(),
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        active,
        candidate: {
          id: 'candidate',
          appPath: '/Applications/.aglit-deploys/generations/candidate/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          pid: 900_009,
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
    supervisor.probeGenerationDesktopCaptureReady = jest.fn().mockResolvedValue(false);

    await expect(
      supervisor.selectGeneration(
        request(
          '/remote-access/api/chats/chat-1/remote-desktop/webrtc/sessions/rdw-1/events?since=0'
        )
      )
    ).resolves.toMatchObject({ id: 'active' });
  });

  it('does not keep a draining generation alive for terminal-only activity', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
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
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 1,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('ignores stale pins when their draining generation is no longer routable', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:chat-old': 'old' },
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
    expect(supervisor.state.sessionPins['sessionId:chat-old']).toBeUndefined();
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

  it('does not restart the Cloudflare connector when public alias reaches the supervisor with 503', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url: URL | RequestInfo) => {
      const rawUrl = String(url);
      if (rawUrl.startsWith('https://device-api.aglit.ai/')) {
        return { ok: false, status: 503, json: async () => ({ status: 'unavailable' }) } as any;
      }
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) } as any;
    }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.tunnelProcess = { pid: process.pid };
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      await supervisor.monitorCloudflareTunnel();

      expect(supervisor.ensureCloudflareTunnel).not.toHaveBeenCalled();
      expect(supervisor.cloudflarePublicAliasFailures).toBeNull();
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

  it('clears stale route pins while preserving live WebRTC drain work', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    const child = { kill: jest.fn() };
    supervisor.children.set('old', child);
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: {
        'sessionId:dead-session': 'old',
        'streamId:dead-session': 'old',
        'sessionId:live-session': 'old',
        'streamId:live-session': 'old',
        'sessionId:next-session': 'next',
      },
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
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 1,
      activeSessionIds: ['live-session'],
      activeWebRtcSessionIds: ['live-session'],
    });

    await supervisor.reapDrainedGenerations();

    expect(child.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');
    expect(supervisor.state.sessionPins).toEqual({
      'sessionId:live-session': 'old',
      'streamId:live-session': 'old',
      'sessionId:next-session': 'next',
    });
  });

  it('keeps the previous generation during deploy until the public alias is healthy', async () => {
    const supervisor = makeSupervisor();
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
          drainingSince: Date.now() - 1_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/.aglit-deploys/generations/next/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            publicAliasOk: false,
            publicAliasUrl: 'https://device-api.aglit.ai/remote-access/api/health',
            publicAliasStatus: 530,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.previousActiveGenerationId = 'old';
    supervisor.lastPromoteTimestamp = Date.now();
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });

    await supervisor.reapDrainedGenerations();

    expect(supervisor.getDrainStatus).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');

    supervisor.state.generations.next.lastHealth.publicAliasOk = true;
    supervisor.state.generations.next.lastHealth.publicAliasStatus = 200;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.getDrainStatus).toHaveBeenCalledWith(supervisor.state.generations.old);
    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('does not reap a starting deploy candidate before health can pass', async () => {
    const supervisor = makeSupervisor();
    const candidateChild = { kill: jest.fn() };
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
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
        candidate: {
          id: 'candidate',
          appPath: '/Applications/.aglit-deploys/generations/candidate/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'starting',
          startedAt: Date.now(),
        },
      },
    };
    supervisor.children.set('candidate', candidateChild);
    supervisor.getDrainStatus = jest.fn().mockResolvedValue(null);

    await supervisor.reapDrainedGenerations();

    expect(candidateChild.kill).not.toHaveBeenCalled();
    expect(supervisor.getDrainStatus).not.toHaveBeenCalledWith(
      supervisor.state.generations.candidate
    );
    expect(supervisor.state.generations.candidate.status).toBe('starting');
  });

  it('does not reap a ready deploy candidate before it is promoted', async () => {
    const supervisor = makeSupervisor();
    const candidateChild = { kill: jest.fn() };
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
          promotedAt: Date.now() - 60_000,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
        candidate: {
          id: 'candidate',
          appPath: '/Applications/.aglit-deploys/generations/candidate/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.children.set('candidate', candidateChild);
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });

    await supervisor.reapDrainedGenerations();

    expect(candidateChild.kill).not.toHaveBeenCalled();
    expect(supervisor.getDrainStatus).not.toHaveBeenCalledWith(
      supervisor.state.generations.candidate
    );
    expect(supervisor.state.generations.candidate.status).toBe('ready');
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

  it('does not restart the active generation on brief remote-only health failures', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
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
        generations: {
          active,
        },
      };
      supervisor.spawnGeneration = jest.fn();
      supervisor.waitForGenerationReady = jest.fn();
      supervisor.promoteGeneration = jest.fn();

      const failedHealth = {
        ok: false,
        mainOk: true,
        remoteOk: false,
        checkedAt: Date.now(),
        error: 'remote health check failed',
      };

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await supervisor.recoverActiveGenerationAfterHealthFailure(active, failedHealth);
      }

      expect(supervisor.spawnGeneration).not.toHaveBeenCalled();

      supervisor.spawnGeneration.mockResolvedValue({
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
      });
      supervisor.waitForGenerationReady.mockResolvedValue({});
      supervisor.promoteGeneration.mockResolvedValue(undefined);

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

  it('reports recover-active failure when no active generation is restored', async () => {
    const supervisor = makeSupervisor();
    supervisor.ensureActiveGeneration = jest.fn().mockResolvedValue(undefined);
    supervisor.state = {
      activeGenerationId: null,
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {},
    };
    const res = {
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await supervisor.handleControlRequest(
      { ...request('/__aglit/deploy/recover-active'), method: 'POST' },
      res
    );

    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
      success: false,
      status: 'unavailable',
    });
  });
});

describe('runtime generation supervisor proxy timeouts', () => {
  it('treats remote chat and WebRTC event streams as long-lived proxy requests', () => {
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/events/stream?agentId=agent-1'
      )
    ).toBe(true);
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions/rdw-1/events?since=0&role=viewer'
      )
    ).toBe(true);
  });

  it('keeps ordinary remote API calls on the bounded proxy timeout path', () => {
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/live-streams/desktop/start?agentId=agent-1'
      )
    ).toBe(false);
    expect(isLongLivedRemoteProxyRequest('/remote-access/api/health')).toBe(false);
  });
});
