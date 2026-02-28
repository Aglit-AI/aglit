/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

type OrchestratorModule = typeof import('./chat-orchestrator-service');
let orchestrator: OrchestratorModule;

const TEST_STREAM_PREFIX = 'test-orchestrator-stream-';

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
});

describe('chat-orchestrator invokeSession', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    jest.restoreAllMocks();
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
});
