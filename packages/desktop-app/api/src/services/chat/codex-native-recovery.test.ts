/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

import { appendSessionTimelineEntry } from './session-timeline-log';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

describe('Codex native stale invocation recovery', () => {
  let tempHome: string;
  let recordPath: string | null = null;

  beforeEach(() => {
    jest.resetModules();
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-recovery-'));
    process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR = path.join(
      tempHome,
      'active-provider-invocations'
    );
    process.env.AGLIT_USER_DATA_PATH = tempHome;
    process.env.SERVER_HOST = '127.0.0.1';
    process.env.SERVER_PORT = '49999';
    process.env.AGLIT_TEST_BYPASS_CURRENT_GENERATION_GUARD = '1';
    process.env.AGLIT_ENABLE_INACTIVE_CODEX_SESSION_DISCOVERY = '1';
  });

  const writeUserTimeline = (sessionPath: string, content = 'Please finish this task'): void => {
    appendSessionTimelineEntry(sessionPath, {
      role: 'user',
      content,
      timestamp: new Date().toISOString(),
    });
  };

  const writeFinishedTimeline = (sessionPath: string): void => {
    writeUserTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'tool',
      toolName: 'p1_system',
      arguments: { action: 'respond_to_user' },
      content: JSON.stringify({ success: true, action: 'respond_to_user' }),
      timestamp: new Date().toISOString(),
    });
  };

  const writeProviderExitFinalizedTimeline = (sessionPath: string): void => {
    writeUserTimeline(sessionPath);
    appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content: 'The provider completed the requested work.',
      timestamp: new Date().toISOString(),
      metadata: { providerExitAutoFinalized: true, messageType: 'message' },
    });
  };

  const createStartedStream = (): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"session_start"}\n\n'));
        controller.close();
      },
    });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR;
    delete process.env.AGLIT_USER_DATA_PATH;
    delete process.env.SERVER_HOST;
    delete process.env.SERVER_PORT;
    delete process.env.AGLIT_TEST_BYPASS_CURRENT_GENERATION_GUARD;
    delete process.env.AGLIT_ENABLE_INACTIVE_CODEX_SESSION_DISCOVERY;
    if (recordPath) {
      fs.rmSync(recordPath, { force: true });
      recordPath = null;
    }
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  it('selects the newest substantive native thread for durable recovery', async () => {
    const { selectLatestSubstantiveCodexThread } = await import('./chat-orchestrator-service');

    expect(
      selectLatestSubstantiveCodexThread([
        { id: 'old-thread', first_user_message: 'Implement the task', created_at: 1 },
        { id: 'recovery-shell', first_user_message: 'continue', created_at: 3 },
        {
          id: 'new-thread',
          first_user_message: 'Finish the persisted acceptance gates',
          created_at: 2,
        },
      ])
    ).toBe('new-thread');
  });

  it('restarts stale Codex records through the normal chat stream with native resume', async () => {
    const sessionPath = path.join(tempHome, 'agents', 'root-agent', 'sessions', 'session-1');
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-native-recovery-${Date.now()}`;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId: 'session-1',
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: '11111111-2222-3333-4444-555555555555',
        pid: 999_999_998,
        ownerProcessPid: 999_999_999,
        status: 'active',
      }),
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);
    const processKillMock = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        const error = new Error('missing process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      throw new Error(`unexpected process.kill(${String(pid)}, ${String(signal)})`);
    });

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/root-agent/stream');

    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-1');
    expect(body.query).toContain('Resume this same native Codex thread');
    expect(body.provider).toBe('codex');
    expect(body.codexResumeSessionId).toBe('11111111-2222-3333-4444-555555555555');
    expect(body.isRecoverySession).toBe(true);
    expect(processKillMock).not.toHaveBeenCalledWith(expect.anything(), 'SIGTERM');
  });

  it('preserves a live Codex process when its owner app process restarted', async () => {
    const sessionPath = path.join(tempHome, 'agents', 'root-agent', 'sessions', 'session-orphaned');
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-orphaned-owner-${Date.now()}`;
    const childPid = 999_999_101;
    const deadOwnerPid = 999_999_102;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId: 'session-orphaned',
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: '22222222-2222-3333-4444-555555555555',
        pid: childPid,
        ownerProcessPid: deadOwnerPid,
        status: 'active',
      }),
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);
    const processKillMock = jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        if (pid === childPid) {
          return true;
        }
        const error = new Error('missing process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      throw new Error(`unexpected process.kill(${String(pid)}, ${String(signal)})`);
    });

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(processKillMock).toHaveBeenCalledWith(childPid, 0);
    expect(processKillMock).toHaveBeenCalledWith(deadOwnerPid, 0);
    expect(processKillMock).not.toHaveBeenCalledWith(-childPid, 'SIGTERM');
    expect(fs.existsSync(recordPath)).toBe(true);
  });

  it('recovers recent inactive root sessions with unresolved todos and a Codex log thread id', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-orphan');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted work',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      [
        '{"type":"thread.started","thread_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"working"}}',
        '{"type":"thread.started","thread_id":"ffffffff-ffff-ffff-ffff-ffffffffffff"}',
        '{"type":"turn.started"}',
        '',
      ].join('\n'),
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/root-agent/stream');

    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-orphan');
    expect(body.provider).toBe('codex');
    expect(body.model).toBe('smart-auto');
    expect(body.query).toEqual(expect.stringContaining('Continue the pending user request'));
    expect(body.query).toEqual(expect.stringContaining('Finish the interrupted work'));
    expect(body.query).not.toBe('continue');
    expect(body.codexResumeSessionId).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(body.isRecoverySession).toBe(true);
  });

  it('recovers recent inactive sessions with unresolved todos even without a visible user timeline', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-orphan-todos-only');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted task',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      [
        '{"type":"thread.started","thread_id":"eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"working"}}',
        '',
      ].join('\n'),
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/root-agent/stream');

    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-orphan-todos-only');
    expect(body.provider).toBe('codex');
    expect(body.model).toBe('smart-auto');
    expect(body.query).toEqual(expect.stringContaining('Continue the pending user request'));
    expect(body.query).toEqual(expect.stringContaining('Finish the interrupted task'));
    expect(body.query).not.toBe('continue');
    expect(body.codexResumeSessionId).toBe('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    expect(body.isRecoverySession).toBe(true);
  });

  it('skips recent inactive unfinished sessions when the Codex log id is unavailable', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-orphan-no-native-id');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted work without native resume',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '[EXIT] Codex process exited before a native thread id was captured\n',
      'utf8'
    );

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not let malformed stale active records block unresolved todo recovery', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-stale-record-no-native-id');
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = 'session-stale-record-no-native-id';
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify(
        {
          streamId,
          agentId: 'root-agent',
          sessionId: 'session-stale-record-no-native-id',
          sessionPath,
          startTime: Date.now() - 30_000,
          provider: 'codex',
          model: 'smart-auto',
          ownerProcessPid: 999_999_999,
          status: 'active',
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish work hidden behind a malformed active record',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"cccccccc-dddd-eeee-ffff-000000000000"}\n',
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-stale-record-no-native-id');
    expect(body.codexResumeSessionId).toBe('cccccccc-dddd-eeee-ffff-000000000000');
    expect(fs.existsSync(recordPath)).toBe(false);
  });

  it('does not restart stale Codex records after an oversized native turn', async () => {
    const sessionPath = path.join(
      tempHome,
      'agents',
      'root-agent',
      'sessions',
      'session-huge-turn'
    );
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-huge-turn-${Date.now()}`;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId: 'session-huge-turn',
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: 'eeeeeeee-1111-2222-3333-444444444444',
        pid: 999_999_998,
        ownerProcessPid: 999_999_999,
        status: 'active',
      }),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      [
        '{"type":"thread.started","thread_id":"eeeeeeee-1111-2222-3333-444444444444"}',
        '[STDOUT] {"type":"turn.completed","usage":{"input_tokens":1000001,"cached_input_tokens":900000,"output_tokens":10,"reasoning_output_tokens":0}}',
        '',
      ].join('\n'),
      'utf8'
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch' as any)
      .mockRejectedValue(new Error('fetch should not be called'));
    jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        const error = new Error('missing process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      return true;
    });

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.existsSync(recordPath)).toBe(false);
  });

  it('blocks every automatic Codex recovery during the durable provider cooldown', async () => {
    const runtimeDir = path.join(tempHome, 'runtime');
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(
      path.join(runtimeDir, 'task-provider-limit-cooldown.json'),
      JSON.stringify({
        recordedAt: new Date().toISOString(),
        until: new Date(Date.now() + 30 * 60_000).toISOString(),
        runId: 'quota-run',
        taskId: 'quota-task',
        reason: 'provider_limit',
      }),
      'utf8'
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch' as any)
      .mockRejectedValue(new Error('fetch should not be called'));

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not restart stale Codex records after explicit p1_system respond_to_user', async () => {
    const sessionPath = path.join(
      tempHome,
      'agents',
      'root-agent',
      'sessions',
      'session-tool-finished'
    );
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-tool-finished-${Date.now()}`;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId: 'session-tool-finished',
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: 'dddddddd-1111-2222-3333-444444444444',
        pid: 999_999_998,
        ownerProcessPid: 999_999_999,
        status: 'active',
      }),
      'utf8'
    );
    writeFinishedTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"type":"thread.started","thread_id":"dddddddd-1111-2222-3333-444444444444"}\n',
      'utf8'
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch' as any)
      .mockRejectedValue(new Error('fetch should not be called'));
    jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        const error = new Error('missing process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      return true;
    });

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.existsSync(recordPath)).toBe(false);
  });

  it('does not recover inactive sessions after explicit p1_system respond_to_user', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-finished');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          agentId: 'root-agent',
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    writeFinishedTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"dddddddd-eeee-ffff-0000-111111111111"}\n',
      'utf8'
    );

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not recover inactive sessions after provider-exit auto-finalization', async () => {
    const sessionPath = path.join(tempHome, 'sessions', 'session-provider-finalized');
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId: 'root-agent',
        providerSettings: { chatModel: 'smart-auto' },
        updatedAt: new Date().toISOString(),
        hiddenUntilUserMessage: false,
        awaitingUserMessage: false,
      }),
      'utf8'
    );
    writeProviderExitFinalizedTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"eeeeeeee-ffff-0000-1111-222222222222"}\n',
      'utf8'
    );

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);
    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves inactive task sessions exclusively to durable task recovery', async () => {
    const sessionId = 'task-owned-inactive-session';
    const sessionPath = path.join(tempHome, 'agents', 'aglit-agle-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId: 'aglit-agle-agent',
        taskId: 'task-owned-by-durable-runtime',
        taskRunId: 'run-owned-by-durable-runtime',
        providerSettings: { chatModel: 'smart-auto' },
        updatedAt: new Date().toISOString(),
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify({
        items: [{ id: 'todo-1', status: 'pending', content: 'Finish durable task work' }],
      }),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"type":"thread.started","thread_id":"aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb"}\n',
      'utf8'
    );

    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);
    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');

    expect(await recoverStaleCodexProviderInvocations()).toEqual({
      attempted: 0,
      nativeStarted: 0,
      fallbackStarted: 0,
      failed: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recovers an interrupted tracked chat that has a task id but no durable run', async () => {
    const sessionId = 'tracked-chat-without-durable-run';
    const sessionPath = path.join(tempHome, 'agents', 'aglit-agle-agent', 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify({
        agentId: 'aglit-agle-agent',
        taskId: 'tracking-task-only',
        providerSettings: { chatModel: 'smart-auto' },
        updatedAt: new Date().toISOString(),
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify({
        items: [{ id: 'todo-1', status: 'pending', content: 'Finish tracked chat work' }],
      }),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"type":"thread.started","thread_id":"aaaaaaaa-2222-3333-4444-bbbbbbbbbbbb"}\n',
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');

    expect(await recoverStaleCodexProviderInvocations()).toEqual({
      attempted: 1,
      nativeStarted: 1,
      fallbackStarted: 0,
      failed: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe(sessionId);
    expect(body.codexResumeSessionId).toBe('aaaaaaaa-2222-3333-4444-bbbbbbbbbbbb');
  }, 30_000);

  it('does not restart stale Codex sessions when the provider auth token is expired', async () => {
    const sessionId = 'session-auth-expired';
    const sessionPath = path.join(tempHome, 'sessions', sessionId);
    const activeDir = process.env.AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR as string;
    const streamId = `test-codex-auth-expired-${Date.now()}`;
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.mkdirSync(activeDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      [
        'Provided authentication token is expired. Please try signing in again',
        'token_expired',
        '{"event":"thread.started","thread_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}',
      ].join('\n'),
      'utf8'
    );
    recordPath = path.join(activeDir, `${streamId}.json`);
    fs.writeFileSync(
      recordPath,
      JSON.stringify({
        streamId,
        agentId: 'root-agent',
        sessionId,
        sessionPath,
        startTime: Date.now() - 30_000,
        provider: 'codex',
        model: 'gpt-5',
        codexSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        pid: 999_999_998,
        ownerProcessPid: 999_999_999,
        status: 'active',
      }),
      'utf8'
    );
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any);
    jest.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        const error = new Error('missing process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      }
      return true;
    });

    const { hasRecentCodexAuthFailure, recoverStaleCodexProviderInvocations } =
      await import('./chat-orchestrator-service');
    expect(hasRecentCodexAuthFailure(sessionId)).toBe(true);

    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 0, nativeStarted: 0, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('recovers recent inactive agent-scoped sessions using the agent folder name', async () => {
    const sessionPath = path.join(
      tempHome,
      'agents',
      'folder-agent',
      'sessions',
      'session-agent-scoped'
    );
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: { chatModel: 'smart-auto' },
          updatedAt: new Date().toISOString(),
          hiddenUntilUserMessage: false,
          awaitingUserMessage: false,
        },
        null,
        2
      ),
      'utf8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'todo-list.json'),
      JSON.stringify(
        {
          items: [
            {
              id: 'todo-1',
              type: 'todo',
              status: 'pending',
              content: 'Finish the interrupted agent-scoped work',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    writeUserTimeline(sessionPath);
    fs.writeFileSync(
      path.join(sessionPath, 'codex-cli.log'),
      '{"event":"thread.started","thread_id":"bbbbbbbb-cccc-dddd-eeee-ffffffffffff"}\n',
      'utf8'
    );

    const stream = createStartedStream();
    const fetchMock = jest.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    const { recoverStaleCodexProviderInvocations } = await import('./chat-orchestrator-service');
    const result = await recoverStaleCodexProviderInvocations();

    expect(result).toEqual({ attempted: 1, nativeStarted: 1, fallbackStarted: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chats/folder-agent/stream');

    const body = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body)
    ) as Record<string, unknown>;
    expect(body.sessionId).toBe('session-agent-scoped');
    expect(body.provider).toBe('codex');
    expect(body.model).toBe('smart-auto');
    expect(body.query).toEqual(expect.stringContaining('Continue the pending user request'));
    expect(body.query).toEqual(expect.stringContaining('Finish the interrupted agent-scoped work'));
    expect(body.query).not.toBe('continue');
    expect(body.codexResumeSessionId).toBe('bbbbbbbb-cccc-dddd-eeee-ffffffffffff');
    expect(body.isRecoverySession).toBe(true);
  });
});
