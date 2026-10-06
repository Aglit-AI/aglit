/// <reference types="jest" />
import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import childProcess from 'child_process';
import { Readable } from 'node:stream';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

// These lifecycle tests do not load managed workspace catalogs or run release canaries.
jest.mock('../workspace/workspace-service', () => ({
  getManagedResourcesSnapshot: jest.fn(),
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));

Object.assign(globalThis, {
  MessageChannel,
  MessagePort,
  ReadableStream,
  TransformStream,
  WritableStream,
});

const {
  countLiveProviderSessionsOwnedByGeneration,
  shouldRetainGenerationForWebRtcReplacement,
  shouldRetainGenerationForPinnedSessions,
  RuntimeGenerationSupervisor,
} = require('./runtime-generation-supervisor') as typeof import('./runtime-generation-supervisor');

describe('cold controller publisher release', () => {
  it.each([false, true])(
    'uses executing controller artifacts with explicit development=%s',
    async development => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-controller-publisher-'));
      const controllerApp = path.join(directory, 'new.app');
      const oldApp = path.join(directory, 'old.app');
      const entry = path.join(directory, 'development', 'main.js');
      for (const [app, fingerprint] of [
        [controllerApp, 'new-publisher'],
        [oldApp, 'old-publisher'],
      ]) {
        const resources = path.join(app, 'Contents', 'Resources', 'app');
        fs.mkdirSync(resources, { recursive: true });
        fs.writeFileSync(
          path.join(resources, 'build-info.json'),
          JSON.stringify({ publisherFingerprint: fingerprint })
        );
      }
      fs.mkdirSync(path.dirname(entry), { recursive: true });
      for (const file of [
        'persistent-desktop-publisher.html',
        'persistent-desktop-publisher-renderer.js',
        'persistent-desktop-publisher-preload.js',
      ]) {
        fs.writeFileSync(path.join(path.dirname(entry), file), file);
      }
      const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
      const stop = new Error('publisher reconciled');
      const reconcile = jest.fn().mockRejectedValue(stop);
      supervisor.stateLoadPromise = Promise.resolve();
      supervisor.appPath = controllerApp;
      supervisor.options = {
        autostartGeneration: false,
        developmentEntryPath: development ? entry : undefined,
        persistentPublisherLifecycle: { reconcile },
      };
      supervisor.storageManager = {
        get: jest.fn().mockResolvedValue({ requireAnywhereAccessTwoFactor: false }),
        put: jest.fn(),
      };
      supervisor.listenOnStablePort = jest.fn().mockResolvedValue(undefined);
      supervisor.prepareManagedChromeExtension = jest.fn().mockResolvedValue(undefined);
      supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(0);
      supervisor.getActiveGeneration = jest.fn().mockReturnValue({
        id: 'old',
        appPath: oldApp,
        developmentEntryPath: path.join(directory, 'obsolete-development', 'main.js'),
      });
      const { PathManager } = require('../../utils/path-manager');
      const rotate = jest
        .spyOn(PathManager, 'rotateManagedStartupLogs')
        .mockImplementation(() => {});
      try {
        await expect(supervisor.start()).rejects.toBe(stop);
        expect(reconcile).toHaveBeenCalledWith({
          appPath: development ? entry : controllerApp,
          fingerprint: development ? expect.any(String) : 'new-publisher',
        });
      } finally {
        rotate.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  );
});

describe('terminal generation ownership retention', () => {
  it('keeps live failed and stopped owners while collecting exited records', () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.children = new Map();
    supervisor.state = {
      activeGenerationId: 'active',
      generations: {
        active: { id: 'active', status: 'ready', pid: process.pid },
        failed: { id: 'failed', status: 'failed', pid: process.pid },
        stopped: { id: 'stopped', status: 'stopped', pid: process.pid },
        exited: { id: 'exited', status: 'failed', pid: 2147483647 },
      },
    };
    supervisor.pruneTerminalGenerations();
    expect(Object.keys(supervisor.state.generations).sort()).toEqual([
      'active',
      'failed',
      'stopped',
    ]);
    supervisor.state.generations.failed.pid = 2147483647;
    supervisor.pruneTerminalGenerations();
    expect(supervisor.state.generations.failed).toBeUndefined();
  });

  it('retains a live child handle even when the persisted PID is unavailable', () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.children = new Map([['failed', { pid: process.pid }]]);
    supervisor.state = {
      activeGenerationId: null,
      generations: { failed: { id: 'failed', status: 'failed' } },
    };
    supervisor.pruneTerminalGenerations();
    expect(supervisor.state.generations.failed).toBeDefined();
    supervisor.children.clear();
    supervisor.pruneTerminalGenerations();
    expect(supervisor.state.generations.failed).toBeUndefined();
  });
});

describe('native provider generation drain', () => {
  let registry: string;
  const priorRegistry = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
  beforeEach(() => {
    registry = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-drain-'));
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = registry;
  });
  afterEach(() => {
    if (priorRegistry === undefined) delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    else process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = priorRegistry;
    fs.rmSync(registry, { recursive: true, force: true });
  });
  it.each(['active', 'paused', 'completed'])(
    'retains the owner while its native PID lives (%s)',
    async status => {
      fs.writeFileSync(
        path.join(registry, 'session.json'),
        JSON.stringify({
          sessionId: 'session',
          streamId: 'stream',
          ownerProcessPid: 1234,
          pid: process.pid,
          status,
        })
      );
      expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(1);
      expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 5678 })).toBe(0);
    }
  );
  it('releases the owner after its native process exits or record is removed', async () => {
    fs.writeFileSync(
      path.join(registry, 'session.json'),
      JSON.stringify({
        sessionId: 'session',
        ownerProcessPid: 1234,
        pid: 2147483647,
        status: 'active',
      })
    );
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
    fs.unlinkSync(path.join(registry, 'session.json'));
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
  });
  it('does not mistake an unreadable registry for a drained generation', async () => {
    const invalidDirectory = path.join(registry, 'not-a-directory');
    fs.writeFileSync(invalidDirectory, '');
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = invalidDirectory;
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBeGreaterThan(0);
  });
  it('retains the owner when the live provider pid belongs to the generation tree', async () => {
    fs.writeFileSync(
      path.join(registry, 'session.json'),
      JSON.stringify({
        sessionId: 'session',
        streamId: 'stream',
        ownerProcessPid: 9999,
        pid: process.pid,
        status: 'active',
      })
    );
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: process.pid })).toBe(1);
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 5678 })).toBe(0);
  });
  it('matches a chat session id even when the registry file is named for its stream', async () => {
    fs.writeFileSync(
      path.join(registry, 'stream-123.json'),
      JSON.stringify({
        sessionId: 'chat-123',
        streamId: 'stream-123',
        ownerProcessPid: 1234,
        pid: process.pid,
        status: 'active',
      })
    );
    expect(await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 }, ['chat-123'])).toBe(1);
    expect(
      await countLiveProviderSessionsOwnedByGeneration({ pid: 1234 }, ['different-chat'])
    ).toBe(0);
  });
  it('routes a reconnect to the draining generation that still owns the provider', async () => {
    fs.writeFileSync(
      path.join(registry, 'stream-123.json'),
      JSON.stringify({
        sessionId: 'chat-123',
        streamId: 'stream-123',
        ownerProcessPid: process.pid,
        pid: process.pid,
        status: 'active',
      })
    );
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.persistState = jest.fn();
    supervisor.state = {
      activeGenerationId: 'next',
      sessionPins: {},
      generations: {
        old: {
          id: 'old',
          status: 'draining',
          pid: process.pid,
          drainingSince: Date.now(),
        },
        next: { id: 'next', status: 'ready', pid: process.pid },
      },
    };

    const eventRequest = {
      method: 'GET',
      url: '/remote-access/api/chats/chat-123/events/stream',
      headers: { host: '127.0.0.1:49118' },
    } as any;
    const historyRequest = {
      method: 'GET',
      url: '/remote-access/api/chats/chat-123',
      headers: { host: '127.0.0.1:49118' },
    } as any;
    await expect(supervisor.selectGeneration(eventRequest)).resolves.toMatchObject({ id: 'old' });
    await expect(supervisor.selectGeneration(historyRequest)).resolves.toMatchObject({
      id: 'next',
    });
  });
});

describe('bounded ownership query availability', () => {
  it.each(['win32', 'darwin'])(
    'serves HTTP and timers while a shared %s inspection is pending, then retries failure',
    async targetPlatform => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'windows-provider-drain-'));
      const priorRegistry = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      fs.writeFileSync(path.join(directory, 'session.json'), '{}');
      process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = directory;
      Object.defineProperty(process, 'platform', { value: targetPlatform });
      let finishInspection:
        | ((error: Error | null, output: string, stderr: string) => void)
        | undefined;
      const inspection = jest.spyOn(childProcess, 'execFile').mockImplementation(((
        ...args: unknown[]
      ) => {
        finishInspection = args.at(-1) as typeof finishInspection;
        return {};
      }) as any);
      const server = http.createServer((_, response) => response.end('available'));
      let pending: Promise<number> | undefined;
      try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        pending = countLiveProviderSessionsOwnedByGeneration({ pid: 1234 });
        const rejected = expect(pending).rejects.toThrow('preserving running generations');
        const concurrent = countLiveProviderSessionsOwnedByGeneration({
          pid: 5678,
        });
        const concurrentRejected = expect(concurrent).rejects.toThrow(
          'preserving running generations'
        );
        // Registry reads are asynchronous; wait for the first process inspection to start.
        for (let attempt = 0; inspection.mock.calls.length === 0 && attempt < 100; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(inspection).toHaveBeenCalledTimes(1);
        expect(inspection.mock.calls[0][2]).toMatchObject({
          timeout: 10000,
          maxBuffer: 16 * 1024 * 1024,
        });
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        const address = server.address() as { port: number };
        const response = await new Promise<string>((resolve, reject) => {
          http
            .get(`http://127.0.0.1:${address.port}/`, response => {
              let body = '';
              response.on('data', chunk => {
                body += chunk;
              });
              response.on('end', () => resolve(body));
            })
            .on('error', reject);
        });
        expect(response).toBe('available');
        finishInspection!(new Error('inspection timed out'), '', '');
        await rejected;
        await concurrentRejected;
        // A failure is not cached as an empty inventory on the next drain attempt.
        const retry = countLiveProviderSessionsOwnedByGeneration({ pid: 1234 });
        const retryRejected = expect(retry).rejects.toThrow('preserving running generations');
        for (let attempt = 0; inspection.mock.calls.length < 2 && attempt < 100; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(inspection).toHaveBeenCalledTimes(2);
        finishInspection!(new Error('inspection failed'), '', '');
        await retryRejected;
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        inspection.mockRestore();
        Object.defineProperty(process, 'platform', platform);
        if (priorRegistry === undefined) delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
        else process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = priorRegistry;
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  );

  it('matches exact descendants and retains generations when a later scan fails', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-scan-'));
    const priorRegistry = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = directory;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    fs.writeFileSync(
      path.join(directory, 'stream.json'),
      JSON.stringify({
        sessionId: 'chat',
        streamId: 'stream',
        ownerProcessPid: 12345,
        pid: process.pid,
      })
    );
    const inspection = jest.spyOn(childProcess, 'execFile').mockImplementation(((
      ...args: any[]
    ) => {
      const callback = args.at(-1);
      queueMicrotask(() =>
        callback(null, `1234 1 generation\n12345 1234 child\n${process.pid} 1 provider\n`, '')
      );
      return {};
    }) as any);
    try {
      const counts = await Promise.all([
        countLiveProviderSessionsOwnedByGeneration({ pid: 1234 }, ['chat']),
        countLiveProviderSessionsOwnedByGeneration({ pid: 123 }, ['chat']),
        countLiveProviderSessionsOwnedByGeneration({ pid: 1234 }, ['other-chat']),
      ]);
      expect(counts).toEqual([1, 0, 0]);
      expect(inspection).toHaveBeenCalled();
      inspection.mockImplementation(((...args: any[]) => {
        queueMicrotask(() => args.at(-1)(new Error('inspection timed out'), '', ''));
        return {};
      }) as any);
      const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
      supervisor.state = {
        activeGenerationId: 'next',
        sessionPins: {},
        generations: {
          old: {
            id: 'old',
            status: 'draining',
            pid: process.pid,
            startedAt: 0,
            drainingSince: 0,
          },
          next: { id: 'next', status: 'ready', pid: process.pid },
        },
      };
      supervisor.children = new Map();
      supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(0);
      supervisor.reapOrphanGenerationProfiles = jest.fn().mockResolvedValue(undefined);
      supervisor.retiringGenerationIds = new Set();
      supervisor.persistState = jest.fn();
      const kill = jest.spyOn(process, 'kill');
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await supervisor.reapDrainedGenerationsOnce();
        expect(supervisor.state.generations.old).toBeDefined();
        expect(supervisor.retiringGenerationIds.size).toBe(0);
        expect(kill).not.toHaveBeenCalled();
        await expect(
          supervisor.selectGeneration({
            method: 'GET',
            url: '/remote-access/api/chats/chat/events/stream',
            headers: { host: '127.0.0.1:49118' },
          })
        ).resolves.toBeNull();
        expect(supervisor.state.activeGenerationId).toBe('next');
        await expect(
          supervisor.selectGeneration({
            method: 'GET',
            url: '/remote-access/api/chats/chat',
            headers: { host: '127.0.0.1:49118' },
          })
        ).resolves.toMatchObject({ id: 'next' });
      } finally {
        kill.mockRestore();
        warning.mockRestore();
      }
    } finally {
      inspection.mockRestore();
      Object.defineProperty(process, 'platform', platform);
      if (priorRegistry === undefined) delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
      else process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = priorRegistry;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('deploy publisher continuity', () => {
  it('allows a changed publisher through to native artifact integrity validation', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-promote-'));
    const candidate = path.join(directory, 'candidate.app');
    const resources = path.join(candidate, 'Contents', 'Resources', 'app');
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(
      path.join(resources, 'build-info.json'),
      JSON.stringify({ publisherFingerprint: 'new-publisher' })
    );
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    const publisher = {
      getStatus: jest.fn().mockReturnValue({
        alive: true,
        ready: true,
        fingerprint: 'live-publisher',
      }),
      reconcile: jest.fn(),
    };
    supervisor.options = { persistentPublisherLifecycle: publisher };
    supervisor.state = {
      activeGenerationId: 'active',
      generations: { active: { id: 'active', status: 'ready' } },
    };
    supervisor.getActiveGeneration = jest.fn().mockReturnValue(supervisor.state.generations.active);
    supervisor.spawnGeneration = jest.fn();
    const request = Readable.from([
      JSON.stringify({ appPath: candidate, generationId: 'candidate' }),
    ]) as any;
    request.method = 'POST';
    request.url = '/__aglit/deploy/promote';
    request.headers = { host: 'localhost' };
    const response = { setHeader: jest.fn(), end: jest.fn() } as any;
    try {
      await supervisor.handleControlRequest(request, response);
      expect(response.statusCode).toBe(409);
      expect(JSON.parse(response.end.mock.calls[0][0]).error).toBe(
        'native_artifact_provenance_invalid'
      );
      expect(supervisor.state.activeGenerationId).toBe('active');
      expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
      expect(publisher.reconcile).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('WebRTC generation drain', () => {
  it('retains packaged and development generations until the same peer is replaced', () => {
    expect(
      shouldRetainGenerationForWebRtcReplacement({
        requiresReplacementWebRtcPeer: true,
        connectedWebRtcPeerSessionIds: ['webrtc-session'],
      })
    ).toBe(true);
  });

  it('allows retirement after replacement or an explicit force reap', () => {
    expect(
      shouldRetainGenerationForWebRtcReplacement({
        requiresReplacementWebRtcPeer: false,
        connectedWebRtcPeerSessionIds: ['webrtc-session'],
      })
    ).toBe(false);
    expect(
      shouldRetainGenerationForWebRtcReplacement(
        {
          requiresReplacementWebRtcPeer: true,
          connectedWebRtcPeerSessionIds: ['webrtc-session'],
        },
        true
      )
    ).toBe(false);
  });
});

describe('pinned session generation drain', () => {
  it('retains a draining generation while a session is still pinned to it', () => {
    expect(
      shouldRetainGenerationForPinnedSessions('gen-old', {
        'chat-session': 'gen-old',
      })
    ).toBe(true);
  });

  it('allows retirement after pins move or an explicit force reap', () => {
    expect(
      shouldRetainGenerationForPinnedSessions('gen-old', {
        'chat-session': 'gen-new',
      })
    ).toBe(false);
    expect(
      shouldRetainGenerationForPinnedSessions('gen-old', { 'chat-session': 'gen-old' }, true)
    ).toBe(false);
  });
});

describe('essential fast deployment readiness', () => {
  it('checks HTTP generation health instead of treating a live PID as ready', async () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    const generation = {
      id: 'candidate',
      pid: process.pid,
      status: 'starting',
    };
    supervisor.state = { generations: { candidate: generation } };
    supervisor.persistState = jest.fn();
    supervisor.checkGenerationHealth = jest.fn().mockResolvedValue({
      ok: true,
      mainOk: true,
      remoteOk: true,
      processStartup: { state: 'ready' },
    });
    await expect(supervisor.waitForGenerationReady('candidate', 1000)).resolves.toBe(generation);
    expect(supervisor.checkGenerationHealth).toHaveBeenCalledWith(generation);
  });
  it('does not promote a candidate with an outdated live extension in fast mode', async () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.state = {
      activeGenerationId: 'old',
      generations: { candidate: {} },
    };
    supervisor.verifyManagedChromeExtensionBeforePromotion = jest
      .fn()
      .mockRejectedValue(new Error('live version mismatch'));
    supervisor.promoteGeneration = jest.fn();
    await expect(supervisor.promoteGenerationWithRollback('candidate')).rejects.toThrow(
      'live version mismatch'
    );
    expect(supervisor.promoteGeneration).not.toHaveBeenCalled();
    expect(supervisor.state.activeGenerationId).toBe('old');
  });
});

describe('sustained partial runtime failure recovery', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    { mainOk: false, remoteOk: true },
    { mainOk: true, remoteOk: false },
  ])('recovers either API after six failures over two minutes: %j', health => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.activeHealthFailures = new Map();
    supervisor.suppressActiveHealthRecoveryUntil = 0;
    const generation = { id: 'partial-failure' };
    const now = jest.spyOn(Date, 'now');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let index = 0; index < 6; index += 1) {
      now.mockReturnValue(1_000_000 + index * 24_000);
      expect(supervisor.shouldRecoverActiveGenerationAfterHealthFailure(generation, health)).toBe(
        index === 5
      );
    }
  });

  it('does not turn a burst of concurrent failed probes into immediate recovery', () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.activeHealthFailures = new Map();
    supervisor.suppressActiveHealthRecoveryUntil = 0;
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let index = 0; index < 20; index += 1) {
      expect(
        supervisor.shouldRecoverActiveGenerationAfterHealthFailure(
          { id: 'burst' },
          { mainOk: false, remoteOk: true }
        )
      ).toBe(false);
    }
  });
});

describe('explicit runtime maintenance recovery', () => {
  it('repairs an existing unhealthy generation instead of accepting its live PID', async () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    const active = { id: 'wedged' };
    const replacement = { id: 'replacement' };
    supervisor.getActiveGeneration = jest
      .fn()
      .mockReturnValueOnce(active)
      .mockReturnValue(replacement);
    supervisor.checkGenerationHealth = jest
      .fn()
      .mockResolvedValueOnce({ mainOk: false, remoteOk: true })
      .mockResolvedValueOnce({
        mainOk: true,
        remoteOk: true,
        processStartup: { state: 'ready' },
      });
    supervisor.recoverActiveGeneration = jest.fn();
    expect(await supervisor.recoverActiveRuntime()).toBe(true);
    expect(supervisor.recoverActiveGeneration).toHaveBeenCalledWith(
      active,
      'manual recovery of unhealthy runtime'
    );
    expect(supervisor.checkGenerationHealth).toHaveBeenLastCalledWith(replacement, {
      includePublicAlias: false,
      recoveryMode: 'none',
    });
  });

  it('reports failure when replacement remains unhealthy', async () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.getActiveGeneration = jest.fn().mockReturnValue({ id: 'wedged' });
    supervisor.checkGenerationHealth = jest
      .fn()
      .mockResolvedValue({ mainOk: false, remoteOk: false });
    supervisor.recoverActiveGeneration = jest.fn();
    expect(await supervisor.recoverActiveRuntime()).toBe(false);
  });

  it('preserves a healthy active runtime without restarting it', async () => {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    supervisor.getActiveGeneration = jest.fn().mockReturnValue({ id: 'healthy' });
    supervisor.checkGenerationHealth = jest.fn().mockResolvedValue({
      mainOk: true,
      remoteOk: true,
      processStartup: { state: 'ready' },
    });
    supervisor.recoverActiveGeneration = jest.fn();
    expect(await supervisor.recoverActiveRuntime()).toBe(true);
    expect(supervisor.recoverActiveGeneration).not.toHaveBeenCalled();
  });
});

describe('generation proxy cancellation ownership', () => {
  it.each([true, false])(
    'only aborts upstream when the client response is unfinished: finished=%s',
    finished => {
      const { EventEmitter } = require('node:events');
      const upstream = Object.assign(new EventEmitter(), {
        destroy: jest.fn(),
        setTimeout: jest.fn(),
        end: jest.fn(),
      });
      const request = jest.spyOn(http, 'request').mockReturnValue(upstream);
      const req = Object.assign(new EventEmitter(), {
        url: '/read',
        method: 'GET',
        headers: { host: '127.0.0.1' },
        socket: { localPort: 1 },
      });
      const res = Object.assign(new EventEmitter(), {
        writableFinished: finished,
      });
      const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
      supervisor.options = { stableMainPort: 1 };
      try {
        supervisor.proxyHttp(req, res, {
          id: 'active',
          mainPort: 2,
          remotePort: 3,
        });
        res.emit('close');
        expect(upstream.destroy).toHaveBeenCalledTimes(finished ? 0 : 1);
        expect(request).toHaveBeenCalledTimes(1);
      } finally {
        request.mockRestore();
      }
    }
  );
});

describe('deployment cleanup completion', () => {
  it('preserves owner layout and connection ownership through real controller adoption', async () => {
    const prototype = RuntimeGenerationSupervisor.prototype as any;
    const spies = [
      jest.spyOn(prototype, 'resolveStorageManagerSafe').mockReturnValue(null),
      jest.spyOn(prototype, 'loadState').mockResolvedValue(undefined),
      jest.spyOn(prototype, 'start').mockImplementation(async function (this: any) {
        this.state = {
          activeGenerationId: 'next',
          generations: { next: { id: 'next', status: 'ready' } },
          sessionPins: {},
        };
      }),
      jest.spyOn(prototype, 'close').mockImplementation(async function (this: any) {
        this.server.close();
      }),
      jest.spyOn(prototype, 'checkGenerationHealth').mockResolvedValue({ ok: true }),
      jest.spyOn(prototype, 'persistStateDurably').mockResolvedValue(undefined),
    ];
    let owner: any;
    try {
      owner = new RuntimeGenerationSupervisor({
        appPath: '/fixture/app',
        developmentEntryPath: '/fixture/main.js',
      });
      owner.state = {
        activeGenerationId: 'next',
        generations: { next: { id: 'next', status: 'ready' } },
        sessionPins: {},
      };
      const fields = Object.getOwnPropertyNames(owner).sort();
      const release = owner.trackGenerationConnection('prior');
      expect(Object.getOwnPropertyNames(owner).sort()).toEqual(fields);
      class Replacement extends RuntimeGenerationSupervisor {}
      const adopted = await owner.handoffDevelopmentController(Replacement, '/fixture/next.js');
      expect(adopted).toBe(owner);
      expect(Object.getPrototypeOf(owner)).toBe(Replacement.prototype);
      expect(owner.getGenerationConnections().get('prior')).toBe(1);
      expect(Object.getOwnPropertyNames(owner).sort()).toEqual(fields);
      release();
      expect(owner.getGenerationConnections().has('prior')).toBe(false);
    } finally {
      owner?.server.close();
      for (const spy of spies) spy.mockRestore();
    }
  });

  function fixture() {
    const supervisor = Object.create(RuntimeGenerationSupervisor.prototype) as any;
    const old = { id: 'old', status: 'stopped', retirementPending: true };
    const next = {
      id: 'next',
      status: 'ready',
      deployCleanup: {
        status: 'pending',
        generationIds: ['old'],
        verifiedGenerationIds: [],
      },
    };
    Object.assign(supervisor, {
      state: {
        activeGenerationId: 'next',
        sessionPins: {},
        generations: { old, next },
      },
      children: new Map(),
      retiringGenerationIds: new Set(),
      options: {},
      persistState: jest.fn(),
      persistStateDurably: jest.fn().mockResolvedValue(undefined),
      verifyActiveGenerationRouting: jest.fn().mockResolvedValue(undefined),
    });
    return { supervisor, old, next };
  }

  it('keeps failed deletion pending and verifies the same generation on retry', async () => {
    const { supervisor, next } = fixture();
    supervisor.reapDrainedGenerations = jest
      .fn()
      .mockRejectedValueOnce(new Error('EACCES: bundle delete'))
      .mockImplementation(async () => {
        next.deployCleanup.verifiedGenerationIds.push('old');
      });
    await expect(supervisor.completeDeploymentCleanup(next)).rejects.toThrow('EACCES');
    expect(supervisor.state.activeGenerationId).toBe('next');
    expect(next.status).toBe('ready');
    expect(next.deployCleanup.status).toBe('pending');
    await supervisor.completeDeploymentCleanup(next);
    expect(next.deployCleanup.status).toBe('complete');
    expect(supervisor.verifyActiveGenerationRouting).toHaveBeenCalledWith(
      'next',
      expect.any(Number)
    );
    expect(supervisor.persistStateDurably).toHaveBeenCalledTimes(2);
  });

  it('does not publish a complete receipt when durable persistence fails', async () => {
    const { supervisor, next } = fixture();
    supervisor.reapDrainedGenerations = jest.fn(async () => {
      next.deployCleanup.verifiedGenerationIds.push('old');
    });
    supervisor.persistStateDurably.mockRejectedValueOnce(new Error('receipt write failed'));
    await expect(supervisor.completeDeploymentCleanup(next)).rejects.toThrow(
      'receipt write failed'
    );
    expect(next.deployCleanup.status).toBe('pending');
    expect(next.deployCleanup.completedAt).toBeUndefined();
    expect(supervisor.state.activeGenerationId).toBe('next');
  });

  it('retains exited ownership records while cleanup is pending', () => {
    const { supervisor, old } = fixture();
    Object.assign(old, { pid: 2147483647, stoppedAt: 0, startedAt: 0 });
    supervisor.pruneTerminalGenerations();
    expect(supervisor.state.generations.old).toBe(old);
  });

  it('requires deletion of real generation/profile directories and retries a false-success removal', async () => {
    const { supervisor, old, next } = fixture();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-retirement-'));
    const generationRoot = path.join(root, '.aglit-deploys', 'generations', 'old');
    const appPath = path.join(generationRoot, 'Aglit AI.app');
    const userData = path.join(root, 'user-data');
    const profile = path.join(userData, 'deploy', 'electron-profiles', 'old');
    fs.mkdirSync(appPath, { recursive: true });
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(appPath, 'revision.txt'), 'prior revision');
    const closed = http.createServer();
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as import('net').AddressInfo).port;
    await new Promise<void>(resolve => closed.close(() => resolve()));
    const ownedProcess = childProcess.spawn(
      process.execPath,
      ['-e', 'process.send("ready"); setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
    );
    await new Promise<void>((resolve, reject) => {
      ownedProcess.once('message', () => resolve());
      ownedProcess.once('error', reject);
    });
    Object.assign(old, {
      appPath,
      mainPort: port,
      remotePort: port,
      startedAt: 0,
      pid: ownedProcess.pid,
    });
    supervisor.appPath = path.join(root, 'canonical.app');
    supervisor.reapUntrackedAglitAppRoots = jest.fn().mockResolvedValue(0);
    supervisor.reapOrphanGenerationProfiles = jest.fn().mockResolvedValue(0);
    const { PathManager } = require('../../utils/path-manager');
    const userDataPath = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userData);
    const remove = fs.promises.rm.bind(fs.promises);
    const deletion = jest
      .spyOn(fs.promises, 'rm')
      .mockImplementation(async (target: any, options: any) => {
        if (target !== generationRoot) await remove(target, options);
      });
    try {
      await expect(supervisor.reapDrainedGenerationsOnce()).rejects.toThrow('still exists');
      expect(() => process.kill(ownedProcess.pid!, 0)).toThrow();
      expect(fs.existsSync(appPath)).toBe(true);
      expect((old as any).retirementVerifiedAt).toBeUndefined();
      expect(old.retirementPending).toBe(true);
      expect(next.deployCleanup.verifiedGenerationIds).toEqual([]);
      deletion.mockRestore();
      await supervisor.reapDrainedGenerationsOnce();
      expect(fs.existsSync(generationRoot)).toBe(false);
      expect(fs.existsSync(profile)).toBe(false);
      expect((old as any).retirementVerifiedAt).toEqual(expect.any(Number));
      expect(next.deployCleanup.verifiedGenerationIds).toEqual(['old']);
      expect(supervisor.state.activeGenerationId).toBe('next');
    } finally {
      deletion.mockRestore();
      userDataPath.mockRestore();
      if (ownedProcess.exitCode === null && ownedProcess.signalCode === null) {
        const exited = new Promise<void>(resolve => ownedProcess.once('exit', () => resolve()));
        ownedProcess.kill('SIGTERM');
        await exited;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    'returns failure then success through the actual local control handler without respawning (existing receipt: %s)',
    async existingReceipt => {
      const { supervisor, next } = fixture();
      if (!existingReceipt) delete (next as any).deployCleanup;
      supervisor.reapDrainedGenerations = jest
        .fn()
        .mockRejectedValueOnce(new Error('cleanup denied'))
        .mockImplementation(async () => {
          next.deployCleanup.verifiedGenerationIds.push('old');
        });
      supervisor.spawnGeneration = jest.fn();
      const server = http.createServer((req, res) => {
        void supervisor.handleControlRequest(req, res);
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as import('net').AddressInfo).port;
      const send = async () => {
        return new Promise<{ status: number; body: any }>((resolve, reject) => {
          const req = http.request(
            {
              host: '127.0.0.1',
              port,
              method: 'POST',
              path: '/__aglit/deploy/promote',
              headers: { 'content-type': 'application/json' },
            },
            res => {
              let body = '';
              res.on('data', chunk => {
                body += chunk;
              });
              res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(body) }));
            }
          );
          req.on('error', reject);
          req.end(
            JSON.stringify({
              generationId: 'next',
              appPath: '/consumed/stage.app',
              phase: 'activate',
            })
          );
        });
      };
      try {
        const failed = await send();
        expect(failed.status).toBe(409);
        expect(failed.body).toMatchObject({
          success: false,
          activeGenerationId: 'next',
          error: 'generation_cleanup_incomplete',
        });
        const succeeded = await send();
        expect(succeeded.status).toBe(200);
        expect(succeeded.body).toMatchObject({
          success: true,
          deployCleanup: { status: 'complete' },
        });
        expect(supervisor.spawnGeneration).not.toHaveBeenCalled();
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    }
  );

  it('preserves a real proxied response while new requests use the promoted pointer', async () => {
    const { supervisor } = fixture();
    supervisor.options = { stableMainPort: -1 };
    let held: http.ServerResponse | undefined;
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => {
      started = resolve;
    });
    const oldServer = http.createServer((_req, res) => {
      held = res;
      started();
    });
    const nextServer = http.createServer((_req, res) => res.end('new revision'));
    const listen = (server: http.Server) =>
      new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    await listen(oldServer);
    await listen(nextServer);
    const old = {
      id: 'old',
      mainPort: (oldServer.address() as import('net').AddressInfo).port,
      remotePort: (oldServer.address() as import('net').AddressInfo).port,
    };
    const next = {
      id: 'next',
      mainPort: (nextServer.address() as import('net').AddressInfo).port,
      remotePort: (nextServer.address() as import('net').AddressInfo).port,
    };
    const stable = http.createServer((req, res) =>
      supervisor.proxyHttp(req, res, supervisor.state.activeGenerationId === 'old' ? old : next)
    );
    await listen(stable);
    const port = (stable.address() as import('net').AddressInfo).port;
    const read = () =>
      new Promise<string>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/read' }, res => {
            let result = '';
            res.on('data', chunk => {
              result += chunk;
            });
            res.on('end', () => resolve(result));
          })
          .on('error', reject);
      });
    try {
      supervisor.state.activeGenerationId = 'old';
      const inFlight = read();
      await startedPromise;
      expect(supervisor.getGenerationConnections().get('old')).toBe(1);
      supervisor.state.activeGenerationId = 'next';
      expect(await read()).toBe('new revision');
      expect(supervisor.getGenerationConnections().get('old')).toBe(1);
      held!.end('old response completed');
      expect(await inFlight).toBe('old response completed');
      expect(supervisor.getGenerationConnections().has('old')).toBe(false);
    } finally {
      held?.end();
      for (const server of [stable, oldServer, nextServer]) {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    }
  });
});
