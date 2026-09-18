/// <reference types="jest" />
import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, TransformStream, WritableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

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
      supervisor.startManagedChromeExtensionUpdater = jest.fn().mockResolvedValue(undefined);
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
    status => {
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
      expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(1);
      expect(countLiveProviderSessionsOwnedByGeneration({ pid: 5678 })).toBe(0);
    }
  );
  it('releases the owner after its native process exits or record is removed', () => {
    fs.writeFileSync(
      path.join(registry, 'session.json'),
      JSON.stringify({
        sessionId: 'session',
        ownerProcessPid: 1234,
        pid: 2147483647,
        status: 'active',
      })
    );
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
    fs.unlinkSync(path.join(registry, 'session.json'));
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBe(0);
  });
  it('does not mistake an unreadable registry for a drained generation', () => {
    const invalidDirectory = path.join(registry, 'not-a-directory');
    fs.writeFileSync(invalidDirectory, '');
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = invalidDirectory;
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 1234 })).toBeGreaterThan(0);
  });
  it('retains the owner when the live provider pid belongs to the generation tree', () => {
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
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: process.pid })).toBe(1);
    expect(countLiveProviderSessionsOwnedByGeneration({ pid: 5678 })).toBe(0);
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
