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
});
