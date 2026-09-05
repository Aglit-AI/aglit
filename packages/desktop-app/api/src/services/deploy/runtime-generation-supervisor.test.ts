import 'reflect-metadata';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough, Readable } from 'stream';

type RuntimeGenerationSupervisorModule = typeof import('./runtime-generation-supervisor');

const ORIGINAL_ENV = {
  AGLIT_MANAGED_DEVICE_ID: process.env.AGLIT_MANAGED_DEVICE_ID,
  AGLIT_REMOTE_ACCESS_DEVICE_ID: process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID,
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
let shouldHonorGenerationPinForRequest: RuntimeGenerationSupervisorModule['shouldHonorGenerationPinForRequest'];
let requiresLocalSdkAuthorization: RuntimeGenerationSupervisorModule['requiresLocalSdkAuthorization'];
let shouldInstallManagedAppViaCanonicalPath: RuntimeGenerationSupervisorModule['shouldInstallManagedAppViaCanonicalPath'];
let selectAvailableRuntimeGenerationPortPair: RuntimeGenerationSupervisorModule['selectAvailableRuntimeGenerationPortPair'];
let isAglitAppRootCommand: RuntimeGenerationSupervisorModule['isAglitAppRootCommand'];
let isProviderCliCommand: RuntimeGenerationSupervisorModule['isProviderCliCommand'];
let getPersistentPublisherInputTimeoutMs: RuntimeGenerationSupervisorModule['getPersistentPublisherInputTimeoutMs'];
let resolveBundledPackageResourcesRootForAppPath: RuntimeGenerationSupervisorModule['resolveBundledPackageResourcesRootForAppPath'];
let getGenerationProxyAgent: RuntimeGenerationSupervisorModule['getGenerationProxyAgent'];
let GENERATION_PROXY_MAX_SOCKETS: RuntimeGenerationSupervisorModule['GENERATION_PROXY_MAX_SOCKETS'];
let SUPERVISOR_MAX_CONNECTIONS: RuntimeGenerationSupervisorModule['SUPERVISOR_MAX_CONNECTIONS'];
let isRetiredGenerationHelperCommand: RuntimeGenerationSupervisorModule['isRetiredGenerationHelperCommand'];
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
    shouldHonorGenerationPinForRequest,
    requiresLocalSdkAuthorization,
    shouldInstallManagedAppViaCanonicalPath,
    selectAvailableRuntimeGenerationPortPair,
    isAglitAppRootCommand,
    isProviderCliCommand,
    getPersistentPublisherInputTimeoutMs,
    resolveBundledPackageResourcesRootForAppPath,
    getGenerationProxyAgent,
    GENERATION_PROXY_MAX_SOCKETS,
    SUPERVISOR_MAX_CONNECTIONS,
    isRetiredGenerationHelperCommand,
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
  it('binds bundled workspaces to the launched generation instead of the supervisor bundle', () => {
    expect(
      resolveBundledPackageResourcesRootForAppPath(
        '/Applications/.aglit-deploys/generations/next/Aglit AI.app',
        '/Applications/.aglit-deploys/generations/next/Aglit AI.app/Contents/Resources/app'
      )
    ).toBe(
      '/Applications/.aglit-deploys/generations/next/Aglit AI.app/Contents/Resources/workspaces'
    );

    expect(
      resolveBundledPackageResourcesRootForAppPath(
        '/opt/aglit/Aglit AI',
        '/opt/aglit/resources/app'
      )
    ).toBe('/opt/aglit/resources/workspaces');
  });

  it('bounds stale pointer fallback more aggressively than reliable input', () => {
    expect(getPersistentPublisherInputTimeoutMs({ type: 'move' })).toBe(750);
    expect(getPersistentPublisherInputTimeoutMs({ type: 'scroll' })).toBe(750);
    expect(getPersistentPublisherInputTimeoutMs({ type: 'type' })).toBe(3_000);
    expect(getPersistentPublisherInputTimeoutMs({ type: 'click' })).toBe(3_000);
  });

  it('routes persistent publisher input to the active generation instead of a draining pin', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    supervisor.persistState = jest.fn();
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:viewer-session': 'old' },
      generations: {
        old: {
          id: 'old',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'draining',
          startedAt: Date.now() - 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };

    const requestSpy = jest
      .spyOn(require('http'), 'request')
      .mockImplementation((_options: any, callback: any) => {
        const response = new PassThrough() as any;
        response.statusCode = 204;
        const request = new PassThrough() as any;
        request.setTimeout = jest.fn();
        request.destroy = jest.fn();
        request.end = jest.fn((chunk?: unknown, encodingOrCb?: unknown, maybeCb?: unknown) => {
          const cb =
            typeof maybeCb === 'function'
              ? maybeCb
              : typeof encodingOrCb === 'function'
                ? encodingOrCb
                : typeof chunk === 'function'
                  ? chunk
                  : null;
          if (typeof cb === 'function') {
            cb();
          }
          callback(response);
          response.end();
        });
        return request;
      });

    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'click', inputDebugId: 'deploy-input-pin' }
    );

    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ port: 49238 }),
      expect.any(Function)
    );
    expect(supervisor.state.sessionPins['sessionId:viewer-session']).toBe('next');
  });

  it('relays persistent publisher input without waiting for generation HTTP accept', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:viewer-session': 'next' },
      generations: {
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };

    let respond: (() => void) | null = null;
    jest.spyOn(require('http'), 'request').mockImplementation((_options: any, callback: any) => {
      const response = new PassThrough() as any;
      response.statusCode = 204;
      const request = new PassThrough() as any;
      request.setTimeout = jest.fn();
      request.destroy = jest.fn();
      request.end = jest.fn((chunk?: unknown, encodingOrCb?: unknown, maybeCb?: unknown) => {
        const cb =
          typeof maybeCb === 'function'
            ? maybeCb
            : typeof encodingOrCb === 'function'
              ? encodingOrCb
              : typeof chunk === 'function'
                ? chunk
                : null;
        if (typeof cb === 'function') {
          cb();
        }
        respond = () => {
          callback(response);
          response.end();
        };
      });
      return request;
    });

    const startedAt = Date.now();
    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'type', text: 'a', inputDebugId: 'type-relay' }
    );
    expect(Date.now() - startedAt).toBeLessThan(50);
    expect(respond).toEqual(expect.any(Function));
    (respond as (() => void) | null)?.();
  });

  it('coalesces pending pointer moves without delaying reliable input', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:viewer-session': 'next' },
      generations: {
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };

    const bodies: Array<Record<string, unknown>> = [];
    const responses: Array<() => void> = [];
    const requestSpy = jest
      .spyOn(require('http'), 'request')
      .mockImplementation((_options: any, callback: any) => {
        const response = new PassThrough() as any;
        response.statusCode = 204;
        const request = new PassThrough() as any;
        request.setTimeout = jest.fn();
        request.destroy = jest.fn();
        request.end = jest.fn((chunk?: unknown, encodingOrCb?: unknown, maybeCb?: unknown) => {
          const cb =
            typeof maybeCb === 'function'
              ? maybeCb
              : typeof encodingOrCb === 'function'
                ? encodingOrCb
                : typeof chunk === 'function'
                  ? chunk
                  : null;
          if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
            bodies.push(JSON.parse(String(chunk)) as Record<string, unknown>);
          }
          if (typeof cb === 'function') {
            cb();
          }
          responses.push(() => {
            callback(response);
            response.end();
          });
        });
        return request;
      });

    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'move', seq: 1 }
    );
    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'move', seq: 2 }
    );
    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'move', seq: 3 }
    );
    await supervisor.dispatchPersistentPublisherInput(
      { agentId: 'root-agent', sessionId: 'viewer-session' },
      { type: 'click', seq: 4 }
    );

    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(bodies.map(body => body.seq)).toEqual([1, 4]);

    responses[0]?.();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));

    expect(requestSpy).toHaveBeenCalledTimes(3);
    expect(bodies.map(body => body.seq)).toEqual([1, 4, 3]);
  });

  it('bounds generation proxy sockets so one remote tab cannot exhaust Node buffers', () => {
    const agent = getGenerationProxyAgent();
    expect(GENERATION_PROXY_MAX_SOCKETS).toBeLessThan(Infinity);
    expect(agent.maxSockets).toBe(GENERATION_PROXY_MAX_SOCKETS);
  });

  it('keeps inbound supervisor maxConnections above cloudflared origin occupancy', () => {
    expect(SUPERVISOR_MAX_CONNECTIONS).toBeGreaterThanOrEqual(512);
    expect(SUPERVISOR_MAX_CONNECTIONS).toBeGreaterThan(GENERATION_PROXY_MAX_SOCKETS);
  });

  it('reaps retired-generation MCP helpers without matching Grok or Electron', () => {
    const appPath = '/Applications/.aglit-deploys/generations/deploy-old/Aglit AI.app';
    expect(
      isRetiredGenerationHelperCommand(
        `/usr/bin/node ${appPath}/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/standalone/mcp-stdio-server.js --agent-id aglit-agle-agent`,
        appPath
      )
    ).toBe(true);
    expect(
      isRetiredGenerationHelperCommand(
        `${appPath}/Contents/MacOS/Aglit AI --aglit-runtime-supervisor`,
        appPath
      )
    ).toBe(false);
    expect(
      isRetiredGenerationHelperCommand('/Users/admin/.grok/bin/grok -p resume this task', appPath)
    ).toBe(false);
  });

  it('skips an externally occupied recovery port pair', () => {
    const occupied = new Set([49217, 49218]);

    expect(
      selectAvailableRuntimeGenerationPortPair({
        baseMainPort: 49217,
        baseRemotePort: 49218,
        usedPorts: new Set(),
        isPortOccupied: port => occupied.has(port),
      })
    ).toEqual({ mainPort: 49237, remotePort: 49238 });
  });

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

  it('retains immutable generation bundles on rollback and refuses to reuse their id', async () => {
    const tempRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aglit-supervisor-retained-generation-')
    );
    try {
      const sourceApp = path.join(tempRoot, 'source', 'Aglit AI.app');
      const marker = path.join(sourceApp, 'Contents', 'Resources', 'runtime-marker.txt');
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, 'resumable-runtime');

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      supervisor.appPath = path.join(tempRoot, 'Aglit AI.app');

      const prepared = await supervisor.prepareGenerationAppPath(sourceApp, 'retained-runtime', {
        preserveCanonicalApp: true,
      });
      await prepared.rollback();

      expect(
        fs.readFileSync(
          path.join(prepared.appPath, 'Contents', 'Resources', 'runtime-marker.txt'),
          'utf8'
        )
      ).toBe('resumable-runtime');
      await expect(
        supervisor.prepareGenerationAppPath(sourceApp, 'retained-runtime', {
          preserveCanonicalApp: true,
        })
      ).rejects.toThrow(/Refusing to replace existing immutable generation path/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('treats a broken immutable generation symlink as occupied', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-broken-generation-'));
    try {
      const sourceApp = path.join(tempRoot, 'source', 'Aglit AI.app');
      fs.mkdirSync(path.join(sourceApp, 'Contents'), { recursive: true });
      const generationRoot = path.join(tempRoot, '.aglit-deploys', 'generations', 'broken-runtime');
      const immutableAppPath = path.join(generationRoot, 'Aglit AI.app');
      fs.mkdirSync(generationRoot, { recursive: true });
      fs.symlinkSync(path.join(tempRoot, 'missing-runtime.app'), immutableAppPath);

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      supervisor.appPath = path.join(tempRoot, 'Aglit AI.app');

      await expect(
        supervisor.prepareGenerationAppPath(sourceApp, 'broken-runtime', {
          preserveCanonicalApp: true,
        })
      ).rejects.toThrow(/Refusing to replace existing immutable generation path/);
      expect(fs.lstatSync(immutableAppPath).isSymbolicLink()).toBe(true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('keeps the canonical bundle in place when rotating the same installed build', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-same-build-'));
    try {
      const canonicalApp = path.join(tempRoot, 'Aglit AI.app');
      const executable = path.join(canonicalApp, 'Contents', 'MacOS', 'Aglit AI');
      const marker = path.join(canonicalApp, 'Contents', 'Resources', 'build-marker.txt');
      fs.mkdirSync(path.dirname(executable), { recursive: true });
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(executable, '#!/bin/sh\n');
      fs.chmodSync(executable, 0o755);
      fs.writeFileSync(marker, 'same-build');

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      supervisor.appPath = canonicalApp;

      const prepared = await supervisor.prepareCanonicalAppReplacement(
        canonicalApp,
        'same-build-rotation'
      );
      await prepared.commit();
      await prepared.rollback();

      expect(prepared.appPath).toBe(canonicalApp);
      expect(fs.readFileSync(marker, 'utf8')).toBe('same-build');
      expect(fs.existsSync(executable)).toBe(true);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('stages a canonical replacement completely before atomically swapping the live app', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-supervisor-atomic-app-swap-'));
    try {
      const canonicalApp = path.join(tempRoot, 'Aglit AI.app');
      const stagedApp = path.join(tempRoot, 'staged', 'Aglit AI.app');
      const writeApp = (appPath: string, markerValue: string) => {
        const executable = path.join(appPath, 'Contents', 'MacOS', 'Aglit AI');
        fs.mkdirSync(path.dirname(executable), { recursive: true });
        fs.writeFileSync(executable, '#!/bin/sh\n');
        fs.chmodSync(executable, 0o755);
        fs.writeFileSync(path.join(appPath, 'marker.txt'), markerValue);
      };
      writeApp(canonicalApp, 'old');
      writeApp(stagedApp, 'new');

      const supervisor = new RuntimeGenerationSupervisor({
        autostartGeneration: false,
        startTunnel: false,
      }) as any;
      supervisor.appPath = canonicalApp;
      supervisor.swapPathsAtomically = jest.fn(async (left: string, right: string) => {
        const temporary = `${left}.test-swap`;
        await fs.promises.rename(left, temporary);
        await fs.promises.rename(right, left);
        await fs.promises.rename(temporary, right);
      });

      const prepared = await supervisor.prepareCanonicalAppReplacement(stagedApp, 'atomic-swap');

      expect(fs.readFileSync(path.join(canonicalApp, 'marker.txt'), 'utf8')).toBe('old');
      await prepared.commit();
      expect(fs.readFileSync(path.join(canonicalApp, 'marker.txt'), 'utf8')).toBe('new');
      expect(supervisor.swapPathsAtomically).toHaveBeenCalledTimes(1);

      await prepared.rollback();
      expect(fs.readFileSync(path.join(canonicalApp, 'marker.txt'), 'utf8')).toBe('old');
      expect(supervisor.swapPathsAtomically).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('RuntimeGenerationSupervisor process handoff', () => {
  it('identifies only an Aglit app executable, not shells that mention its path', () => {
    expect(
      isAglitAppRootCommand(
        '/Applications/Aglit AI.app/Contents/MacOS/Aglit AI --js-flags=--max-old-space-size=4096'
      )
    ).toBe(true);
    expect(
      isAglitAppRootCommand(
        '/Applications/.aglit-deploys/candidate/Aglit AI.app/Contents/MacOS/Aglit AI --generation-id=test'
      )
    ).toBe(true);
    expect(
      isAglitAppRootCommand(
        '/bin/zsh -c lsof -p 123 /Applications/Aglit AI.app/Contents/MacOS/Aglit AI'
      )
    ).toBe(false);
    expect(
      isAglitAppRootCommand(
        '/usr/bin/rg /Applications/Aglit AI.app/Contents/MacOS/Aglit AI managed-startup.log'
      )
    ).toBe(false);
  });

  it('classifies Grok and Codex CLIs as provider processes', () => {
    expect(isProviderCliCommand('/Users/admin/.grok/bin/grok --prompt hello')).toBe(true);
    expect(
      isProviderCliCommand(
        '/Applications/Aglit AI.app/Contents/Resources/node_modules/.bin/codex exec resume'
      )
    ).toBe(true);
    expect(isProviderCliCommand('/usr/bin/rg grok --prompt')).toBe(false);
    expect(isProviderCliCommand('/bin/zsh -c grok --help')).toBe(false);
  });

  it('protects a fresh starting candidate across supervisor restart but not an unowned ready candidate', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    const livePid = process.ppid;
    const detached = {
      id: 'detached-candidate',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      pid: livePid,
      status: 'starting',
      startedAt: Date.now(),
    };
    supervisor.state.activeGenerationId = null;
    supervisor.state.generations = { [detached.id]: detached };

    expect(supervisor.getTrackedAppRootPids().has(livePid)).toBe(true);

    detached.startedAt = Date.now() - 3 * 60_000;
    expect(supervisor.getTrackedAppRootPids().has(livePid)).toBe(false);

    detached.status = 'ready';
    detached.startedAt = Date.now();
    expect(supervisor.getTrackedAppRootPids().has(livePid)).toBe(false);

    supervisor.state.activeGenerationId = detached.id;
    expect(supervisor.getTrackedAppRootPids().has(livePid)).toBe(true);

    supervisor.state.activeGenerationId = null;
    detached.status = 'draining';
    expect(supervisor.getTrackedAppRootPids().has(livePid)).toBe(true);
  });

  it('removes stale orphan generation profiles without touching tracked or recent profiles', async () => {
    const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-generation-profiles-'));
    try {
      process.env.AGLIT_USER_DATA_PATH = tempRoot;
      const profileRoot = path.join(tempRoot, 'deploy', 'electron-profiles');
      const staleOrphan = path.join(profileRoot, 'gen-stale-orphan');
      const staleManagedOrphan = path.join(profileRoot, 'deploy-stale-managed-orphan');
      const tracked = path.join(profileRoot, 'gen-tracked');
      const recentOrphan = path.join(profileRoot, 'gen-recent-orphan');
      for (const profilePath of [staleOrphan, staleManagedOrphan, tracked, recentOrphan]) {
        fs.mkdirSync(profilePath, { recursive: true });
      }
      const staleTime = new Date(Date.now() - 60 * 60_000);
      fs.utimesSync(staleOrphan, staleTime, staleTime);
      fs.utimesSync(staleManagedOrphan, staleTime, staleTime);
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

      await expect(supervisor.reapOrphanGenerationProfiles()).resolves.toBe(2);
      expect(fs.existsSync(staleOrphan)).toBe(false);
      expect(fs.existsSync(staleManagedOrphan)).toBe(false);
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

  it('keeps the core runtime alive when managed Chrome extension startup fails', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    supervisor.listenOnStablePort = jest.fn().mockResolvedValue(undefined);
    supervisor.startManagedChromeExtensionUpdater = jest
      .fn()
      .mockRejectedValue(new Error('extension content changed without a version bump'));
    supervisor.reapUntrackedAglitAppRoots = jest.fn();
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(supervisor.start()).resolves.toBeUndefined();

    expect(supervisor.listenOnStablePort).toHaveBeenCalledTimes(1);
    expect(supervisor.startManagedChromeExtensionUpdater).toHaveBeenCalledTimes(1);
    expect(supervisor.reapUntrackedAglitAppRoots).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('continuing core runtime'),
      expect.any(Error)
    );
    consoleError.mockRestore();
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
      fs.writeFileSync(
        path.join(tempRoot, 'ipc', 'sdk-token.json'),
        JSON.stringify({ token: 'sdk-token' })
      );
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

  it('routes the MCP tool catalog through the authenticated local SDK boundary', () => {
    expect(requiresLocalSdkAuthorization('/user/tools')).toBe(true);
    expect(requiresLocalSdkAuthorization('/user/tools?minimalSchema=true')).toBe(true);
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
    expect(body.supervisor.capabilities.boundedGenerationHandoff).toBe(true);
    expect(body.supervisor.capabilities.mcpCanaryVerifyTimeoutMs).toBeGreaterThanOrEqual(120_000);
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
    supervisor.verifyCandidateMcp = jest.fn().mockResolvedValue(undefined);
    supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(0);
    return supervisor;
  };

  const request = (url: string, headers: Record<string, string> = {}) =>
    ({
      url,
      headers: { host: '127.0.0.1:49118', ...headers },
    }) as any;

  it('routes durable chat history and proof assets through the promoted generation', async () => {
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
      supervisor.selectGeneration(request('/remote-access/api/chats/chat-old'))
    ).resolves.toMatchObject({ id: 'next' });
    await expect(
      supervisor.selectGeneration(
        request('/remote-access/api/session-assets/root-agent/chat-old/proof.png')
      )
    ).resolves.toMatchObject({ id: 'next' });
  });

  it('keeps process-local approval and stream routes on their exact pinned owner', () => {
    expect(
      shouldHonorGenerationPinForRequest('POST', '/remote-access/api/tools/approval/tool-1/approve')
    ).toBe(true);
    expect(
      shouldHonorGenerationPinForRequest('GET', '/remote-access/api/chats/chat-old/events/stream')
    ).toBe(true);
    expect(shouldHonorGenerationPinForRequest('GET', '/remote-access/api/chats/chat-old')).toBe(
      false
    );
    expect(
      shouldHonorGenerationPinForRequest('POST', '/remote-access/api/chats/chat-old/voice-mode')
    ).toBe(false);
  });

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

  it('answers public alias liveness probes without waiting on generation health', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    const staleCheckedAt = Date.now() - 60_000;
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
            checkedAt: staleCheckedAt,
          },
        },
      },
    };
    supervisor.checkGenerationHealth = jest
      .fn()
      .mockImplementation(() => new Promise(() => undefined));
    const res = {
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await supervisor.handleRequest(
      request('/remote-access/api/health?__aglit_public_alias_probe=1'),
      res as any
    );

    expect(res.statusCode).toBe(200);
    expect(supervisor.checkGenerationHealth).not.toHaveBeenCalled();
    expect(supervisor.persistState).not.toHaveBeenCalled();
    expect(supervisor.state.generations.active.lastHealth?.checkedAt).toBe(staleCheckedAt);
    expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
      status: 'ok',
      generationHealth: {
        mainOk: true,
        remoteOk: true,
        publicAliasOk: true,
      },
    });
  });

  it('returns cached local health immediately and refreshes stale state in the background', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        active: {
          id: 'active',
          appPath: '/Applications/.aglit-deploys/generations/active/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          startedAt: Date.now() - 60_000,
          desktopCaptureReady: true,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now() - 60_000,
          },
        },
      },
    };
    supervisor.refreshActiveGenerationHealthInBackground = jest.fn();
    const res = { statusCode: 0, setHeader: jest.fn(), end: jest.fn() };

    await supervisor.handleRequest(request('/remote-access/api/health'), res as any);

    expect(res.statusCode).toBe(200);
    expect(supervisor.refreshActiveGenerationHealthInBackground).toHaveBeenCalledTimes(1);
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
    supervisor.reapDrainedGenerations = jest.fn().mockResolvedValue(undefined);

    await supervisor.ensureActiveGeneration('unit test missing active');

    expect(supervisor.verifyDesktopCaptureReadyBeforePromotion).toHaveBeenCalledWith(
      'replacement',
      null
    );
    expect(
      supervisor.verifyDesktopCaptureReadyBeforePromotion.mock.invocationCallOrder[0]
    ).toBeLessThan(supervisor.promoteGeneration.mock.invocationCallOrder[0]);
    expect(supervisor.reapDrainedGenerations).toHaveBeenCalled();
  });

  it('adopts one detached bootstrap candidate instead of spawning another generation', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    const candidate = {
      id: 'detached-recovery',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      pid: process.pid,
      status: 'starting',
      startedAt: Date.now() - 1_000,
      desktopCaptureReady: false,
    };
    supervisor.state = {
      activeGenerationId: null,
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { [candidate.id]: candidate },
    };
    supervisor.spawnGeneration = jest.fn();
    supervisor.waitForGenerationReady = jest.fn().mockResolvedValue(candidate);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn(async id => {
      supervisor.state.generations[id].status = 'ready';
      supervisor.state.generations[id].promotedAt = Date.now();
      supervisor.state.activeGenerationId = id;
    });
    supervisor.retireSupersededBootstrapCandidates = jest.fn().mockResolvedValue(undefined);
    supervisor.reapDrainedGenerations = jest.fn().mockResolvedValue(undefined);

    await supervisor.ensureActiveGeneration('supervisor restart');

    expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
    expect(supervisor.waitForGenerationReady).toHaveBeenCalledWith(
      candidate.id,
      expect.any(Number)
    );
    expect(supervisor.promoteGeneration).toHaveBeenCalledWith(candidate.id);
    expect(supervisor.retireSupersededBootstrapCandidates).toHaveBeenCalledWith(candidate.id);
  });

  it('retires duplicate never-promoted bootstrap candidates after adoption', async () => {
    const supervisor = makeSupervisor();
    await supervisor.stateLoadPromise;
    supervisor.state = {
      activeGenerationId: 'adopted',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: {
        adopted: {
          id: 'adopted',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49217,
          remotePort: 49218,
          status: 'ready',
          promotedAt: Date.now(),
          startedAt: Date.now() - 2_000,
        },
        duplicate: {
          id: 'duplicate',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'starting',
          startedAt: Date.now() - 1_000,
        },
      },
    };

    await supervisor.retireSupersededBootstrapCandidates('adopted');

    expect(supervisor.state.generations.duplicate.status).toBe('failed');
    expect(supervisor.state.generations.duplicate.lastError).toContain('Superseded');
    expect(supervisor.state.generations.adopted.status).toBe('ready');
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

  it('routes every new request through the single active generation during a swap', async () => {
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
    await supervisor.promoteGeneration('next');

    expect(supervisor.state.activeGenerationId).toBe('next');
    expect(supervisor.state.generations.old.status).toBe('draining');
    expect(supervisor.state.sessionPins).toEqual({});
    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-old'))
    ).resolves.toMatchObject({ id: 'next' });
    expect(supervisor.state.sessionPins).toEqual({});
    expect(
      await supervisor.selectGeneration(request('/remote-access/api/sessions/stream-old'))
    ).toMatchObject({ id: 'next' });
    expect(
      await supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/chat-new'))
    ).toMatchObject({ id: 'next' });
  });

  it('routes session-scoped localhost SDK traffic through the active generation', async () => {
    const supervisor = makeSupervisor();
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:codex-cli-aglit': 'old' },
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
        request('/agents/root-agent/tools/execute', {
          'x-aglit-runtime-session-id': 'codex-cli-aglit',
        })
      )
    ).resolves.toMatchObject({ id: 'next', mainPort: 49237 });
  });

  it('atomically routes unscoped localhost SDK traffic to the active generation', async () => {
    const supervisor = makeSupervisor();
    const old = {
      id: 'old',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'draining',
      startedAt: Date.now() - 60_000,
    };
    const next = {
      id: 'next',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'ready',
      startedAt: Date.now(),
      lastHealth: { ok: true, mainOk: true, remoteOk: true, checkedAt: Date.now() },
    };
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { old, next },
    };

    await expect(
      supervisor.selectGeneration(request('/agents/root-agent/tools/execute'))
    ).resolves.toMatchObject({ id: 'next', mainPort: 49237 });
  });

  it('routes an SDK request to the live active generation during transient health uncertainty', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
      lastHealth: {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: Date.now(),
        error: 'main and remote health probes timed out',
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { active },
    };
    supervisor.recoverActiveGeneration = jest.fn();
    supervisor.refreshActiveGenerationHealthInBackground = jest.fn();

    await expect(
      supervisor.selectGeneration(request('/agents/root-agent/tools/execute'))
    ).resolves.toMatchObject({ id: 'active', mainPort: 49217 });

    expect(supervisor.recoverActiveGeneration).not.toHaveBeenCalled();
    expect(supervisor.refreshActiveGenerationHealthInBackground).toHaveBeenCalledWith(active);
    expect(active.status).toBe('ready');
  });

  it('routes a remote session request to the live active generation during transient dual-surface health failure', async () => {
    const supervisor = makeSupervisor();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: Date.now() - 60_000,
      lastHealth: {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt: Date.now(),
        error: 'main and remote health probes timed out',
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: Date.now(),
      sessionPins: {},
      generations: { active },
    };
    supervisor.refreshActiveGenerationHealthInBackground = jest.fn();
    supervisor.selectHealthyFallbackGeneration = jest.fn();

    await expect(
      supervisor.selectGeneration(request('/devices/demo/workspaces/root/chats/session-under-load'))
    ).resolves.toMatchObject({ id: 'active', remotePort: 49218 });

    expect(supervisor.refreshActiveGenerationHealthInBackground).toHaveBeenCalledWith(active);
    expect(supervisor.selectHealthyFallbackGeneration).not.toHaveBeenCalled();
    expect(active.status).toBe('ready');
  });

  it('routes auth bootstrap to a healthy fallback when the active remote surface is stalled', async () => {
    const supervisor = makeSupervisor();
    const checkedAt = Date.now();
    const active = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'ready',
      startedAt: checkedAt - 60_000,
      lastHealth: {
        ok: false,
        mainOk: false,
        remoteOk: false,
        checkedAt,
        error: 'main and remote health probes timed out',
      },
    };
    const fallback = {
      id: 'fallback',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49237,
      remotePort: 49238,
      status: 'draining',
      startedAt: checkedAt - 120_000,
      lastHealth: {
        ok: true,
        mainOk: true,
        remoteOk: true,
        checkedAt,
      },
    };
    supervisor.state = {
      activeGenerationId: 'active',
      updatedAt: checkedAt,
      sessionPins: {},
      generations: { active, fallback },
    };
    supervisor.refreshActiveGenerationHealthInBackground = jest.fn();

    await expect(
      supervisor.selectGeneration(
        request('/remote-access/api/auth?workspaceId=workspace&deviceId=device')
      )
    ).resolves.toMatchObject({ id: 'fallback', remotePort: 49238 });

    expect(supervisor.refreshActiveGenerationHealthInBackground).toHaveBeenCalledWith(active);
    expect(active.status).toBe('ready');
  });

  it('serves SDK requests before and after an atomic swap through the same stable listener', async () => {
    const sdkTokenDir = path.join(process.env.AGLIT_USER_DATA_PATH!, 'ipc');
    fs.mkdirSync(sdkTokenDir, { recursive: true });
    fs.writeFileSync(
      path.join(sdkTokenDir, 'sdk-token.json'),
      JSON.stringify({ token: 'sdk-token' })
    );
    const supervisor = makeSupervisor();
    const old = {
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
    };
    const next = {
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
    };
    supervisor.state = {
      activeGenerationId: 'old',
      updatedAt: Date.now(),
      sessionPins: { 'sessionId:stable-client': 'old' },
      generations: { old, next },
    };
    supervisor.proxyHttp = jest.fn();
    const stableRequest = () =>
      request('/agents/root-agent/tools/execute', {
        'x-aglit-sdk-authorization': 'sdk-token',
        'x-aglit-session-id': 'stable-client',
      });
    const response = { setHeader: jest.fn(), end: jest.fn() };

    await supervisor.handleRequest(stableRequest(), response as any);
    supervisor.persistStateDurably = jest.fn().mockResolvedValue(undefined);
    await supervisor.promoteGeneration('next');
    await supervisor.handleRequest(stableRequest(), response as any);

    expect(supervisor.proxyHttp.mock.calls.map((call: any[]) => call[2].id)).toEqual([
      'old',
      'next',
    ]);
    expect(supervisor.proxyHttp.mock.calls.map((call: any[]) => call[0].headers.host)).toEqual([
      '127.0.0.1:49118',
      '127.0.0.1:49118',
    ]);
    expect(old.status).toBe('draining');
    expect(supervisor.state.sessionPins).toEqual({ 'sessionId:stable-client': 'old' });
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

  it('does not migrate sessions before the atomic target swap', async () => {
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
    supervisor.reapDrainedGenerations = jest.fn().mockResolvedValue(undefined);

    await supervisor.promoteGeneration('next');

    expect(supervisor.reapDrainedGenerations).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');
    expect(supervisor.state.activeGenerationId).toBe('next');
  });

  it('ignores retired session pins after promotion', async () => {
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
    ).resolves.toMatchObject({ id: 'next' });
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

  it('fails the public candidate gate when the public endpoint stays unavailable', async () => {
    const previousHealthUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    const originalFetch = global.fetch;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://6274c588cc041450-api.aglit.ai/remote-access/api/health';
    global.fetch = jest.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      const verification = expect(
        supervisor.verifyPublicCandidateCanary('next', 10)
      ).rejects.toThrow('Generation next did not pass public canary verification: returned 503');
      await jest.advanceTimersByTimeAsync(1_000);

      await verification;
      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      global.fetch = originalFetch;
      if (previousHealthUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousHealthUrl;
      }
    }
  });

  it('fails post-promotion routing when the public alias remains unavailable', async () => {
    const previousHealthUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    const originalFetch = global.fetch;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://6274c588cc041450-api.aglit.ai/remote-access/api/health';
    global.fetch = jest.fn(async (url: URL | RequestInfo) => {
      const target = String(url);
      if (
        target.startsWith(
          `http://127.0.0.1:${process.env.REMOTE_ACCESS_SERVER_PORT || '49118'}/health`
        )
      ) {
        return { ok: true, status: 200 };
      }
      if (target.includes('/remote-access/api/auth')) {
        return { ok: false, status: 401 };
      }
      return { ok: false, status: 503 };
    }) as unknown as typeof fetch;
    jest.useFakeTimers();
    try {
      const supervisor = makeSupervisor();
      supervisor.state = {
        activeGenerationId: 'next',
        updatedAt: Date.now(),
        sessionPins: {},
        generations: {
          next: {
            id: 'next',
            appPath: '/Applications/Aglit AI.app',
            mainPort: 49237,
            remotePort: 49238,
            status: 'ready',
            startedAt: Date.now(),
          },
        },
      };
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      const verification = expect(
        supervisor.verifyActiveGenerationRouting('next', 10)
      ).rejects.toThrow(
        'Generation next did not pass stable routed verification: public alias returned 503'
      );
      await jest.advanceTimersByTimeAsync(1_000);

      await verification;
      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      global.fetch = originalFetch;
      if (previousHealthUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousHealthUrl;
      }
    }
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
        .mockImplementation((_generation, _timeoutMs, freshHelper = false) =>
          Promise.resolve(
            freshHelper || supervisor.state.generations.next.desktopCaptureReady === true
          )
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

  it('rolls back an immutable staged app when replacement readiness fails', async () => {
    const supervisor = makeSupervisor();
    supervisor.appPath = '/Applications/Aglit AI.app';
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
    supervisor.waitForGenerationReady = jest
      .fn()
      .mockRejectedValue(new Error('canonical replacement readiness failed'));
    supervisor.verifyCandidateGenerationRouting = jest.fn();
    supervisor.verifyPublicCandidateCanary = jest.fn();
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn();
    supervisor.promoteGeneration = jest.fn();
    supervisor.verifyActiveGenerationRouting = jest.fn();

    const req = Readable.from([
      JSON.stringify({
        appPath: '/Applications/.aglit-deploys/next.stage/Aglit AI.app',
        generationId: 'next',
      }),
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
      '/Applications/.aglit-deploys/next.stage/Aglit AI.app',
      'next',
      { preserveCanonicalApp: true }
    );
    expect(supervisor.verifyCandidateGenerationRouting).not.toHaveBeenCalled();
    expect(supervisor.verifyPublicCandidateCanary).not.toHaveBeenCalled();
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalled();
    expect(supervisor.state.activeGenerationId).toBe('old');
    expect(supervisor.state.generations.next.status).toBe('failed');
  });

  it('activates a validated macOS deploy from an immutable generation path', async () => {
    const supervisor = makeSupervisor();
    const readFileSync = fs.readFileSync.bind(fs);
    jest.spyOn(fs, 'readFileSync').mockImplementation(((
      target: fs.PathOrFileDescriptor,
      options?: any
    ) => {
      if (
        String(target).endsWith(
          '/Applications/.aglit-deploys/generations/next/Aglit AI.app/Contents/Resources/app.asar.unpacked/build-info.json'
        )
      ) {
        return JSON.stringify({ publisherFingerprint: 'next-publisher' });
      }
      return readFileSync(target, options);
    }) as typeof fs.readFileSync);
    const suspendPublisher = jest.fn().mockResolvedValue(undefined);
    const resumePublisher = jest.fn().mockResolvedValue(undefined);
    const reconcilePublisher = jest.fn().mockResolvedValue(undefined);
    supervisor.options.persistentPublisherLifecycle = {
      reconcile: reconcilePublisher,
      orchestrate: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
      suspend: suspendPublisher,
      resume: resumePublisher,
      getStatus: jest.fn().mockReturnValue({
        fingerprint: 'active-publisher',
        pid: 900_003,
        alive: true,
      }),
    };
    supervisor.appPath = '/Applications/Aglit AI.app';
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
    supervisor.verifyDesktopCaptureReadyAfterPromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn().mockImplementation(async (id: string) => {
      supervisor.state.activeGenerationId = id;
      supervisor.state.generations.old.status = 'draining';
      supervisor.state.generations[id].status = 'ready';
    });
    supervisor.verifyActiveGenerationRouting = jest.fn().mockResolvedValue(undefined);

    const req = Readable.from([
      JSON.stringify({
        appPath: '/Applications/.aglit-deploys/next.stage/Aglit AI.app',
        generationId: 'next',
        allowActiveWebRtcPromotion: true,
      }),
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
    expect(supervisor.spawnGeneration).toHaveBeenCalledTimes(1);
    expect(supervisor.spawnGeneration).toHaveBeenCalledWith({
      id: 'next',
      appPath: '/Applications/.aglit-deploys/generations/next/Aglit AI.app',
    });
    expect(commit).not.toHaveBeenCalled();
    expect(rollback).not.toHaveBeenCalled();
    expect(suspendPublisher).not.toHaveBeenCalled();
    expect(reconcilePublisher).toHaveBeenCalledTimes(1);
    expect(resumePublisher).not.toHaveBeenCalled();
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
  it('routes a connected desktop WebRTC session to the promoted generation immediately', async () => {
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
          startedAt: Date.now() - 120_000,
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
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
      },
    };

    supervisor.markWebRtcPeerState('old', 'session-1', 'connected');
    await supervisor.promoteGeneration('next');
    supervisor.state.generations.next.desktopCaptureReady = true;

    expect(supervisor.state.generations.old).toMatchObject({
      status: 'draining',
      requiresReplacementWebRtcPeer: true,
      connectedWebRtcPeerSessionIds: ['session-1'],
    });
    const beforeReplacement = await supervisor.selectGeneration(
      request('/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions/peer-1/offer')
    );
    expect({ phase: 'before', id: beforeReplacement?.id }).toEqual({ phase: 'before', id: 'next' });
    const replacementCreation = await supervisor.selectGeneration({
      ...request('/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions'),
      method: 'POST',
    });
    expect({ phase: 'creation', id: replacementCreation?.id }).toEqual({
      phase: 'creation',
      id: 'next',
    });
    const afterReplacement = await supervisor.selectGeneration(
      request('/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions/peer-1/offer')
    );
    expect({ phase: 'after', id: afterReplacement?.id }).toEqual({ phase: 'after', id: 'next' });
    await supervisor.reapDrainedGenerations(true);

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });
  it('rolls back to the still-live stream generation when routed verification fails', async () => {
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
          startedAt: Date.now() - 120_000,
          lastHealth: {
            ok: true,
            mainOk: true,
            remoteOk: true,
            checkedAt: Date.now(),
          },
        },
        candidate: {
          id: 'candidate',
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
    supervisor.markWebRtcPeerState('old', 'session-1', 'connected');
    supervisor.verifyCandidateGenerationRouting = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyPublicCandidateCanary = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyAfterPromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.checkGenerationHealth = jest.fn().mockResolvedValue({
      ok: true,
      mainOk: true,
      remoteOk: true,
      checkedAt: Date.now(),
    });
    supervisor.verifyActiveGenerationRouting = jest.fn().mockImplementation(async () => {
      await supervisor.reapDrainedGenerations(true);
      throw new Error('candidate routed verification failed');
    });

    await expect(supervisor.promoteGenerationWithRollback('candidate')).rejects.toThrow(
      'candidate routed verification failed'
    );

    expect(supervisor.state.activeGenerationId).toBe('old');
    expect(supervisor.state.generations.old.status).toBe('ready');
    expect(supervisor.state.generations.candidate.status).toBe('failed');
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

  const mockTunnelMonitorFetch = (options: {
    localOk?: boolean;
    aliasStatus?: number | null;
    aliasError?: Error;
  }) =>
    jest.fn(async (url: URL | RequestInfo) => {
      const rawUrl = String(url);
      if (rawUrl.includes('127.0.0.1')) {
        if (options.localOk === false) {
          return { ok: false, status: 503, json: async () => ({ status: 'unavailable' }) } as any;
        }
        return { ok: true, status: 200, json: async () => ({ status: 'ok' }) } as any;
      }
      if (options.aliasError) {
        throw options.aliasError;
      }
      const aliasStatus = options.aliasStatus ?? 200;
      return {
        ok: aliasStatus === 200,
        status: aliasStatus,
        json: async () => ({ status: aliasStatus === 200 ? 'ok' : 'unavailable' }),
      } as any;
    });

  it('does not restart the Cloudflare connector when public alias reaches the supervisor with 503', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({ aliasStatus: 503 }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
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

  it('does not restart a live Cloudflare connector when repeated in-machine alias probes time out', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({
      aliasError: new Error('hairpin route unavailable'),
    }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
      supervisor.tunnelProcess = { pid: process.pid };
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      for (let attempt = 0; attempt < 12; attempt += 1) {
        await supervisor.monitorCloudflareTunnel();
      }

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

  it('does not restart a live Cloudflare connector when the edge returns an origin error', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({ aliasStatus: 502 }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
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

  it('repairs a live Cloudflare connector after repeated tunnel-specific 530 responses', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({ aliasStatus: 530 }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
      supervisor.tunnelProcess = { pid: process.pid };
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      for (let attempt = 0; attempt < 9; attempt += 1) {
        await supervisor.monitorCloudflareTunnel();
      }

      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledTimes(1);
      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledWith(
        'public alias health returned 530 repeatedly'
      );
    } finally {
      global.fetch = originalFetch;
      if (previousAliasUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousAliasUrl;
      }
    }
  });

  it('repairs the Cloudflare connector immediately when its process is dead', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({
      localOk: false,
      aliasError: new Error('alias unavailable'),
    }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
      supervisor.tunnelProcess = null;
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      await supervisor.monitorCloudflareTunnel();

      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledTimes(1);
      expect(supervisor.ensureCloudflareTunnel).toHaveBeenCalledWith('connector process missing');
    } finally {
      global.fetch = originalFetch;
      if (previousAliasUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousAliasUrl;
      }
    }
  });

  it('does not hairpin the public alias when local origin health fails', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    const fetchMock = mockTunnelMonitorFetch({ localOk: false, aliasStatus: 200 });
    global.fetch = fetchMock as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
      supervisor.tunnelProcess = { pid: process.pid };
      supervisor.ensureCloudflareTunnel = jest.fn().mockResolvedValue(undefined);

      await supervisor.monitorCloudflareTunnel();

      expect(
        fetchMock.mock.calls.some(call => String(call[0]).includes('device-api.aglit.ai'))
      ).toBe(false);
      expect(supervisor.ensureCloudflareTunnel).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      if (previousAliasUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousAliasUrl;
      }
    }
  });

  it('persists recovered public alias telemetry without refreshing stale local health', async () => {
    const previousAliasUrl = process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
    process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL =
      'https://device-api.aglit.ai/remote-access/api/health';
    const originalFetch = global.fetch;
    global.fetch = mockTunnelMonitorFetch({ aliasStatus: 200 }) as any;
    try {
      const supervisor = makeSupervisor();
      supervisor.options.startTunnel = true;
      const localCheckedAt = Date.now() - 60_000;
      supervisor.tunnelProcess = { pid: process.pid };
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
              publicAliasOk: false,
              publicAliasStatus: 530,
              checkedAt: localCheckedAt,
            },
          },
        },
      };
      await supervisor.monitorCloudflareTunnel();
      expect(supervisor.state.generations.active.lastHealth).toMatchObject({
        publicAliasOk: true,
        publicAliasStatus: 200,
        publicAliasUrl: 'https://device-api.aglit.ai/remote-access/api/health',
        checkedAt: localCheckedAt,
      });
      expect(supervisor.state.generations.active.lastHealth.publicAliasCheckedAt).toBeGreaterThan(
        localCheckedAt
      );
    } finally {
      global.fetch = originalFetch;
      if (previousAliasUrl === undefined) {
        delete process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL;
      } else {
        process.env.AGLIT_PUBLIC_REMOTE_ACCESS_HEALTH_URL = previousAliasUrl;
      }
    }
  });
  it('retires a draining generation by SIGTERM-ing only the Electron pid', async () => {
    const supervisor = makeSupervisor();
    const electronPid = 424242;
    const providerPid = 424243;
    const child = { pid: electronPid, kill: jest.fn() };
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
          pid: electronPid,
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

    const live = new Set([electronPid, providerPid]);
    const originalKill = process.kill.bind(process);
    const killSpy = jest.spyOn(process, 'kill').mockImplementation(((
      pid: number,
      signal?: NodeJS.Signals | number
    ) => {
      if (pid !== electronPid && pid !== providerPid) {
        return originalKill(pid, signal as any);
      }
      if (signal === 0 || signal === undefined) {
        if (!live.has(pid)) {
          const error = new Error('ESRCH') as NodeJS.ErrnoException;
          error.code = 'ESRCH';
          throw error;
        }
        return true;
      }
      if (pid === electronPid && signal === 'SIGTERM') {
        live.delete(electronPid);
        return true;
      }
      return true;
    }) as typeof process.kill);

    try {
      await supervisor.reapDrainedGenerations();
      expect(killSpy).toHaveBeenCalledWith(electronPid, 'SIGTERM');
      expect(
        killSpy.mock.calls.some(call => call[0] === providerPid && call[1] === 'SIGTERM')
      ).toBe(false);
      expect(supervisor.state.generations.old.status).toBe('stopped');
    } finally {
      killSpy.mockRestore();
    }
  });

  it('retires a generation after the swap grace even if provider work is still reported', async () => {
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

    await supervisor.reapDrainedGenerations();
    expect(supervisor.state.generations.old.status).toBe('stopped');
    expect(supervisor.state.sessionPins).toEqual({});
    await expect(
      supervisor.selectGeneration(request('/agents/root-agent/tools/execute'))
    ).resolves.toMatchObject({ id: 'next' });
  });

  it('retires a detached tool-only execution after the swap grace', async () => {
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
          startedAt: Date.now() - 40 * 60_000,
          drainingSince: Date.now() - 25 * 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('retires a generation after the swap grace even when a long tool belongs to an active task', async () => {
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
          startedAt: Date.now() - 40 * 60_000,
          drainingSince: Date.now() - 25 * 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('retires a legacy generation after the swap grace even while task runs remain reported', async () => {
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
          startedAt: Date.now() - 40 * 60_000,
          drainingSince: Date.now() - 25 * 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now(),
        },
      },
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('clears every retired-generation route pin after fixed grace', async () => {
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

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
    expect(supervisor.state.sessionPins).toEqual({
      'sessionId:next-session': 'next',
    });
  });

  it('retains the previous generation for the post-promotion failure window', async () => {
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
          drainingSince: Date.now() - 30_000,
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

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('draining');

    supervisor.state.generations.old.drainingSince = Date.now() - 65_000;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('does not retain the previous generation for capture readiness after fixed grace', async () => {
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

      await supervisor.reapDrainedGenerations();

      expect(supervisor.state.generations.old.status).toBe('stopped');
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  });

  it('keeps a retired generation only inside the fixed swap grace', async () => {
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
          startedAt: Date.now() - 5_000,
          drainingSince: Date.now() - 5_000,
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

    await supervisor.reapDrainedGenerations();

    expect(child.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.old.status).toBe('draining');
  });

  it('retires an unreadable draining generation after the swap grace', async () => {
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
          startedAt: Date.now() - 10 * 60_000,
          drainingSince: Date.now() - 6 * 60 * 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now() - 6 * 60_000,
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

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('does not keep an unreadable draining generation alive past the swap grace', async () => {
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
          startedAt: Date.now() - 10 * 60_000,
          drainingSince: Date.now() - 10 * 60_000,
        },
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now() - 5 * 60_000,
          desktopCaptureReady: true,
        },
      },
    };
    supervisor.previousActiveGenerationId = null;
    supervisor.lastPromoteTimestamp = 0;

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.old.status).toBe('stopped');
  });

  it('does not retain a disconnected peer owner beyond fixed swap grace', async () => {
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
          connectedWebRtcPeerSessionIds: ['stale-peer'],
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

    await supervisor.reapDrainedGenerations();

    expect(candidateChild.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.candidate.status).toBe('starting');
  });

  it('reaps a stale detached unhealthy starting candidate after supervisor handoff', async () => {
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
        candidate: {
          id: 'candidate',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          pid: 4242,
          status: 'starting',
          startedAt: Date.now() - 3 * 60_000,
          lastHealth: {
            ok: false,
            mainOk: false,
            remoteOk: false,
            checkedAt: Date.now() - 2 * 60_000,
            error: 'health probe timed out',
          },
        },
      },
    };

    await supervisor.reapDrainedGenerations();

    expect(supervisor.state.generations.candidate.status).toBe('stopped');
    expect(supervisor.state.generations.active.status).toBe('ready');
  });

  it('keeps a healthy non-active ready candidate alive until the atomic swap', async () => {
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
          startedAt: Date.now() - 120_000,
          // Stale metadata must not make a candidate retirement-eligible. State controls
          // lifecycle: only `draining` may be reaped after the fixed grace.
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
    supervisor.children.set('candidate', candidateChild);

    await supervisor.reapDrainedGenerations();

    expect(candidateChild.kill).not.toHaveBeenCalled();
    expect(supervisor.state.generations.candidate.status).toBe('ready');

    supervisor.persistStateDurably = jest.fn().mockResolvedValue(undefined);
    await supervisor.promoteGeneration('candidate');

    expect(supervisor.state.activeGenerationId).toBe('candidate');
    expect(supervisor.state.generations.active.status).toBe('draining');
    expect(candidateChild.kill).not.toHaveBeenCalled();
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
    expect(supervisor.recoverActiveGenerationAfterExit).toHaveBeenCalledWith(
      supervisor.state.generations.active
    );
  });

  it('keeps the live fallback active without spawning a replacement after child exit', async () => {
    const supervisor = makeSupervisor();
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
    supervisor.waitForGenerationReady = jest.fn().mockResolvedValue(undefined);
    supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
    supervisor.promoteGeneration = jest.fn().mockResolvedValue(undefined);

    supervisor.handleGenerationExit('candidate', 1, null);
    await Promise.resolve();

    expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
    expect(supervisor.state.activeGenerationId).toBe('fallback');
    expect(supervisor.state.generations.fallback.status).toBe('ready');
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
    expect(supervisor.activeRecoveryPromise).toBeNull();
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
      await jest.advanceTimersByTimeAsync(90_000);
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

      await jest.advanceTimersByTimeAsync(120_000);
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
      supervisor.verifyDesktopCaptureReadyBeforePromotion = jest.fn().mockResolvedValue(undefined);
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

  it('rejects publisher orchestration for a different managed device without starting capture', async () => {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'managed-device';
    const orchestrate = jest.fn().mockResolvedValue(undefined);
    const supervisor = makeSupervisor();
    supervisor.options.persistentPublisherLifecycle = {
      orchestrate,
      getStatus: jest.fn().mockReturnValue(null),
    };
    const req = Readable.from([
      JSON.stringify({
        agentId: 'root-agent',
        deviceId: 'stale-device',
        streamId: 'display-1',
        streamType: 'desktop',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
      }),
    ]) as any;
    req.url = '/__aglit/deploy/publisher/orchestrate';
    req.method = 'POST';
    req.headers = { host: '127.0.0.1:49118' };
    const res = {
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await supervisor.handleControlRequest(req, res);

    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
      success: false,
      error: 'publisher_device_scope_mismatch',
      requestedDeviceId: 'stale-device',
      managedDeviceId: 'managed-device',
    });
    expect(orchestrate).not.toHaveBeenCalled();
  });

  it('rejects publisher orchestration outside the managed workspace scope without starting capture', async () => {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'managed-device';
    process.env.AGLIT_MANAGED_WORKSPACE_IDS = 'workspace-allowed, workspace-other';
    const orchestrate = jest.fn().mockResolvedValue(undefined);
    const supervisor = makeSupervisor();
    supervisor.options.persistentPublisherLifecycle = {
      orchestrate,
      getStatus: jest.fn().mockReturnValue(null),
    };
    const req = Readable.from([
      JSON.stringify({
        agentId: 'root-agent',
        deviceId: 'managed-device',
        streamId: 'display-1',
        streamType: 'desktop',
        sessionId: 'session-1',
        workspaceId: 'workspace-stale',
      }),
    ]) as any;
    req.url = '/__aglit/deploy/publisher/orchestrate';
    req.method = 'POST';
    req.headers = { host: '127.0.0.1:49118' };
    const res = {
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
    };

    await supervisor.handleControlRequest(req, res);

    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.end.mock.calls[0][0])).toMatchObject({
      success: false,
      error: 'publisher_workspace_scope_mismatch',
      requestedWorkspaceId: 'workspace-stale',
      managedWorkspaceIds: ['workspace-allowed', 'workspace-other'],
    });
    expect(orchestrate).not.toHaveBeenCalled();
  });

  it('rejects a queued snapshot older than the committed supervisor state', async () => {
    const supervisor = new RuntimeGenerationSupervisor({
      autostartGeneration: false,
      startTunnel: false,
    }) as any;
    await supervisor.stateLoadPromise;
    supervisor.storageManager.put = jest.fn().mockResolvedValue(undefined);
    supervisor.latestQueuedStateRevision = 7;
    supervisor.latestCommittedStateRevision = 7;

    await supervisor.enqueueStateSnapshot({
      activeGenerationId: 'older',
      generations: {},
      sessionPins: {},
      updatedAt: Date.now() - 1_000,
      revision: 6,
    });

    expect(supervisor.storageManager.put).not.toHaveBeenCalled();
  });

  it('does not recover a live active generation when its public alias remains viable', () => {
    const supervisor = makeSupervisor();
    const generation = {
      id: 'active',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      pid: process.pid,
      status: 'ready',
      startedAt: Date.now() - 60_000,
    };

    expect(
      supervisor.shouldRecoverActiveGenerationAfterHealthFailure(generation, {
        ok: false,
        mainOk: false,
        remoteOk: false,
        publicAliasOk: true,
        publicAliasUrl: 'https://device-api.aglit.ai/remote-access/api/health',
        checkedAt: Date.now(),
        error: 'localhost probe timed out',
      })
    ).toBe(false);
    expect(supervisor.activeHealthFailures.has(generation.id)).toBe(false);
  });

  it('does not retire a generation that is promoted again during reap', async () => {
    const supervisor = makeSupervisor();
    supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(undefined);
    let releaseCleanup!: () => void;
    supervisor.reapOrphanGenerationProfiles = jest.fn(
      () =>
        new Promise<void>(resolve => {
          releaseCleanup = resolve;
        })
    );
    const old = {
      id: 'old',
      appPath: '/Applications/Aglit AI.app',
      mainPort: 49217,
      remotePort: 49218,
      status: 'draining',
      startedAt: Date.now() - 120_000,
      drainingSince: Date.now() - 60_000,
    };
    supervisor.state = {
      activeGenerationId: 'next',
      updatedAt: Date.now(),
      revision: 1,
      sessionPins: { 'sessionId:provider-session': 'old' },
      generations: {
        old,
        next: {
          id: 'next',
          appPath: '/Applications/Aglit AI.app',
          mainPort: 49237,
          remotePort: 49238,
          status: 'ready',
          startedAt: Date.now() - 30_000,
        },
      },
    };

    const reap = supervisor.reapDrainedGenerationsOnce(true);
    await new Promise(resolve => setImmediate(resolve));
    supervisor.state.activeGenerationId = 'old';
    old.status = 'ready';
    releaseCleanup();
    await reap;

    expect(supervisor.state.activeGenerationId).toBe('old');
    expect(old.status).toBe('ready');
    expect(supervisor.state.sessionPins['sessionId:provider-session']).toBe('old');
  });
});

describe('runtime generation supervisor proxy timeouts', () => {
  it('treats remote chat event streams as long-lived proxy requests', () => {
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/events/stream?agentId=agent-1'
      )
    ).toBe(true);
    expect(isLongLivedRemoteProxyRequest('/remote-access/api/chats/active')).toBe(true);
    expect(isLongLivedRemoteProxyRequest('/remote-access/api/chats/stream')).toBe(true);
    expect(
      isLongLivedRemoteProxyRequest(
        '/remote-access/api/chats/session-1/remote-desktop/webrtc/sessions/webrtc-1/events?waitMs=25000'
      )
    ).toBe(true);
    expect(isLongLivedRemoteProxyRequest('/remote-access/api/other', 'text/event-stream')).toBe(
      true
    );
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
