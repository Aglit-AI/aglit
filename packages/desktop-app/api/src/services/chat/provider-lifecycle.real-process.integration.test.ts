/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import { spawn, type ChildProcess } from 'node:child_process';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as fs from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;

type SpawnedTree = {
  root: ChildProcess;
  rootPid: number;
  childPid: number;
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitForExit = async (pid: number, timeoutMs = 3_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  if (isAlive(pid)) throw new Error(`process ${pid} remained alive`);
};

const spawnProviderTree = async (): Promise<SpawnedTree> => {
  const source = [
    "const { spawn } = require('node:child_process');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "process.stdout.write(JSON.stringify({ childPid: child.pid }) + '\\n');",
    "setInterval(() => {}, 1000);",
  ].join('');
  const root = spawn(process.execPath, ['-e', source], {
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!root.pid || !root.stdout) throw new Error('provider tree failed to start');
  const childPid = await new Promise<number>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('provider child did not report ready')), 3_000);
    root.once('error', reject);
    root.stdout!.on('data', chunk => {
      output += chunk.toString();
      const newline = output.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      resolve((JSON.parse(output.slice(0, newline)) as { childPid: number }).childPid);
    });
  });
  return { root, rootPid: root.pid, childPid };
};

describe('provider lifecycle real-process integration', () => {
  jest.setTimeout(30_000);

  const originalEnv = {
    userData: process.env.AGLIT_USER_DATA_PATH,
    invocations: process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR,
    sqliteNamespaces: process.env.AGLIT_SQLITE_STORAGE_NAMESPACES,
  };
  const spawnedPids = new Set<number>();
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-provider-lifecycle-'));
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = path.join(
      tempRoot,
      'runtime',
      'active-provider-invocations'
    );
    process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = 'provider-lifecycle-harness';
  });

  afterAll(async () => {
    for (const pid of spawnedPids) {
      if (!isAlive(pid)) continue;
      try {
        process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    }
    if (originalEnv.userData === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = originalEnv.userData;
    if (originalEnv.invocations === undefined) {
      delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    } else {
      process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = originalEnv.invocations;
    }
    if (originalEnv.sqliteNamespaces === undefined) {
      delete process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
    } else {
      process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = originalEnv.sqliteNamespaces;
    }
    await fsPromises.rm(tempRoot, { recursive: true, force: true });
  });

  it('releases generation A, admits queued P0 once, resumes once, and verifies stop teardown', async () => {
    const { FileStorageManager } = await import('../core/file-storage-manager');
    const lifecycle = await import('./chat-orchestrator-service');
    const { AutomaticProviderAdmissionController } = await import('./automatic-provider-admission');
    const launchClaims = await import('../provider/provider-session-launch-claim');

    const storage = new FileStorageManager();
    const namespace = 'provider-lifecycle-harness';
    const sessionId = 'task-3c952f09-9c15-4640-871f-7e35faa5ddbe-d077a04a-815d-4a94-a041-afa4d3b84148';
    const sessionPath = path.join(tempRoot, 'agents', 'root-agent', 'sessions', sessionId);
    await fsPromises.mkdir(sessionPath, { recursive: true });
    await fsPromises.writeFile(
      path.join(sessionPath, 'config.json'),
      JSON.stringify({ sessionId, provider: 'codex', generation: 'A' })
    );
    await fsPromises.writeFile(
      path.join(sessionPath, 'todos.json'),
      JSON.stringify({ items: [{ id: 'canary', status: 'pending' }] })
    );
    await storage.put(namespace, 'p0-queue', {
      sessionId: 'queued-p0-probe',
      priority: 'P0',
      status: 'queued',
      admissionCount: 0,
    });
    expect(fs.existsSync(path.join(tempRoot, 'storage-v2.sqlite'))).toBe(true);

    const taskWrapperSessionId = `${sessionId}-task-wrapper`;
    lifecycle.registerProviderInvocation('task-wrapper-owner', {
      agentId: 'root-agent',
      sessionId: taskWrapperSessionId,
      sessionPath,
      startTime: Date.now(),
      lastActivity: Date.now(),
      provider: 'task',
      status: 'active',
    });
    expect(lifecycle.hasLiveInvocationForSession(taskWrapperSessionId)).toBe(true);
    expect(lifecycle.hasProviderInvocationOwnerForSession(taskWrapperSessionId)).toBe(false);

    const generationA = await spawnProviderTree();
    spawnedPids.add(generationA.rootPid);
    spawnedPids.add(generationA.childPid);
    lifecycle.registerProviderInvocation('generation-a-provider', {
      agentId: 'root-agent',
      sessionId,
      sessionPath,
      startTime: Date.now(),
      lastActivity: Date.now(),
      pid: generationA.rootPid,
      provider: 'codex',
      codexSessionId: 'native-resume-thread',
      status: 'active',
    });
    expect(lifecycle.hasProviderInvocationOwnerForSession(sessionId)).toBe(true);

    await storage.put(namespace, 'generation', {
      active: 'B',
      promotedFrom: 'A',
      observedLeaseOwnerPid: generationA.rootPid,
    });

    const admission = new AutomaticProviderAdmissionController();
    const activeAtCapacity = [
      { sessionIds: [sessionId] },
      { sessionIds: ['resident-2'] },
      { sessionIds: ['resident-3'] },
      { sessionIds: ['resident-4'] },
    ];
    expect(
      admission.reserve({
        reservationId: 'queued-p0',
        ownership: { sessionIds: ['queued-p0-probe'] },
        activeOwnerships: activeAtCapacity,
        maxConcurrent: 4,
      })
    ).toMatchObject({ accepted: false, reason: 'max_concurrency' });

    const release = await lifecycle.releaseProviderInvocationsForSession(sessionId, {
      reason: 'release_provider',
      gracefulTimeoutMs: 1_000,
      forceTimeoutMs: 1_000,
    });
    expect(release).toMatchObject({
      success: true,
      resumable: true,
      requestedInvocations: 1,
      releasedInvocations: 1,
      remainingPids: [],
    });
    await waitForExit(generationA.rootPid);
    await waitForExit(generationA.childPid);
    expect(lifecycle.hasProviderInvocationOwnerForSession(sessionId)).toBe(false);

    const leasePath = path.join(
      process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR!,
      'generation-a-provider.json'
    );
    expect(JSON.parse(await fsPromises.readFile(leasePath, 'utf8'))).toMatchObject({
      sessionId,
      status: 'released',
      codexSessionId: 'native-resume-thread',
      releaseReason: 'release_provider',
    });
    expect(
      (await fsPromises.readdir(process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR!)).some(name =>
        name.endsWith('.tmp')
      )
    ).toBe(false);

    const admitted = admission.reserve({
      reservationId: 'queued-p0',
      ownership: { sessionIds: ['queued-p0-probe'] },
      activeOwnerships: [],
      maxConcurrent: 4,
    });
    expect(admitted.accepted).toBe(true);
    expect(
      admission.reserve({
        reservationId: 'queued-p0-duplicate',
        ownership: { sessionIds: ['queued-p0-probe'] },
        activeOwnerships: [],
        maxConcurrent: 4,
      })
    ).toMatchObject({ accepted: false, reason: 'already_active' });
    await storage.put(namespace, 'p0-queue', {
      sessionId: 'queued-p0-probe',
      priority: 'P0',
      status: 'admitted',
      admissionCount: 1,
    });

    const resumeTree = await spawnProviderTree();
    spawnedPids.add(resumeTree.rootPid);
    spawnedPids.add(resumeTree.childPid);
    const firstClaim = launchClaims.claimProviderSessionLaunch(sessionId);
    expect(firstClaim).not.toBeNull();
    expect(launchClaims.claimProviderSessionLaunch(sessionId)).toBeNull();
    lifecycle.registerProviderInvocation('generation-b-resume', {
      agentId: 'root-agent',
      sessionId,
      sessionPath,
      startTime: Date.now(),
      lastActivity: Date.now(),
      pid: resumeTree.rootPid,
      provider: 'codex',
      codexSessionId: 'native-resume-thread',
      status: 'active',
    });
    expect(
      lifecycle
        .getResidentProviderInvocations()
        .filter(invocation => invocation.sessionId === sessionId)
    ).toHaveLength(1);
    expect(launchClaims.releaseProviderSessionLaunch(sessionId, firstClaim!)).toBe(true);

    const stopRelease = await lifecycle.releaseProviderInvocationsForSession(sessionId, {
      reason: 'stop_session',
      pausedByUser: true,
      gracefulTimeoutMs: 1_000,
      forceTimeoutMs: 1_000,
    });
    expect(stopRelease).toMatchObject({
      success: true,
      requestedInvocations: 1,
      releasedInvocations: 1,
      remainingPids: [],
    });
    await waitForExit(resumeTree.rootPid);
    await waitForExit(resumeTree.childPid);
    expect(JSON.parse(await fsPromises.readFile(
      path.join(process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR!, 'generation-b-resume.json'),
      'utf8'
    ))).toMatchObject({ status: 'released', pausedByUser: true, releaseReason: 'stop_session' });

    expect(await storage.get(namespace, 'p0-queue')).toMatchObject({
      status: 'admitted',
      admissionCount: 1,
    });
    expect(await storage.get(namespace, 'generation')).toMatchObject({
      active: 'B',
      promotedFrom: 'A',
    });
    await storage.dispose();
  });
});
