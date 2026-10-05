/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import * as fs from 'node:fs';
import * as orphanReplacement from './orphan-provider-replacement';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { extractProviderProcessRootsForSession } from './provider-process-tree-service';
import { PathManager } from '../../utils/path-manager';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

type OrchestratorModule = typeof import('./chat-orchestrator-service');
let orchestrator: OrchestratorModule;

const TEST_STREAM_PREFIX = 'test-orchestrator-stream-';
const TEST_ACTIVE_INVOCATIONS_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), 'aglit-active-provider-invocations-')
);
process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = TEST_ACTIVE_INVOCATIONS_DIR;

const cleanupTestStreams = () => {
  if (!orchestrator) {
    return;
  }
  const active = orchestrator.getActiveProviderInvocations(true);
  for (const invocation of active) {
    if (invocation.streamId.startsWith(TEST_STREAM_PREFIX)) {
      orchestrator.unregisterProviderInvocation(invocation.streamId, { persist: false });
    }
  }
};

afterAll(() => {
  fs.rmSync(TEST_ACTIVE_INVOCATIONS_DIR, { recursive: true, force: true });
  delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
});

describe('chat-orchestrator resumePausedSession', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    cleanupTestStreams();
    jest.restoreAllMocks();
  });

  it('resumes paused sessions without using legacy stdin delivery', () => {
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}`;
    const sessionId = 'test-orchestrator-session';
    const stdinWrite = jest.fn();

    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
        status: 'stopped',
        pausedByUser: true,
        stdinWrite,
      },
      { persist: false }
    );

    const result = orchestrator.resumePausedSession(sessionId, 'continue with fixes');
    const entry = orchestrator.getProviderInvocationEntry(streamId);

    expect(result.resumed).toBe(true);
    expect(stdinWrite).not.toHaveBeenCalled();
    expect(entry?.status).toBe('active');
    expect(entry?.pausedByUser).toBe(false);
    expect(typeof entry?.lastUserMessageAt).toBe('number');
  });

  it('returns resumed=false when no paused session exists', () => {
    const result = orchestrator.resumePausedSession('missing-session', 'hello');
    expect(result.resumed).toBe(false);
  });

  it('marks awaiting_user_message sessions as stopped (not active)', () => {
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}-awaiting`;
    const sessionId = 'test-orchestrator-awaiting-session';

    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
        status: 'active',
      },
      { persist: false }
    );

    const paused = orchestrator.pauseSessionById(sessionId, { reason: 'awaiting_user_message' });
    const entry = orchestrator.getProviderInvocationEntry(streamId);

    expect(paused).toBe(true);
    expect(entry?.status).toBe('stopped');
    expect(entry?.pausedByUser).toBe(false);
    expect(orchestrator.isSessionActive(sessionId)).toBe(false);
  });

  it('reactivates an awaiting session when user-message visibility is restored', () => {
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}-awaiting-reactivate`;
    const sessionId = 'test-orchestrator-awaiting-reactivate-session';

    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
        status: 'active',
        hiddenUntilUserMessage: true,
        prewarm: true,
      },
      { persist: false }
    );

    expect(orchestrator.pauseSessionById(sessionId, { reason: 'awaiting_user_message' })).toBe(
      true
    );
    expect(orchestrator.isSessionActive(sessionId)).toBe(false);

    expect(orchestrator.setSessionHiddenUntilUserMessage(sessionId, false)).toBe(true);
    const entry = orchestrator.getProviderInvocationEntry(streamId);

    expect(entry?.status).toBe('active');
    expect(entry?.hiddenUntilUserMessage).toBe(false);
    expect(entry?.awaitingUserMessage).toBe(false);
    expect(entry?.prewarm).toBe(false);
    expect(orchestrator.isSessionActive(sessionId)).toBe(true);
  });
});

describe('chat-orchestrator persisted invocation refresh', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    cleanupTestStreams();
    jest.restoreAllMocks();
  });

  it('returns the last snapshot while a full directory refresh runs asynchronously', async () => {
    const state = (globalThis as any).__aglit_chat_orchestrator_hmr_state__;
    state.persistedInvocationRecordsCache = new Map();
    state.persistedInvocationRecordsCacheReady = false;
    state.persistedInvocationRecordsDirtyFiles = new Set();
    state.persistedInvocationRecordsFullRefreshNeeded = true;
    state.persistedInvocationRecordsRefreshPromise = undefined;

    let releaseDirectoryRead: (files: string[]) => void = () => {};
    const directoryRead = new Promise<string[]>(resolve => {
      releaseDirectoryRead = resolve;
    });
    jest.spyOn(fs.promises, 'readdir').mockReturnValue(directoryRead as never);
    const readFile = jest.spyOn(fs.promises, 'readFile').mockResolvedValue(
      JSON.stringify({
        streamId: 'persisted-async-stream',
        agentId: 'root-agent',
        sessionId: 'persisted-async-session',
        startTime: Date.now(),
        pid: process.pid,
        status: 'active',
        provider: 'codex',
      }) as never
    );

    expect(orchestrator.getResidentProviderInvocations()).toEqual([]);
    expect(readFile).not.toHaveBeenCalled();

    releaseDirectoryRead(['persisted-async-stream.json']);
    await state.persistedInvocationRecordsRefreshPromise;

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(orchestrator.getResidentProviderInvocations()).toEqual([
      expect.objectContaining({
        streamId: 'persisted-async-stream',
        sessionId: 'persisted-async-session',
        pid: process.pid,
      }),
    ]);
  });

  it('projects a live provider owned by a previous generation into active UI state', () => {
    const state = (globalThis as any).__aglit_chat_orchestrator_hmr_state__;
    const streamId = 'persisted-cross-generation-stream';
    const sessionId = 'persisted-cross-generation-session';
    state.persistedInvocationRecordsCache = new Map([
      [
        `${streamId}.json`,
        {
          streamId,
          agentId: 'aglit-agle-agent',
          sessionId,
          startTime: Date.now(),
          lastActivity: Date.now(),
          pid: 424_299,
          ownerProcessPid: 424_298,
          status: 'active',
          provider: 'codex',
        },
      ],
    ]);
    state.persistedInvocationRecordsCacheReady = true;
    state.persistedInvocationRecordsFullRefreshNeeded = false;
    state.persistedInvocationRecordsLastFullRefreshAt = Date.now();
    jest.spyOn(process, 'kill').mockImplementation(() => true as any);

    expect(orchestrator.getActiveProviderInvocations()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          streamId,
          sessionId,
          status: 'active',
          providerProcessAlive: true,
          hasPendingApproval: false,
        }),
      ])
    );

    state.persistedInvocationRecordsCache.delete(`${streamId}.json`);
  });

  it('keeps a provider active while a latency-bound tool is still executing', () => {
    const state = (globalThis as any).__aglit_chat_orchestrator_hmr_state__;
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}-slow-tool`;
    const sessionId = 'test-orchestrator-slow-tool-session';

    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now() - 60_000,
        lastActivity: Date.now() - 60_000,
        status: 'active',
        pid: 424_299,
      },
      { persist: false }
    );
    state.activeToolCounts.set(sessionId, 1);
    jest.spyOn(process, 'kill').mockImplementation(() => {
      const error = new Error('missing process') as NodeJS.ErrnoException;
      error.code = 'ESRCH';
      throw error;
    });

    expect(orchestrator.getActiveProviderInvocations(true)).toEqual(
      expect.arrayContaining([expect.objectContaining({ streamId, sessionId, status: 'active' })])
    );

    state.activeToolCounts.delete(sessionId);
    expect(orchestrator.getActiveProviderInvocations(true)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ streamId })])
    );
  });

  it.each(['local', 'previous-generation'])('reports a durably completed session as ended while its provider exits (%s)', ownership => {
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}-completed`;
    const sessionId = 'test-orchestrator-completed-session';
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-completed-session-'));
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ terminalReason: 'completed', terminalAt: Date.now() })
    );

    const state = (globalThis as any).__aglit_chat_orchestrator_hmr_state__;
    jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    if (ownership === 'previous-generation') {
      state.persistedInvocationRecordsCache = new Map([
        [
          `${streamId}.json`,
          {
            streamId,
            sessionId,
            sessionPath,
            agentId: 'root-agent',
            startTime: Date.now(),
            lastActivity: Date.now(),
            pid: 424_299,
            ownerProcessPid: 424_298,
            status: 'active',
            provider: 'codex',
          },
        ],
      ]);
      state.persistedInvocationRecordsCacheReady = true;
      state.persistedInvocationRecordsFullRefreshNeeded = false;
      state.persistedInvocationRecordsLastFullRefreshAt = Date.now();
    } else orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        sessionPath,
        startTime: Date.now(),
        status: 'active',
        pid: 424_299,
      },
      { persist: false }
    );

    expect(orchestrator.getActiveProviderInvocations(true)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ streamId, sessionId, status: 'ended', providerProcessAlive: false }),
      ])
    );

    orchestrator.unregisterProviderInvocation(streamId, { persist: false });
    state.persistedInvocationRecordsCache.delete(`${streamId}.json`);
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });
});

describe('chat-orchestrator duplicate provider ownership', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    cleanupTestStreams();
    jest.restoreAllMocks();
  });

  it('releases a persisted orphan before a startup placeholder overwrites its record', () => {
    jest.spyOn(orphanReplacement, 'isBoundOrphanGrokProcess').mockReturnValue(true);
    const streamId = `${TEST_STREAM_PREFIX}orphan-placeholder`;
    const file = path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`);
    fs.writeFileSync(file, JSON.stringify({
      streamId, agentId: 'root-agent', sessionId: 'orphan-chat', startTime: 1,
      provider: 'grok', pid: 700_001, ownerProcessPid: 700_002,
      grokSessionId: 'original-native-thread', status: 'active', hasPendingApproval: true,
    }));
    let released = false;
    const kill = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 'SIGTERM') released = true;
      if (pid === 700_001 && signal === 0 && released) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      if (pid === 700_002) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      return true as any;
    });
    orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent', sessionId: 'orphan-chat', startTime: Date.now(), provider: 'grok',
    });
    expect(kill).toHaveBeenCalledWith(-700_001, 'SIGTERM');
    expect(orchestrator.getProviderInvocationEntry(streamId)).toMatchObject({
      grokSessionId: 'original-native-thread', hasPendingApproval: true,
    });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).pid).toBeUndefined();
    orchestrator.unregisterProviderInvocation(streamId);
  });

  it('falls back to the exact orphan PID when a legacy process group is absent', () => {
    jest.spyOn(orphanReplacement, 'isBoundOrphanGrokProcess').mockReturnValue(true);
    const streamId = `${TEST_STREAM_PREFIX}orphan-no-group`;
    fs.writeFileSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`), JSON.stringify({
      streamId, agentId: 'root-agent', sessionId: 'legacy-orphan-chat', startTime: 1,
      provider: 'grok', pid: 700_003, ownerProcessPid: 700_004, status: 'active',
    }));
    let released = false;
    const kill = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === 700_003 && signal === 'SIGTERM') released = true;
      if (pid === 700_003 && signal === 0 && released) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      if (pid === 700_004 || (pid === -700_003 && signal === 'SIGTERM')) {
        throw Object.assign(new Error('absent'), { code: 'ESRCH' });
      }
      return true as any;
    });
    orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent', sessionId: 'legacy-orphan-chat', startTime: Date.now(), provider: 'grok',
    });
    expect(kill).toHaveBeenCalledWith(700_003, 'SIGTERM');
    orchestrator.unregisterProviderInvocation(streamId);
  });

  it('refuses an unverified or reused orphan PID without overwriting its owner record', () => {
    jest.spyOn(orphanReplacement, 'isBoundOrphanGrokProcess').mockReturnValue(false);
    const streamId = `${TEST_STREAM_PREFIX}orphan-reused`;
    const file = path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`);
    const old = { streamId, agentId: 'root-agent', sessionId: 'reused-chat', startTime: 1,
      provider: 'grok', pid: 700_005, ownerProcessPid: 700_006, status: 'active' };
    fs.writeFileSync(file, JSON.stringify(old));
    const kill = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === 700_006) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      return true as any;
    });
    expect(() => orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent', sessionId: 'reused-chat', startTime: Date.now(), provider: 'grok',
    })).toThrow('identity could not be verified');
    expect(kill.mock.calls.some(([, signal]) => signal === 'SIGTERM')).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(old);
  });

  it.each(['exiting', 'denied'])('preserves an orphan record while its process is %s', mode => {
    jest.spyOn(orphanReplacement, 'isBoundOrphanGrokProcess').mockReturnValue(true);
    const streamId = `${TEST_STREAM_PREFIX}orphan-${mode}`;
    const file = path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`);
    const old = { streamId, agentId: 'root-agent', sessionId: `${mode}-chat`, startTime: 1,
      provider: 'grok', pid: 700_007, ownerProcessPid: 700_008, status: 'active' };
    fs.writeFileSync(file, JSON.stringify(old));
    const kill = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === 700_008) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
      if (signal === 'SIGTERM' && mode === 'denied') throw Object.assign(new Error('denied'), { code: 'EPERM' });
      return true as any;
    });
    expect(() => orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent', sessionId: `${mode}-chat`, startTime: Date.now(), provider: 'grok',
    })).toThrow(mode === 'exiting' ? 'still exiting' : 'could not be released');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(old);
    if (mode === 'denied') expect(kill).not.toHaveBeenCalledWith(700_007, 'SIGTERM');
  });

  it('gracefully releases the displaced tree and preserves native Codex resume ownership', () => {
    const sessionId = `test-duplicate-session-${Date.now()}`;
    const oldStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-old`;
    const newStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-new`;
    const terminate = jest.fn();
    orchestrator.registerProviderInvocation(
      oldStreamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
        provider: 'codex',
        codexSessionId: 'native-codex-resume-id',
        terminate,
      },
      { persist: false }
    );

    orchestrator.registerProviderInvocation(
      newStreamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
        provider: 'codex',
      },
      { persist: false }
    );

    expect(terminate).toHaveBeenCalledWith('SIGTERM');
    expect(orchestrator.getProviderInvocationEntry(oldStreamId)).toBeUndefined();
    expect(orchestrator.getProviderInvocationEntry(newStreamId)?.codexSessionId).toBe(
      'native-codex-resume-id'
    );
  });
});

describe('chat-orchestrator resident provider ownership', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });
  afterEach(() => {
    cleanupTestStreams();
    for (const file of fs.readdirSync(TEST_ACTIVE_INVOCATIONS_DIR)) {
      fs.rmSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, file), { force: true });
    }
    jest.restoreAllMocks();
  });

  it('counts resident provider=task trees but ignores synthetic wrappers without pids', () => {
    jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    const residentStreamId = `${TEST_STREAM_PREFIX}resident-task`;
    const syntheticStreamId = `${TEST_STREAM_PREFIX}synthetic-task`;
    orchestrator.registerProviderInvocation(
      residentStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'resident-task-session',
        startTime: Date.now(),
        provider: 'task',
        pid: 424_242,
      },
      { persist: false }
    );
    orchestrator.registerProviderInvocation(
      syntheticStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'synthetic-task-session',
        startTime: Date.now(),
        provider: 'task',
      },
      { persist: false }
    );
    expect(orchestrator.getResidentProviderInvocations()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ streamId: residentStreamId, pid: 424_242 }),
      ])
    );
    expect(
      orchestrator
        .getResidentProviderInvocations()
        .some(item => item.streamId === syntheticStreamId)
    ).toBe(false);
  });

  it('serves repeated resident ownership checks from the persisted registry cache', () => {
    jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    const streamId = `${TEST_STREAM_PREFIX}cached-resident`;
    orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent',
      sessionId: 'cached-resident-session',
      startTime: Date.now(),
      provider: 'codex',
      pid: 424_243,
    });

    expect(orchestrator.getResidentProviderInvocations()).toEqual(
      expect.arrayContaining([expect.objectContaining({ streamId, pid: 424_243 })])
    );
    const mutableFs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const readdirSpy = jest.spyOn(mutableFs, 'readdirSync');
    const readFileSpy = jest.spyOn(mutableFs, 'readFileSync');

    for (let index = 0; index < 100; index += 1) {
      orchestrator.getResidentProviderInvocations();
    }

    expect(readdirSpy).not.toHaveBeenCalled();
    expect(readFileSpy).not.toHaveBeenCalled();
    orchestrator.unregisterProviderInvocation(streamId);
  });

  it('drops stale pid-less provider entries from the invocation registry', () => {
    const streamId = `${TEST_STREAM_PREFIX}stale-pidless-drain`;
    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId: 'stale-pidless-session',
        startTime: Date.now() - 10 * 60_000,
        lastActivity: Date.now() - 10 * 60_000,
        provider: 'codex',
        status: 'active',
      },
      { persist: false }
    );

    expect(
      orchestrator.getActiveProviderInvocations().some(item => item.streamId === streamId)
    ).toBe(false);
    expect(orchestrator.getProviderInvocationEntry(streamId)).toBeUndefined();
  });

  it('signals a missing-session orphan but preserves ownership until its process exits', () => {
    const streamId = `${TEST_STREAM_PREFIX}missing-session-path`;
    const sessionId = 'missing-session-path-session';
    const sessionPath = path.join(TEST_ACTIVE_INVOCATIONS_DIR, 'deleted-session');
    const pid = 424_245;
    let processAlive = true;
    const kill = jest.spyOn(process, 'kill').mockImplementation((_target, signal) => {
      if (signal === 0 && !processAlive) {
        const error = new Error('process exited') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      return true as any;
    });
    orchestrator.registerProviderInvocation(streamId, {
      agentId: 'root-agent',
      sessionId,
      sessionPath,
      startTime: Date.now(),
      provider: 'codex',
      pid,
      status: 'active',
    });

    expect(fs.existsSync(sessionPath)).toBe(false);
    const record = {
      streamId,
      agentId: 'root-agent',
      sessionId,
      sessionPath,
      startTime: Date.now(),
      provider: 'codex',
      pid,
      status: 'active' as const,
    };

    expect(orchestrator.cleanupMissingSessionProviderInvocation(record)).toBe(false);
    expect(kill).toHaveBeenCalledWith(process.platform === 'win32' ? pid : -pid, 'SIGTERM');
    expect(orchestrator.getProviderInvocationEntry(streamId)).toMatchObject({ status: 'active' });
    expect(
      orchestrator.getActiveProviderInvocations().some(item => item.streamId === streamId)
    ).toBe(true);
    expect(fs.existsSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`))).toBe(true);

    processAlive = false;
    expect(orchestrator.cleanupMissingSessionProviderInvocation(record)).toBe(true);
    expect(orchestrator.getProviderInvocationEntry(streamId)).toBeUndefined();
    expect(fs.existsSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`))).toBe(false);
  });

  it('records and clears an explicit natural provider yield', () => {
    const sessionId = 'natural-yield-session';
    orchestrator.emitEventToSession(sessionId, {
      type: 'session_provider_released',
      resumable: true,
    });
    expect(orchestrator.wasSessionNaturallyYielded(sessionId)).toBe(true);
    orchestrator.clearFinalizedFlag(sessionId);
    expect(orchestrator.wasSessionNaturallyYielded(sessionId)).toBe(false);
  });
  it('persists terminal state before gracefully stopping an old-generation provider=task group', () => {
    const streamId = `${TEST_STREAM_PREFIX}persisted-task`;
    const pid = 515_151;
    fs.writeFileSync(
      path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`),
      JSON.stringify({
        streamId,
        agentId: 'old-generation-agent',
        sessionId: 'persisted-task-session',
        startTime: Date.now(),
        pid,
        ownerProcessPid: 616_161,
        provider: 'task',
        status: 'active',
        codexSessionId: 'durable-codex-thread',
      })
    );
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true as any);
    expect(orchestrator.coldStopPersistedProviderInvocation(streamId)).toBe(true);
    const persisted = JSON.parse(
      fs.readFileSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`), 'utf8')
    );
    expect(persisted).toMatchObject({
      status: 'stopped',
      pausedByUser: true,
      codexSessionId: 'durable-codex-thread',
    });
    expect(kill).toHaveBeenCalledWith(process.platform === 'win32' ? pid : -pid, 'SIGTERM');
  });

  it('durably stops a dead persisted provider so recovery cannot restart it', () => {
    const streamId = `${TEST_STREAM_PREFIX}dead-persisted-task`;
    fs.writeFileSync(
      path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`),
      JSON.stringify({
        streamId,
        agentId: 'old-generation-agent',
        sessionId: 'dead-persisted-task-session',
        startTime: Date.now(),
        pid: 515_152,
        ownerProcessPid: 616_162,
        provider: 'codex',
        status: 'active',
      })
    );
    const kill = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === 515_152 && signal === 0) {
        throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      }
      return true as any;
    });

    expect(orchestrator.coldStopPersistedProviderInvocation(streamId)).toBe(true);
    const persisted = JSON.parse(
      fs.readFileSync(path.join(TEST_ACTIVE_INVOCATIONS_DIR, `${streamId}.json`), 'utf8')
    );
    expect(persisted).toMatchObject({ status: 'stopped', pausedByUser: true });
    expect(kill).not.toHaveBeenCalledWith(
      process.platform === 'win32' ? 515_152 : -515_152,
      'SIGKILL'
    );
  });

  it('finds the provider process-group root from a session-scoped MCP descendant', () => {
    const sessionId = 'task-session-with-orphaned-tree';
    const output = [
      '93765 24572 24572 /Applications/Aglit AI.app/Contents/MacOS/Aglit AI',
      '44523 93765 44523 /runtime/node /node_modules/@openai/codex/bin/codex.js exec --json',
      '44524 44523 44523 /vendor/aarch64-apple-darwin/bin/codex exec --json',
      `44579 44524 44579 /runtime/node /standalone/mcp-stdio-server.js --agent-id aglit-agle-agent --session-id ${sessionId}`,
      '44671 44524 44671 /vendor/aarch64-apple-darwin/bin/codex-code-mode-host',
    ].join('\n');

    expect(extractProviderProcessRootsForSession(output, sessionId)).toEqual([
      expect.objectContaining({ pid: 44523, processGroupId: 44523 }),
    ]);
  });
});

describe('chat-orchestrator autoApprove cache', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    cleanupTestStreams();
    jest.restoreAllMocks();
  });

  it('persists autoApproveTools before session registration and applies it on register', () => {
    const sessionId = `test-auto-approve-${Date.now()}`;
    const streamId = `${TEST_STREAM_PREFIX}${Date.now()}-auto-approve`;

    expect(orchestrator.getSessionAutoApproveTools(sessionId)).toBeUndefined();
    expect(orchestrator.setSessionAutoApproveTools(sessionId, true)).toBe(false);
    expect(orchestrator.getSessionAutoApproveTools(sessionId)).toBe(true);

    orchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'root-agent',
        sessionId,
        startTime: Date.now(),
      },
      { persist: false }
    );

    const entry = orchestrator.getProviderInvocationEntry(streamId);
    expect(entry?.autoApproveTools).toBe(true);
    expect(orchestrator.setSessionAutoApproveTools(sessionId, false)).toBe(true);
    expect(orchestrator.getSessionAutoApproveTools(sessionId)).toBe(false);
  });
});

describe('chat-orchestrator invokeSession', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    delete process.env.SERVER_HOST;
    delete process.env.SERVER_PORT;
    delete process.env.PORT;
    jest.restoreAllMocks();
  });

  it('blocks a queued recovery dispatch after the session is durably stopped', async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-paused-recovery-'));
    const sessionId = 'durably-paused-recovery-session';
    const sessionPath = path.join(userDataPath, 'agents', 'root-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({ pausedByUser: true, pauseReason: 'user_stop' })
    );
    jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(userDataPath);
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);

    await expect(
      orchestrator.invokeSession({
        agentId: 'root-agent',
        sessionId,
        query: 'queued recovery',
        provider: 'codex',
        isRecoverySession: true,
      })
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('does not stop sub-invocations on p1_system respond_to_user tool_start alone', async () => {
    const encoder = new TextEncoder();
    let closeTimer: NodeJS.Timeout | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'tool_start',
              data: {
                toolName: 'p1_system',
                arguments: {
                  action: 'respond_to_user',
                },
              },
            })}\n\n`
          )
        );
        closeTimer = setTimeout(() => controller.close(), 250);
      },
      cancel() {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      },
    });

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const invocation = orchestrator.invokeSession({
      agentId: 'root-agent',
      sessionId: 'test-session',
      query: 'hello',
      provider: 'gemini',
      isSubInvocation: true,
    });

    const resolvedEarly = await Promise.race([
      invocation.then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 100)),
    ]);

    expect(resolvedEarly).toBe(false);
    await expect(invocation).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('acknowledges an accepted resume stream without waiting for provider completion', async () => {
    const encoder = new TextEncoder();
    let closeTimer: NodeJS.Timeout | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'message_added',
              message: { role: 'assistant', content: 'working' },
            })}\n\n`
          )
        );
        closeTimer = setTimeout(() => controller.close(), 250);
      },
      cancel() {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      },
    });

    jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      Promise.race([
        orchestrator.invokeSession({
          agentId: 'root-agent',
          sessionId: 'inactive-resume-session',
          query: 'continue',
          provider: 'codex',
          returnAfterStart: true,
        }),
        new Promise<boolean>((_, reject) =>
          setTimeout(() => reject(new Error('resume acknowledgement did not resolve')), 100)
        ),
      ])
    ).resolves.toBe(true);
  });

  it('does not treat a pre-launch start event as a successful resume when spawn is skipped', async () => {
    const encoder = new TextEncoder();
    let closeTimer: NodeJS.Timeout | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: 'start', sessionId: 'frozen-session' })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'session_focus',
              sessionId: 'frozen-session',
              requested: true,
              opened: false,
            })}\n\n`
          )
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'provider_invocation_in_progress',
              sessionId: 'frozen-session',
              status: 'running',
              reused: true,
            })}\n\n`
          )
        );
        closeTimer = setTimeout(() => controller.close(), 250);
      },
      cancel() {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      },
    });

    jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      orchestrator.invokeSession({
        agentId: 'aglit-agle-agent',
        sessionId: 'frozen-session',
        query: 'continue',
        provider: 'grok',
        returnAfterStart: true,
      })
    ).resolves.toBe(false);
  });

  it('stops sub-invocations on p1_system respond_to_user completion without waiting for session_stop', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'tool_complete',
              data: {
                toolName: 'p1_system',
                arguments: {
                  action: 'respond_to_user',
                },
              },
            })}\n\n`
          )
        );
      },
    });

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      Promise.race([
        orchestrator.invokeSession({
          agentId: 'root-agent',
          sessionId: 'test-session',
          query: 'hello',
          provider: 'gemini',
          isSubInvocation: true,
        }),
        new Promise<boolean>((_, reject) =>
          setTimeout(() => reject(new Error('invokeSession did not resolve')), 1500)
        ),
      ])
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns false when an accepted SSE invocation never emits a provider event', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      orchestrator.invokeSession({
        agentId: 'root-agent',
        sessionId: 'no-provider-event-session',
        query: 'hello',
        provider: 'codex',
      })
    ).resolves.toBe(false);
  });

  it('uses 127.0.0.1 for internal session invocation when SERVER_HOST is wildcard', async () => {
    process.env.SERVER_HOST = '0.0.0.0';
    process.env.SERVER_PORT = '49117';

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'session_stop' })}\n\n`));
        controller.close();
      },
    });

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      orchestrator.invokeSession({
        agentId: 'root-agent',
        sessionId: 'test-session',
        query: 'hello',
        provider: 'gemini',
      })
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49117/chats/root-agent/stream',
      expect.objectContaining({
        method: 'POST',
      })
    );
  });

  it('does not forward model-proxy tokens as user tokens for internal session invocation', async () => {
    process.env.SERVER_HOST = '0.0.0.0';
    process.env.SERVER_PORT = '49118';

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'session_stop' })}\n\n`));
        controller.close();
      },
    });

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      orchestrator.invokeSession({
        agentId: 'root-agent',
        sessionId: 'test-session',
        query: 'hello',
        provider: 'codex',
        requestScopedPublicApiToken: 'aglit_model_proxy_v1.payload.signature',
      })
    ).resolves.toBe(true);

    const headers = (fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.headers as
      | Record<string, string>
      | undefined;
    expect(headers?.['x-aglit-model-proxy-token']).toBe('aglit_model_proxy_v1.payload.signature');
    expect(headers).not.toHaveProperty('x-aglit-user-token');
  });

  it('uses the normalized internal server URL for hidden session invocation', async () => {
    process.env.SERVER_HOST = '::';
    process.env.PORT = '49222';

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'message_added',
              message: {
                role: 'assistant',
                content: 'hidden response',
              },
            })}\n\n`
          )
        );
        controller.close();
      },
    });

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    await expect(
      orchestrator.invokeSessionHidden({
        agentId: 'root-agent',
        sessionId: 'hidden-session',
        query: 'classify this',
        provider: 'gemini',
      })
    ).resolves.toEqual({
      success: true,
      response: 'hidden response',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49222/chats/root-agent/stream',
      expect.objectContaining({
        method: 'POST',
      })
    );
  });
});

describe('resolveProviderWorkingDirectoryForTest', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  it('falls back to the session workspace when a managed app executable directory is requested', () => {
    const sessionPath = path.join(os.tmpdir(), 'aglit-session-workspace');
    const appExecutableDir = '/Applications/Aglit AI.app/Contents/MacOS';

    expect(orchestrator.resolveProviderWorkingDirectoryForTest(appExecutableDir, sessionPath)).toBe(
      path.resolve(sessionPath)
    );
  });

  it('keeps normal project working directories', () => {
    const sessionPath = path.join(os.tmpdir(), 'aglit-session-workspace');
    const projectPath = path.join(os.tmpdir(), 'aglit-project');

    expect(orchestrator.resolveProviderWorkingDirectoryForTest(projectPath, sessionPath)).toBe(
      path.resolve(projectPath)
    );
  });
});

describe('ChatOrchestratorService terminal profile summary', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('prefers the session terminal profile and working directory over agent defaults', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-orchestrator-session-'));
    try {
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify(
          {
            workingDirectory: '/Users/allen/Projects/aglit-ai',
            profiles: {
              terminalProfileId: 'terminal-profile-no-sandbox',
            },
          },
          null,
          2
        )
      );

      const terminalProfileService = {
        getProfile: jest.fn().mockResolvedValue({
          id: 'terminal-profile-no-sandbox',
          settings: {
            securitySettings: {
              executionMode: 'unrestricted',
              allowedCommands: ['*'],
              allowedReadDirectories: ['*'],
              allowedWriteDirectories: ['*'],
              networkAccess: 'proxy',
            },
          },
        }),
      };

      const service = new orchestrator.ChatOrchestratorService(
        {} as never,
        terminalProfileService as never,
        {} as never
      ) as any;

      const summary = await service.buildTerminalProfileSummary(
        {
          id: 'aglit-agle-agent',
          name: 'Agle',
        },
        sessionPath
      );

      expect(terminalProfileService.getProfile).toHaveBeenCalledWith('terminal-profile-no-sandbox');
      expect(summary).toContain('- Working directory: /Users/allen/Projects/aglit-ai');
      expect(summary).toContain('- Read access: All locations');
      expect(summary).toContain('- Write access: All locations');
      expect(summary).toContain('- Allowed commands: All commands allowed');
      expect(summary).toContain(
        '- Network: Proxy via host networking (uses same VPN/proxy as host)'
      );
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('uses the immutable session security snapshot without waiting on the profile store', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-orchestrator-session-'));
    try {
      fs.writeFileSync(
        path.join(sessionPath, 'session-config.json'),
        JSON.stringify(
          {
            profiles: {
              terminalProfileId: 'terminal-profile-no-sandbox',
            },
            securitySnapshot: {
              terminalProfile: {
                allowedCommands: ['*'],
                allowedReadDirectories: ['*'],
                allowedWriteDirectories: ['*'],
              },
            },
          },
          null,
          2
        )
      );

      const terminalProfileService = {
        getProfile: jest.fn(() => new Promise(() => {})),
      };
      const service = new orchestrator.ChatOrchestratorService(
        {} as never,
        terminalProfileService as never,
        {} as never
      ) as any;

      const summary = await service.buildTerminalProfileSummary(
        {
          id: 'aglit-agle-agent',
          name: 'Agle',
        },
        sessionPath
      );

      expect(terminalProfileService.getProfile).not.toHaveBeenCalled();
      expect(summary).toContain('- Read access: All locations');
      expect(summary).toContain('- Write access: All locations');
      expect(summary).toContain('- Allowed commands: All commands allowed');
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});

describe('ChatOrchestratorService Codex provider args', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  it('toggles native Codex computer use from p1_desktop availability', () => {
    const service = new orchestrator.ChatOrchestratorService(
      {} as never,
      {} as never,
      {} as never
    ) as any;

    const enabledArgs = service.computeProviderArgs('codex', [], {
      codexComputerUseEnabled: true,
    });
    expect(enabledArgs).toContain('--config');
    expect(enabledArgs).toContain('features.computer_use=true');

    const disabledArgs = service.computeProviderArgs('codex', [], {
      codexComputerUseEnabled: false,
    });
    expect(disabledArgs).toContain('features.computer_use=false');
    expect(disabledArgs).not.toContain('features.computer_use=true');
  });

  it('disables native Codex search when the guarded rg binary is unavailable', () => {
    expect(
      orchestrator.canEnableCodexNativeSearchForTest({
        provider: 'codex',
        featureEnabled: true,
        workspacePath: '/workspace',
        hasSearchAccess: true,
        nativeSearchBinaryPath: null,
      })
    ).toBe(false);
    expect(
      orchestrator.canEnableCodexNativeSearchForTest({
        provider: 'codex',
        featureEnabled: true,
        workspacePath: '/workspace',
        hasSearchAccess: true,
        nativeSearchBinaryPath: '/usr/local/bin/rg',
      })
    ).toBe(true);
  });

  it('keeps background-task auto approval enabled when native search is available', () => {
    const service = new orchestrator.ChatOrchestratorService(
      {} as never,
      {} as never,
      {} as never
    ) as any;

    const autoApprovedArgs = service.computeProviderArgs('codex', [], {
      codexBypassApprovals: true,
      codexNativeSearchEnabled: true,
    });
    expect(autoApprovedArgs).toContain('--dangerously-bypass-approvals-and-sandbox');

    const userApprovedArgs = service.computeProviderArgs('codex', [], {
      codexBypassApprovals: false,
      codexNativeSearchEnabled: true,
    });
    expect(userApprovedArgs).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });
});

describe('provider output to mounted session subscribers', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });
  afterEach(cleanupTestStreams);

  it('delivers a resumed provider reply to an already mounted idle chat exactly once', () => {
    const sessionId = 'test-orchestrator-live-voice';
    const streamId = `${TEST_STREAM_PREFIX}live-voice`;
    const receive = jest.fn();
    const primary = jest.fn();
    orchestrator.addSessionEventSubscriber(sessionId, receive);
    try {
      orchestrator.registerProviderInvocation(streamId, {
        agentId: 'root-agent', sessionId, startTime: Date.now(), writeEvent: primary,
      }, { persist: false });
      const first = { type: 'message_added', message: { role: 'assistant', content: 'first reply' } };
      expect(orchestrator.broadcastToSubscribers(streamId, first)).toBe(true);
      expect(receive).toHaveBeenCalledWith(first);
      expect(primary).not.toHaveBeenCalled();

      // The same mounted SSE callback can also attach to the active stream.
      orchestrator.addSubscriber(streamId, receive);
      const second = { type: 'message_added', message: { role: 'assistant', content: 'second reply' } };
      orchestrator.broadcastToSubscribers(streamId, second);
      expect(receive).toHaveBeenCalledTimes(2);
      expect(receive).toHaveBeenLastCalledWith(second);
    } finally {
      orchestrator.removeSessionEventSubscriber(sessionId, receive);
    }
  });

  it('routes by the registered invocation and never by a payload claiming another session', () => {
    const streamId = `${TEST_STREAM_PREFIX}live-voice-scope`;
    const receive = jest.fn();
    orchestrator.addSessionEventSubscriber('test-orchestrator-other-session', receive);
    try {
      orchestrator.registerProviderInvocation(streamId, {
        agentId: 'root-agent', sessionId: 'test-orchestrator-owner-session', startTime: Date.now(),
      }, { persist: false });
      const claimed = { type: 'message_added', sessionId: 'test-orchestrator-other-session' };
      expect(orchestrator.broadcastToSubscribers(streamId, claimed)).toBe(false);
      expect(orchestrator.broadcastToSubscribers('missing-invocation', claimed)).toBe(false);
      expect(receive).not.toHaveBeenCalled();
    } finally {
      orchestrator.removeSessionEventSubscriber('test-orchestrator-other-session', receive);
    }
  });
});
