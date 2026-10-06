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
