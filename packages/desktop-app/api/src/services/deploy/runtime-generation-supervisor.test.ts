import 'reflect-metadata';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

type RuntimeGenerationSupervisorModule = typeof import('./runtime-generation-supervisor');

const ORIGINAL_ENV = {
  AGLIT_SDK_IPC_DIR: process.env.AGLIT_SDK_IPC_DIR,
  AGLIT_SDK_IPC_CONFIG_PATH: process.env.AGLIT_SDK_IPC_CONFIG_PATH,
  AGLIT_USER_DATA_PATH: process.env.AGLIT_USER_DATA_PATH,
  AGLIT_SDK_ROTATE_TOKEN_ON_START: process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START,
};

const restoreEnv = () => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

let RuntimeGenerationSupervisor: RuntimeGenerationSupervisorModule['RuntimeGenerationSupervisor'];
let isLongLivedRemoteProxyRequest: RuntimeGenerationSupervisorModule['isLongLivedRemoteProxyRequest'];
let shouldInstallManagedAppViaCanonicalPath:
  RuntimeGenerationSupervisorModule['shouldInstallManagedAppViaCanonicalPath'];
let tempSdkRoot = '';

beforeEach(async () => {
  tempSdkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-sdk-test-'));
  const ipcDir = path.join(tempSdkRoot, 'ipc');
  process.env.AGLIT_USER_DATA_PATH = path.join(tempSdkRoot, 'user-data');
  process.env.AGLIT_SDK_IPC_DIR = ipcDir;
  process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(ipcDir, 'sdk-ipc.json');
  process.env.AGLIT_SDK_ROTATE_TOKEN_ON_START = '0';
  fs.mkdirSync(ipcDir, { recursive: true });
  fs.writeFileSync(path.join(ipcDir, 'sdk-token.json'), JSON.stringify({ token: 'sdk-token' }));

  jest.resetModules();
  ({
    RuntimeGenerationSupervisor,
    isLongLivedRemoteProxyRequest,
    shouldInstallManagedAppViaCanonicalPath,
  } = await import('./runtime-generation-supervisor'));
});

afterEach(() => {
  jest.restoreAllMocks();
  restoreEnv();
  if (tempSdkRoot) {
    fs.rmSync(tempSdkRoot, { recursive: true, force: true });
    tempSdkRoot = '';
  }
});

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

  it('preserves relative framework symlinks when copying staged app bundles', async () => {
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

      const prepared = await supervisor.prepareGenerationAppPath(sourceApp, 'deploy-test', {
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

describe('RuntimeGenerationSupervisor process handoff', () => {
  it('removes stale orphan generation profiles without touching tracked or recent profiles', async () => {
    const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-generation-profiles-'));
    try {
      process.env.AGLIT_USER_DATA_PATH = tempRoot;
      const profileRoot = path.join(tempRoot, 'deploy', 'electron-profiles');
      const staleOrphan = path.join(profileRoot, 'gen-stale-orphan');
      const tracked = path.join(profileRoot, 'gen-tracked');
      const recentOrphan = path.join(profileRoot, 'gen-recent-orphan');
      for (const profilePath of [staleOrphan, tracked, recentOrphan]) {
        fs.mkdirSync(profilePath, { recursive: true });
      }
      const staleTime = new Date(Date.now() - 60 * 60_000);
      fs.utimesSync(staleOrphan, staleTime, staleTime);
      fs.utimesSync(tracked, staleTime, staleTime);

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      await supervisor.stateLoadPromise;
      supervisor.state.generations = {
        tracked: {
          id: 'gen-tracked',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now(),
        },
      };

      await expect(supervisor.reapOrphanGenerationProfiles()).resolves.toBe(1);
      expect(fs.existsSync(staleOrphan)).toBe(false);
      expect(fs.existsSync(tracked)).toBe(true);
      expect(fs.existsSync(recentOrphan)).toBe(true);
    } finally {
      if (originalUserDataPath === undefined) {
        delete process.env.AGLIT_USER_DATA_PATH;
      } else {
        process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
      }
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('claims the singleton listener before destructive orphan cleanup', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    supervisor.listenOnStablePort = jest.fn().mockRejectedValue(new Error('already running'));
    supervisor.reapUntrackedAglitAppRoots = jest.fn();

    await expect(supervisor.start()).rejects.toThrow('already running');

    expect(supervisor.listenOnStablePort).toHaveBeenCalledTimes(1);
    expect(supervisor.reapUntrackedAglitAppRoots).not.toHaveBeenCalled();
  });

  it('coalesces overlapping generation reaps into one cleanup pass', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>(resolve => {
      releaseCleanup = resolve;
    });
    supervisor.reapUntrackedAglitAppRoots = jest.fn(() => cleanupGate);

    const first = supervisor.reapDrainedGenerations();
    const second = supervisor.reapDrainedGenerations();
    expect(second).toBe(first);
    expect(supervisor.reapUntrackedAglitAppRoots).toHaveBeenCalledTimes(1);

    releaseCleanup();
    await first;
  });

  it('rejects unauthenticated local SDK requests on routed supervisor paths', async () => {
    const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-sdk-auth-'));
    try {
      process.env.AGLIT_USER_DATA_PATH = tempRoot;
      fs.mkdirSync(path.join(tempRoot, 'ipc'), { recursive: true });
      fs.writeFileSync(path.join(tempRoot, 'ipc', 'sdk-token.json'), JSON.stringify({ token: 'sdk-token' }));
      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      await supervisor.stateLoadPromise;
      supervisor.selectGeneration = jest.fn();
      supervisor.proxyHttp = jest.fn();
      const res = {
        statusCode: 200,
        setHeader: jest.fn(),
        end: jest.fn(),
      };
      await supervisor.handleRequest(
        {
          url: '/agents/root-agent/tools/execute',
          method: 'POST',
          headers: { host: '127.0.0.1:49118' },
        },
        res as any
      );
      expect(supervisor.selectGeneration).not.toHaveBeenCalled();
      expect(res.end).toHaveBeenCalled();
      expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
        error: 'local_sdk_unauthorized',
      });
    } finally {
      if (originalUserDataPath === undefined) {
        delete process.env.AGLIT_USER_DATA_PATH;
      } else {
        process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
      }
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('starts standby supervisors without generation, tunnel, or reaper side effects', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      standby: true,
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    supervisor.listenOnStablePort = jest.fn().mockResolvedValue(undefined);
    supervisor.ensureActiveGeneration = jest.fn();
    supervisor.reapUntrackedAglitAppRoots = jest.fn();
    supervisor.ensureCloudflareTunnel = jest.fn();

    await supervisor.start();

    expect(supervisor.listenOnStablePort).toHaveBeenCalledTimes(1);
    expect(supervisor.ensureActiveGeneration).not.toHaveBeenCalled();
    expect(supervisor.reapUntrackedAglitAppRoots).not.toHaveBeenCalled();
    expect(supervisor.ensureCloudflareTunnel).not.toHaveBeenCalled();
    expect(supervisor.reapTimer).toBeNull();
    expect(supervisor.tunnelMonitorTimer).toBeNull();
  });

  it('reports supervisor process identity and standby capability', async () => {
    const persistentPublisherLifecycle = {
      reconcile: jest.fn(),
      close: jest.fn(),
      getStatus: jest.fn(() => ({ fingerprint: 'publisher-v1', pid: 731, alive: true })),
    };
    const supervisor = new RuntimeGenerationSupervisor({
      standby: true,
      persistentPublisherLifecycle,
    }) as any;
    await supervisor.stateLoadPromise;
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
      { url: '/__aglit/deploy/status', method: 'GET', headers: { host: '127.0.0.1' } },
      res
    );

    const body = JSON.parse(res.end.mock.calls[0][0]);
    expect(body.supervisor.capabilities.standbyPreflight).toBe(true);
    expect(body.supervisor.process).toMatchObject({ pid: process.pid, standby: true });
    expect(body.supervisor.process).toHaveProperty('appPath');
    expect(body.supervisor.process).toHaveProperty('buildInfo');
    expect(body.supervisor.persistentPublisher).toEqual({
      fingerprint: 'publisher-v1',
      pid: 731,
      alive: true,
    });
  });

  it('drains the old supervisor listener without terminating the persistent media owner', async () => {
    const persistentPublisherLifecycle = {
      reconcile: jest.fn(),
      close: jest.fn(),
      getStatus: jest.fn(() => ({ fingerprint: 'publisher-v1', pid: 42001, alive: true })),
    };
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
      persistentPublisherLifecycle,
    }) as any;
    await supervisor.stateLoadPromise;
    const mediaOwner = { pid: 42001, kill: jest.fn() };
    supervisor.children.set('media-owner', mediaOwner);
    supervisor.preserveGenerationsOnClose = true;
    supervisor.server.close = jest.fn(callback => callback());
    supervisor.server.closeAllConnections = jest.fn();

    await supervisor.close();

    expect(supervisor.server.close).toHaveBeenCalledTimes(1);
    expect(supervisor.server.closeAllConnections).not.toHaveBeenCalled();
    expect(supervisor.children.get('media-owner')).toBe(mediaOwner);
    expect(mediaOwner.kill).not.toHaveBeenCalled();
    expect(persistentPublisherLifecycle.close).not.toHaveBeenCalled();
  });

  it('serializes state writes so capture-ready state cannot be overwritten by an older snapshot', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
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
          startedAt: Date.now(),
          desktopCaptureReady: false,
        },
      },
    };
    supervisor.stateWriteTail = Promise.resolve();
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>(resolve => {
      releaseFirstWrite = resolve;
    });
    const committed: boolean[] = [];
    let callCount = 0;
    supervisor.storageManager = {
      ...supervisor.storageManager,
      put: jest.fn(async (_database, _key, snapshot) => {
        callCount += 1;
        if (callCount === 1) {
          await firstWriteGate;
        }
        committed.push(snapshot.generations.active.desktopCaptureReady);
      }),
    };

    supervisor.persistState();
    await Promise.resolve();
    supervisor.markDesktopCaptureReady('active');
    const durable = supervisor.persistStateDurably();
    releaseFirstWrite();
    await durable;

    expect(committed).toEqual([false, true, true]);
    expect(committed.at(-1)).toBe(true);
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

  it('keeps the remote API origin healthy before the first desktop capture session', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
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
          desktopCaptureReady: false,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    const res = {
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await supervisor.handleRequest(request('/remote-access/api/health'), res as any);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
      status: 'ok',
      generationHealth: {
        ok: true,
        remoteOk: true,
        desktopCaptureReady: false,
      },
    });
  });

  it('repairs an invalid active generation id to an existing live generation', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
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
          status: 'draining',
          startedAt: Date.now(),
          promotedAt: Date.now() - 1_000,
          desktopCaptureReady: true,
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

  it('gates missing-active recovery on renderer capture readiness before promotion', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    supervisor.state = {
      activeGenerationId: null,
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {},
    };
    supervisor.selectRecoverySeedGeneration = jest.fn().mockReturnValue(null);
    supervisor.spawnGeneration = jest.fn().mockResolvedValue({
      id: 'replacement',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'starting',
      startedAt: Date.now(),
    });
    supervisor.waitForGenerationReady = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

    await supervisor.ensureActiveGeneration('unit test missing active');

    expect(supervisor.verifyDesktopCaptureReadyBeforePromotion).toHaveBeenCalledWith(
      'replacement',
      null
    );
    expect(
      supervisor.verifyDesktopCaptureReadyBeforePromotion.mock.invocationCallOrder[0]
    ).toBeLessThan(supervisor.promoteGeneration.mock.invocationCallOrder[0]);
  });

  it('does not repair missing active state from an unpromoted capture-false generation', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    supervisor.state = {
      activeGenerationId: 'missing-generation',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        staleRecovery: {
          id: 'staleRecovery',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'starting',
          startedAt: Date.now(),
          desktopCaptureReady: false,
        },
      },
    };
    supervisor.selectRecoverySeedGeneration = jest.fn().mockReturnValue(null);
    supervisor.spawnGeneration = jest.fn().mockRejectedValue(new Error('stop after selection'));

    await supervisor.ensureActiveGeneration('unit test unsafe fallback');

    expect(supervisor.state.activeGenerationId).toBeNull();
    expect(supervisor.state.generations.staleRecovery.status).toBe('starting');
    expect(supervisor.spawnGeneration).toHaveBeenCalled();
  });

  it('marks a capture-unready missing-active recovery as failed instead of leaving it starting', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    supervisor.state = {
      activeGenerationId: null,
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {},
    };
    supervisor.selectRecoverySeedGeneration = jest.fn().mockReturnValue(null);
    supervisor.spawnGeneration = jest.fn().mockImplementation(async () => {
      const replacement = {
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
        desktopCaptureReady: false,
      };
      supervisor.state.generations.replacement = replacement;
      return replacement;
    });
    supervisor.waitForGenerationReady = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest
      .fn()
      .mockRejectedValue(new Error('renderer capture unavailable'));
    supervisor.promoteGeneration = jest.fn();

    await supervisor.ensureActiveGeneration('unit test failed recovery');

    expect(supervisor.state.activeGenerationId).toBeNull();
    expect(supervisor.state.generations.replacement.status).toBe('failed');
    expect(supervisor.state.generations.replacement.lastError).toBe('renderer capture unavailable');
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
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
          connectedWebRtcPeerSessionIds: ['rdw-renderer-peer'],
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

  it('preserves the persistent desktop media owner PID across UI/API generation promotion', async () => {
    const supervisor = makeSupervisor();
    const mediaOwner = { pid: 42001, kill: jest.fn() };
    supervisor.children.set('media-owner', mediaOwner);
    supervisor.state = {
      activeGenerationId: 'media-owner',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        'media-owner': {
          id: 'media-owner',
          appPath: '/Applications/.aglit-deploys/generations/media-owner/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          pid: mediaOwner.pid,
          status: 'ready',
          startedAt: Date.now() - 60_000,
          desktopCaptureReady: true,
          connectedWebRtcPeerSessionIds: ['desktop-stream-1'],
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
        'ui-api-next': {
          id: 'ui-api-next',
          appPath: '/Applications/.aglit-deploys/generations/ui-api-next/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          pid: 42002,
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
    supervisor.getDrainStatus = jest.fn().mockImplementation(generation =>
      Promise.resolve(
        generation.id === 'media-owner'
          ? {
              activeProviderInvocations: 0,
              activeTerminalSessions: 0,
              activeWebRtcSessions: 1,
              activeSessionIds: ['desktop-stream-1'],
              activeWebRtcSessionIds: ['desktop-stream-1'],
            }
          : {
              activeProviderInvocations: 0,
              activeTerminalSessions: 0,
              activeWebRtcSessions: 0,
              activeSessionIds: [],
            }
      )
    );
    supervisor.exportRemoteSessionsFromGeneration = jest.fn().mockResolvedValue([]);

    await supervisor.promoteGeneration('ui-api-next');
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;
    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.activeGenerationId).toBe('ui-api-next');
    expect(supervisor.state.generations['media-owner']).toMatchObject({
      pid: mediaOwner.pid,
      status: 'draining',
    });
    expect(supervisor.children.get('media-owner')).toBe(mediaOwner);
    expect(mediaOwner.kill).not.toHaveBeenCalled();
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
        request('/remote-access/api/chats/chat-old/remote-desktop/webrtc/input', {
          'x-aglit-runtime-session-id': 'chat-old',
        })
      )
    ).resolves.toMatchObject({ id: 'old' });
  });

  it('promotes a healthy candidate when previous generation handoff is unresponsive', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      await supervisor.stateLoadPromise;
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
      supervisor.checkGenerationHealth = jest.fn().mockResolvedValue({
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt: Date.now(),
      });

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

    await expect(
      supervisor.assertPromotionWillNotInterruptActiveWebRtc(active)
    ).resolves.toBeUndefined();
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

  it('refuses to bypass capture-false promotion over an active macOS generation', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    const previousTimeoutEnv = process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    process.env.AGLIT_DEPLOY_DESKTOP_CAPTURE_READY_TIMEOUT_MS = '5';
    try {
      const supervisor = makeSupervisor();
      await supervisor.stateLoadPromise;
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
            status: 'ready',
            startedAt: Date.now(),
            desktopCaptureReady: false,
          },
        },
      };
      supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
      supervisor.verifyPublicCandidateCanary = jest.fn().mockResolvedValue(undefined);
      supervisor.probeGenerationDesktopCaptureReady = jest.fn().mockResolvedValue(false);
      supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

      await expect(
        supervisor.promoteGenerationWithRollback('next', {
          skipDesktopCaptureReadyGate: true,
        })
      ).rejects.toThrow(/did not report desktop capture ready/);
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
      await supervisor.stateLoadPromise;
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
      supervisor.probeGenerationDesktopCaptureReady = jest
        .fn()
        .mockImplementation(() =>
          Promise.resolve(supervisor.state.generations.next.desktopCaptureReady === true)
        );
      supervisor.promoteGeneration = jest.fn().mockImplementation(async () => {
        supervisor.state.activeGenerationId = 'next';
      });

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

  it('accepts a generation-scoped native helper probe before publisher startup', async () => {
    const supervisor = makeSupervisor();
    const generation = {
      id: 'native-helper-ready',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'ready',
      startedAt: Date.now(),
      desktopCaptureReady: false,
    };
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          success: true,
          status: 'ready',
          generationId: 'native-helper-ready',
        }),
    })) as unknown as typeof fetch;

    try {
      await expect(supervisor.probeGenerationDesktopCaptureReady(generation, 5000)).resolves.toBe(
        true
      );
      expect(global.fetch).toHaveBeenCalledWith(
        'http://127.0.0.1:49238/__aglit/runtime/desktop-capture-ready?timeoutMs=5000',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('rejects desktop capture readiness from a stale generation owning the port', async () => {
    const supervisor = makeSupervisor();
    const generation = {
      id: 'expected-generation',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'ready',
      startedAt: Date.now(),
      desktopCaptureReady: true,
    };
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          success: true,
          status: 'ready',
          generationId: 'stale-generation',
        }),
    })) as unknown as typeof fetch;

    try {
      await expect(supervisor.probeGenerationDesktopCaptureReady(generation, 5000)).resolves.toBe(
        false
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  it.each([
    ['main', 49237],
    ['remote', 49238],
  ])('rejects health when the %s port belongs to a stale generation', async (_name, stalePort) => {
    const supervisor = makeSupervisor();
    const generation = {
      id: 'expected-generation',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'starting',
      startedAt: Date.now(),
    };
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url: URL | RequestInfo) => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          status: 'ok',
          generationId: String(url).includes(`:${stalePort}/`)
            ? 'stale-generation'
            : 'expected-generation',
        }),
    })) as unknown as typeof fetch;

    try {
      const health = await supervisor.checkGenerationHealth(generation, {
        recoveryMode: 'none',
      });
      expect(health.ok).toBe(false);
      expect(health.error).toContain('expected expected-generation');
      expect(generation.status).toBe('starting');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('accepts health only when both ports report the expected generation', async () => {
    const supervisor = makeSupervisor();
    const generation = {
      id: 'expected-generation',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'starting',
      startedAt: Date.now(),
    };
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'ok', generationId: 'expected-generation' }),
    })) as unknown as typeof fetch;

    try {
      await expect(
        supervisor.checkGenerationHealth(generation, { recoveryMode: 'none' })
      ).resolves.toMatchObject({
        ok: true,
        mainOk: true,
        remoteOk: true,
        mainGenerationId: 'expected-generation',
        remoteGenerationId: 'expected-generation',
      });
      expect(generation.status).toBe('ready');
    } finally {
      global.fetch = originalFetch;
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

  it('routes WebRTC signaling through the active generation when the persistent publisher is alive', async () => {
    const supervisor = makeSupervisor();
    supervisor.options.persistentPublisherLifecycle = {
      getStatus: () => ({ fingerprint: 'publisher', pid: 123, alive: true }),
    };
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
          desktopCaptureReady: false,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.selectCaptureReadyGeneration = jest.fn();

    await expect(
      supervisor.selectGeneration(
        request('/remote-access/api/chats/chat-1/remote-desktop/webrtc/sessions/session-1/offer')
      )
    ).resolves.toMatchObject({ id: 'active' });
    expect(supervisor.selectCaptureReadyGeneration).not.toHaveBeenCalled();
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
      timeoutMs: 2500,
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
        return { ok: false, status: 502, text: async () => '' } as any;
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: 'ok', generationId: 'active' }),
      } as any;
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

  it('clears stale route pins while preserving a live WebRTC peer duplicated in active state', async () => {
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
    supervisor.getDrainStatus = jest.fn().mockImplementation(generation =>
      Promise.resolve({
        activeProviderInvocations: 0,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 1,
        activeSessionIds: ['live-session'],
        activeWebRtcSessionIds: ['live-session'],
        generationId: generation.id,
      })
    );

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
    await supervisor.stateLoadPromise;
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
          desktopCaptureReady: true,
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

  it('keeps the previous generation until the new macOS active is capture ready', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const supervisor = makeSupervisor();
      await supervisor.stateLoadPromise;
      const child = { kill: jest.fn() };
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
            promotedAt: Date.now() - 120_000,
            drainingSince: Date.now() - 60_000,
            desktopCaptureReady: true,
          },
          next: {
            id: 'next',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49237,
            remotePort: 49238,
            status: 'ready',
            startedAt: Date.now() - 60_000,
            promotedAt: Date.now() - 60_000,
            desktopCaptureReady: false,
            lastHealth: {
              ok: true,
              mainOk: true,
              remoteOk: true,
              checkedAt: Date.now(),
            },
          },
        },
      };
      supervisor.previousActiveGenerationId = 'old';
      supervisor.lastPromoteTimestamp = Date.now() - 60_000;
      supervisor.children.set('old', child);
      supervisor.getDrainStatus = jest.fn().mockResolvedValue({
        activeProviderInvocations: 0,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: [],
      });

      await supervisor.reapDrainedGenerations();

      expect(child.kill).not.toHaveBeenCalled();
      expect(supervisor.state.generations.old.status).toBe('draining');
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  });

  it('does not treat an unreadable drain status as an idle generation', async () => {
    const supervisor = makeSupervisor();
    const child = { kill: jest.fn() };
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
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };
    supervisor.children.set('old', child);
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;
    supervisor.getDrainStatus = jest.fn().mockResolvedValue(null);

    await supervisor.reapDrainedGenerations();

    expect(child.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');
  });

  it('preserves a disconnected old peer owner until a replacement peer actually connects', async () => {
    const supervisor = makeSupervisor();
    const child = { kill: jest.fn() };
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
          drainingSince: Date.now() - 60_000,
          requiresReplacementWebRtcPeer: true,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
          connectedWebRtcPeerSessionIds: [],
        },
      },
    };
    supervisor.children.set('old', child);
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;
    supervisor.getDrainStatus = jest.fn().mockResolvedValue({
      activeProviderInvocations: 0,
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeSessionIds: [],
    });

    await supervisor.reapDrainedGenerations();
    expect(child.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');

    supervisor.markWebRtcPeerState('next', 'new-peer', 'connected');
    await supervisor.reapDrainedGenerations();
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
      supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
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

    supervisor.handleGenerationExit('active', 1, null);

    expect(supervisor.state.activeGenerationId).toBe('previous');
    expect(supervisor.state.generations.previous.status).toBe('ready');
    expect(supervisor.state.generations.active.status).toBe('failed');
  });

  it('restarts a failed immutable generation while keeping the live fallback active', async () => {
    const supervisor = makeSupervisor();
    let resolveReady!: () => void;
    const ready = new Promise<void>(resolve => {
      resolveReady = resolve;
    });
    const immutableAppPath = '/Applications/.aglit-deploys/generations/candidate/Aglit AI.app';
    supervisor.state = {
      activeGenerationId: 'candidate',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        candidate: {
          id: 'candidate',
          appPath: immutableAppPath,
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now() - 60_000,
        },
        fallback: {
          id: 'fallback',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'draining',
          startedAt: Date.now() - 120_000,
          promotedAt: Date.now() - 120_000,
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
    supervisor.children.set('candidate', { kill: jest.fn() });
    supervisor.spawnGeneration = jest.fn().mockResolvedValue({
      id: 'replacement',
      appPath: immutableAppPath,
      mainPort: 49257,
      remotePort: 49258,
      status: 'starting',
      startedAt: Date.now(),
    });
    supervisor.waitForGenerationReady = jest.fn().mockReturnValue(ready);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

    supervisor.handleGenerationExit('candidate', 1, null);
    await Promise.resolve();

    expect(supervisor.spawnGeneration).toHaveBeenCalledWith({
      id: expect.stringMatching(/^gen-.+-recovery$/),
      appPath: immutableAppPath,
    });
    expect(supervisor.state.activeGenerationId).toBe('fallback');
    expect(supervisor.state.generations.fallback.status).toBe('ready');
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();

    resolveReady();
    await supervisor.activeRecoveryPromise;

    expect(supervisor.promoteGeneration).toHaveBeenCalledWith('replacement');
  });

  it('restarts the active generation when health checks fail but the child stays alive', async () => {
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      await supervisor.stateLoadPromise;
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
      supervisor.getDrainStatus = jest.fn().mockResolvedValue({
        activeProviderInvocations: 0,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: [],
      });
      supervisor.spawnGeneration = jest.fn().mockResolvedValue({
        id: 'replacement',
        appPath: '/Applications/Aglit AI.app',
        mainPort: 49217,
        remotePort: 49218,
        status: 'starting',
        startedAt: Date.now(),
      });
      supervisor.waitForGenerationReady = jest.fn().mockResolvedValue({});
      supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
      supervisor.promoteGeneration = jest.fn().mockImplementation(async () => {
        supervisor.state.activeGenerationId = 'replacement';
        active.status = 'draining';
        supervisor.state.generations.replacement = {
          id: 'replacement',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        };
      });
      supervisor.reapDrainedGenerations = jest.fn().mockResolvedValue(undefined);

      const failedHealth = {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: Date.now(),
        error: 'main or remote health check failed',
      };

      await supervisor.recoverActiveGenerationAfterHealthFailure(active, failedHealth);
      await supervisor.recoverActiveGenerationAfterHealthFailure(active, failedHealth);
      // A burst of failed probes under temporary CPU pressure must not trigger a recovery.
      expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(15_000);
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
      expect(supervisor.verifyDesktopCaptureReadyBeforePromotion).toHaveBeenCalledWith(
        'replacement',
        'active'
      );
      expect(supervisor.promoteGeneration).toHaveBeenCalledWith('replacement');
      expect(supervisor.reapDrainedGenerations).toHaveBeenCalledTimes(1);
      expect(child.kill).not.toHaveBeenCalled();
      expect(supervisor.state.generations.active.status).toBe('draining');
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
      supervisor.getDrainStatus = jest.fn().mockResolvedValue({
        activeProviderInvocations: 0,
        activeTerminalSessions: 0,
        activeWebRtcSessions: 0,
        activeSessionIds: [],
      });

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

      await jest.advanceTimersByTimeAsync(30_000);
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
  it('treats remote chat event streams as long-lived proxy requests', () => {
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/events/stream?agentId=agent-1'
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
