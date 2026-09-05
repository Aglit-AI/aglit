/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

type OrchestratorModule = typeof import('./chat-orchestrator-service');
let orchestrator: OrchestratorModule;

const TEST_STREAM_PREFIX = 'test-orchestrator-shutdown-stream-';
const originalPreserveResourcesEnv = process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART;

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

describe('chat-orchestrator shutdown cleanup', () => {
  beforeAll(async () => {
    orchestrator = await import('./chat-orchestrator-service');
  });

  afterEach(() => {
    cleanupTestStreams();
    if (originalPreserveResourcesEnv === undefined) {
      delete process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART;
    } else {
      process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART = originalPreserveResourcesEnv;
    }
    const registry = (globalThis as any).__AGLIT_DESKTOP_RECORDINGS__;
    if (registry instanceof Map) {
      registry.clear();
    }
    jest.restoreAllMocks();
  });

  it('stops active recordings for each session before bulk provider termination', () => {
    const processKillSpy = jest.spyOn(process, 'kill').mockImplementation(() => true as any);

    const registry =
      ((globalThis as any).__AGLIT_DESKTOP_RECORDINGS__ as Map<string, unknown> | undefined) ??
      new Map<string, unknown>();
    registry.set('shutdown-session-a', { sessionId: 'shutdown-session-a', pid: 81001 });
    registry.set('shutdown-session-b', { sessionId: 'shutdown-session-b', pid: 81002 });
    (globalThis as any).__AGLIT_DESKTOP_RECORDINGS__ = registry;

    orchestrator.registerProviderInvocation(
      `${TEST_STREAM_PREFIX}${Date.now()}-a`,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-session-a',
        startTime: Date.now(),
      },
      { persist: false }
    );
    orchestrator.registerProviderInvocation(
      `${TEST_STREAM_PREFIX}${Date.now()}-b`,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-session-b',
        startTime: Date.now(),
      },
      { persist: false }
    );

    orchestrator.killAllProviderInvocations('SIGTERM');

    expect(processKillSpy).toHaveBeenCalledWith(81001, 'SIGINT');
    expect(processKillSpy).toHaveBeenCalledWith(81002, 'SIGINT');
  });

  it('preserves CLI provider invocations during env-enabled app shutdown', () => {
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART = '1';
    const codexKill = jest.fn();
    const geminiKill = jest.fn();
    const grokKill = jest.fn();
    const mockKill = jest.fn();
    const codexStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-codex`;
    const geminiStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-gemini`;
    const grokStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-grok`;
    const mockStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-mock`;

    orchestrator.registerProviderInvocation(
      codexStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-codex-session',
        startTime: Date.now(),
        provider: 'codex',
        process: { kill: codexKill },
        status: 'active',
      },
      { persist: false }
    );
    orchestrator.registerProviderInvocation(
      geminiStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-gemini-session',
        startTime: Date.now(),
        provider: 'gemini',
        process: { kill: geminiKill },
        status: 'active',
      },
      { persist: false }
    );
    orchestrator.registerProviderInvocation(
      grokStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-grok-session',
        startTime: Date.now(),
        provider: 'grok',
        process: { kill: grokKill },
        status: 'active',
      },
      { persist: false }
    );
    orchestrator.registerProviderInvocation(
      mockStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-mock-session',
        startTime: Date.now(),
        provider: 'mock',
        process: { kill: mockKill },
        status: 'active',
      },
      { persist: false }
    );

    orchestrator.killAllProviderInvocations('SIGTERM');

    expect(codexKill).not.toHaveBeenCalled();
    expect(geminiKill).not.toHaveBeenCalled();
    expect(grokKill).not.toHaveBeenCalled();
    expect(mockKill).toHaveBeenCalledWith('SIGTERM');
    expect(orchestrator.getProviderInvocationEntry(codexStreamId)?.status).toBe('active');
    expect(orchestrator.getProviderInvocationEntry(geminiStreamId)?.status).toBe('active');
    expect(orchestrator.getProviderInvocationEntry(grokStreamId)?.status).toBe('active');
    expect(orchestrator.getProviderInvocationEntry(mockStreamId)?.status).toBe('stopped');
  });

  it('kills preserved provider invocations when explicitly included', () => {
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART = '1';
    const geminiKill = jest.fn();
    const geminiStreamId = `${TEST_STREAM_PREFIX}${Date.now()}-gemini-include`;

    orchestrator.registerProviderInvocation(
      geminiStreamId,
      {
        agentId: 'root-agent',
        sessionId: 'shutdown-gemini-include-session',
        startTime: Date.now(),
        provider: 'gemini',
        process: { kill: geminiKill },
        status: 'active',
      },
      { persist: false }
    );

    orchestrator.killAllProviderInvocations('SIGKILL', { includePreservedProviders: true });

    expect(geminiKill).toHaveBeenCalledWith('SIGKILL');
    expect(orchestrator.getProviderInvocationEntry(geminiStreamId)?.status).toBe('stopped');
  });
});
