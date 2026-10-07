/// <reference types="jest" />
/** @jest-environment node */
/**
 * session-recovery.test.ts
 *
 * Integration tests for session recovery mechanism in ChatOrchestratorService.
 *
 * Tests verify:
 * 1. Session stays active during recovery (bug fix: unregister was happening before setImmediate)
 * 2. Recovery triggers when session exits without calling respond_to_user
 * 3. Session properly ends after max restart attempts
 */

// Import reflect-metadata for tsyringe DI (required before importing services)
import 'reflect-metadata';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

import {
  clearFinalizedFlag,
  clearUserCancelledFlag,
  getActiveProviderInvocations,
  getAndIncrementErrorRetryAttempts,
  getAndIncrementRestartAttempts,
  hasExplicitSessionFinishToolCall,
  isSessionActive,
  markSessionAsClarificationRequested,
  markSessionAsFinalized,
  markSessionAsUserCancelled,
  registerProviderInvocation,
  resolveCodexNativeSessionIdAtExit,
  setSessionPendingApproval,
  setProviderNativeSessionId,
  shouldRetryOnError,
  shouldRestartProviderExitForFinalization,
  shouldRestartForFinalization,
  skipScheduledRecoveryRestartIfFinalized,
  skipScheduledRecoveryRestartIfUserCancelled,
  markAglitProviderFailoverInProgress,
  isAglitProviderFailoverInProgress,
  clearAglitProviderFailoverInProgress,
  unregisterProviderInvocation,
  wasSessionFinalized,
  wasSessionUserCancelled,
} from './chat-orchestrator-service';
import { appendSessionTimelineEntry, ensureSessionTimeline } from './session-timeline-log';

describe('Session Recovery Mechanism', () => {
  const testSessionId = 'test-session-' + Date.now();
  const testStreamId = 'test-stream-' + Date.now();
  const activeInvocationPath = (streamId: string): string =>
    path.join(
      process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai'),
      'runtime',
      'active-provider-invocations',
      `${streamId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.json`
    );

  beforeEach(() => {
    // Clean up any lingering state
    clearFinalizedFlag(testSessionId);
    clearUserCancelledFlag(testSessionId);
    unregisterProviderInvocation(testStreamId, { persist: false });
  });

  afterEach(() => {
    // Clean up after each test
    clearFinalizedFlag(testSessionId);
    clearUserCancelledFlag(testSessionId);
    clearAglitProviderFailoverInProgress(testSessionId);
    unregisterProviderInvocation(testStreamId, { persist: false });
  });

  describe('Session Active State', () => {
    it('should report session as active when registered', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
        },
        { persist: false }
      );

      expect(isSessionActive(testSessionId)).toBe(true);
    });

    it('should report session as inactive after unregistration', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
        },
        { persist: false }
      );

      unregisterProviderInvocation(testStreamId, { persist: false });

      expect(isSessionActive(testSessionId)).toBe(false);
    });

    it('preserves pending approval state across provider replacement', () => {
      const replacementStreamId = `${testStreamId}-replacement`;
      const pausedAction = {
        id: 'approval-1',
        type: 'tool',
        status: 'pending',
        createdAt: new Date(),
        agentId: 'test-agent',
        sessionId: testSessionId,
        tool: {
          name: 'p1_terminal',
          presentation: {
            displayName: 'Terminal',
            actionLabel: 'Run command',
            resolvedToolId: 'p1_terminal',
          },
          arguments: {},
        },
      } as any;

      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(),
        },
        { persist: false }
      );
      setSessionPendingApproval(testSessionId, true, { pausedAction });

      registerProviderInvocation(
        replacementStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(),
          hasPendingApproval: false,
          pausedAction: null,
        },
        { persist: false }
      );

      const replacement = getActiveProviderInvocations().find(
        invocation => invocation.streamId === replacementStreamId
      );
      expect(replacement?.hasPendingApproval).toBe(true);
      expect(replacement?.pausedAction?.id).toBe(pausedAction.id);

      setSessionPendingApproval(testSessionId, false);
      unregisterProviderInvocation(replacementStreamId, { persist: false });
    });

    it('keeps a manual input waiter out of native approval state', () => {
      const pausedAction = {
        id: 'clarification-1',
        type: 'manual',
        status: 'pending',
        createdAt: new Date(),
        agentId: 'test-agent',
        sessionId: testSessionId,
        message: 'Which deployment scope?',
        manualActions: [],
      } as any;

      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(),
        },
        { persist: false }
      );
      setSessionPendingApproval(testSessionId, true, { pausedAction });

      const invocation = getActiveProviderInvocations().find(
        candidate => candidate.streamId === testStreamId
      );
      expect(invocation?.hasPendingApproval).toBe(false);
      expect(invocation?.awaitingUserMessage).toBe(true);
      expect(invocation?.pausedAction?.id).toBe(pausedAction.id);
    });
  });

  describe('Recovery Conditions', () => {
    it('should allow restart when session not finalized and under max attempts', () => {
      // Initially should allow restart (attempt count starts at 0)
      expect(shouldRestartForFinalization(testSessionId)).toBe(true);

      // Should still allow after first attempt
      getAndIncrementRestartAttempts(testSessionId); // attempt 1
      expect(shouldRestartForFinalization(testSessionId)).toBe(true);

      // Should still allow after second attempt
      getAndIncrementRestartAttempts(testSessionId); // attempt 2
      expect(shouldRestartForFinalization(testSessionId)).toBe(true);

      // Should NOT allow after third attempt (max is 3)
      getAndIncrementRestartAttempts(testSessionId); // attempt 3
      expect(shouldRestartForFinalization(testSessionId)).toBe(false);
    });

    it('does not let native-resume provider exits bypass the finalization recovery budget', () => {
      getAndIncrementRestartAttempts(testSessionId);
      getAndIncrementRestartAttempts(testSessionId);
      getAndIncrementRestartAttempts(testSessionId);

      expect(
        shouldRestartProviderExitForFinalization({
          sessionId: testSessionId,
          code: 0,
          isUnexpectedSigtermTermination: false,
          hasSafeHandoff: false,
          userCancelled: false,
          hasUnresolvedTodos: false,
        })
      ).toBe(false);
    });

    it('does not restart a clean provider yield merely because audit steps remain open', () => {
      expect(
        shouldRestartProviderExitForFinalization({
          sessionId: testSessionId,
          code: 0,
          isUnexpectedSigtermTermination: false,
          hasSafeHandoff: false,
          userCancelled: false,
          hasUnresolvedTodos: true,
        })
      ).toBe(false);
    });

    it('should keep unresolved todo sessions recovery-eligible for the longer todo budget', () => {
      expect(shouldRestartForFinalization(testSessionId, { hasUnresolvedTodos: true })).toBe(true);

      getAndIncrementRestartAttempts(testSessionId); // attempt 1
      getAndIncrementRestartAttempts(testSessionId); // attempt 2
      getAndIncrementRestartAttempts(testSessionId); // attempt 3

      expect(shouldRestartForFinalization(testSessionId)).toBe(false);
      expect(shouldRestartForFinalization(testSessionId, { hasUnresolvedTodos: true })).toBe(true);

      getAndIncrementRestartAttempts(testSessionId); // attempt 4
      expect(shouldRestartForFinalization(testSessionId, { hasUnresolvedTodos: true })).toBe(true);

      getAndIncrementRestartAttempts(testSessionId); // attempt 5
      expect(shouldRestartForFinalization(testSessionId, { hasUnresolvedTodos: true })).toBe(false);
    });

    it('should not restart if session was finalized', () => {
      markSessionAsFinalized(testSessionId);
      expect(wasSessionFinalized(testSessionId)).toBe(true);
    });

    it('should not restart if session was user-cancelled', () => {
      markSessionAsUserCancelled(testSessionId);
      expect(wasSessionUserCancelled(testSessionId)).toBe(true);
    });

    it('should allow only one retry after an error exit', () => {
      const errorSessionId = `${testSessionId}-error-once`;
      expect(shouldRetryOnError(errorSessionId)).toBe(true);
      getAndIncrementErrorRetryAttempts(errorSessionId); // attempt 1
      expect(shouldRetryOnError(errorSessionId)).toBe(false);
    });

    it('should reset error retry counter when session finalizes successfully', () => {
      const errorSessionId = `${testSessionId}-error-reset-finalized`;
      getAndIncrementErrorRetryAttempts(errorSessionId); // consume single retry
      expect(shouldRetryOnError(errorSessionId)).toBe(false);

      markSessionAsFinalized(errorSessionId);
      expect(shouldRetryOnError(errorSessionId)).toBe(true);

      clearFinalizedFlag(errorSessionId);
    });

    it('should reset error retry counter when clarification is requested', () => {
      const errorSessionId = `${testSessionId}-error-reset-clarification`;
      getAndIncrementErrorRetryAttempts(errorSessionId); // consume single retry
      expect(shouldRetryOnError(errorSessionId)).toBe(false);

      markSessionAsClarificationRequested(errorSessionId);
      expect(shouldRetryOnError(errorSessionId)).toBe(true);
    });
  });

  describe('Recovery Logic (simulated onExit)', () => {
    /**
     * This test simulates the onExit handler logic to verify:
     * 1. Session stays registered when shouldRestart is true
     * 2. Session is only unregistered right before startInvocation
     *
     * The bug was: unregister happened BEFORE checking shouldRestart,
     * so by the time setImmediate ran, session was already inactive.
     */
    it('should keep session active during recovery window', () => {
      // Register the session
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
          pid: 12345,
        },
        { persist: false }
      );

      // Simulate process exit (code 0, not finalized)
      const code = 0;
      const signal = null;

      // Check restart conditions BEFORE unregistering (this is the fix)
      const shouldRestart =
        code === 0 &&
        !wasSessionFinalized(testSessionId) &&
        !wasSessionUserCancelled(testSessionId) &&
        shouldRestartForFinalization(testSessionId);

      expect(shouldRestart).toBe(true);

      // Only unregister if NOT restarting
      if (!shouldRestart) {
        unregisterProviderInvocation(testStreamId, { persist: false });
      }

      // Session should still be active because we're about to restart
      expect(isSessionActive(testSessionId)).toBe(true);

      // Simulate the setImmediate callback (recovery)
      // In real code, this unregisters the OLD entry right before startInvocation
      unregisterProviderInvocation(testStreamId, { persist: false });

      // Now session is inactive (old entry removed)
      expect(isSessionActive(testSessionId)).toBe(false);

      // startInvocation would register a NEW entry here
      const newStreamId = 'test-stream-recovery-' + Date.now();
      registerProviderInvocation(
        newStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
          pid: 12346, // New PID
        },
        { persist: false }
      );

      // Session should be active again with new entry
      expect(isSessionActive(testSessionId)).toBe(true);

      // Clean up new entry
      unregisterProviderInvocation(newStreamId, { persist: false });
    });

    it('should unregister immediately when session was finalized', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
        },
        { persist: false }
      );

      // Mark as finalized (session called p1_system respond_to_user action)
      markSessionAsFinalized(testSessionId);

      // Simulate exit
      const code = 0;
      const shouldRestart =
        code === 0 &&
        !wasSessionFinalized(testSessionId) && // This will be false
        !wasSessionUserCancelled(testSessionId) &&
        shouldRestartForFinalization(testSessionId);

      expect(shouldRestart).toBe(false);

      // Should unregister immediately since not restarting
      if (!shouldRestart) {
        unregisterProviderInvocation(testStreamId, { persist: false });
      }

      expect(isSessionActive(testSessionId)).toBe(false);
    });

    it('should unregister immediately when user cancelled', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
        },
        { persist: false }
      );

      // Mark as user-cancelled
      markSessionAsUserCancelled(testSessionId);

      // Simulate exit
      const code = 0;
      const shouldRestart =
        code === 0 &&
        !wasSessionFinalized(testSessionId) &&
        !wasSessionUserCancelled(testSessionId) && // This will be false
        shouldRestartForFinalization(testSessionId);

      expect(shouldRestart).toBe(false);

      // Should unregister immediately
      if (!shouldRestart) {
        unregisterProviderInvocation(testStreamId, { persist: false });
      }

      expect(isSessionActive(testSessionId)).toBe(false);
    });

    it('should skip a scheduled recovery restart after a user stop arrives', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(),
        },
        { persist: false }
      );

      const shouldRestart =
        !wasSessionFinalized(testSessionId) &&
        !wasSessionUserCancelled(testSessionId) &&
        shouldRestartForFinalization(testSessionId);

      expect(shouldRestart).toBe(true);
      expect(isSessionActive(testSessionId)).toBe(true);

      markSessionAsUserCancelled(testSessionId);

      const onSkip = jest.fn(() => {
        unregisterProviderInvocation(testStreamId, { persist: false });
      });

      const skipped = skipScheduledRecoveryRestartIfUserCancelled(testSessionId, onSkip);

      expect(skipped).toBe(true);
      expect(onSkip).toHaveBeenCalledTimes(1);
      expect(isSessionActive(testSessionId)).toBe(false);
    });

    it('tracks Aglit provider failover so Codex native resume cannot steal the session', () => {
      expect(isAglitProviderFailoverInProgress(testSessionId)).toBe(false);
      markAglitProviderFailoverInProgress(testSessionId);
      expect(isAglitProviderFailoverInProgress(testSessionId)).toBe(true);
      clearAglitProviderFailoverInProgress(testSessionId);
      expect(isAglitProviderFailoverInProgress(testSessionId)).toBe(false);
    });

    it('should skip a scheduled recovery restart after provider-exit promotion finalizes', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(),
        },
        { persist: false }
      );

      markSessionAsFinalized(testSessionId);
      const onSkip = jest.fn(() => {
        unregisterProviderInvocation(testStreamId, { persist: false });
      });

      expect(skipScheduledRecoveryRestartIfFinalized(testSessionId, onSkip)).toBe(true);
      expect(onSkip).toHaveBeenCalledTimes(1);
      expect(isSessionActive(testSessionId)).toBe(false);
    });

    it('recognizes a durable provider-exit promoted assistant reply after restart', () => {
      const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-exit-finalized-'));
      ensureSessionTimeline(sessionPath);
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'The completed result.',
        timestamp: new Date().toISOString(),
        metadata: { providerExitAutoFinalized: true, messageType: 'message' },
      } as any);

      try {
        expect(hasExplicitSessionFinishToolCall(sessionPath)).toBe(true);
      } finally {
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    });

    it('should unregister immediately after max restart attempts', () => {
      registerProviderInvocation(
        testStreamId,
        {
          sessionId: testSessionId,
          agentId: 'test-agent',
          provider: 'mock',
          status: 'active',
          startTime: Date.now(), // startedAt was: 0,
        },
        { persist: false }
      );

      // Exhaust restart attempts
      getAndIncrementRestartAttempts(testSessionId); // 1
      getAndIncrementRestartAttempts(testSessionId); // 2
      getAndIncrementRestartAttempts(testSessionId); // 3

      // Simulate exit - should NOT restart anymore
      const code = 0;
      const shouldRestart =
        code === 0 &&
        !wasSessionFinalized(testSessionId) &&
        !wasSessionUserCancelled(testSessionId) &&
        shouldRestartForFinalization(testSessionId); // This will be false

      expect(shouldRestart).toBe(false);

      // Should unregister immediately
      if (!shouldRestart) {
        unregisterProviderInvocation(testStreamId, { persist: false });
      }

      expect(isSessionActive(testSessionId)).toBe(false);
    });
  });

  describe('Codex native recovery state', () => {
    it('recovers the native thread from the provider log when registration lost the start event', () => {
      const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-exit-thread-race-'));
      try {
        fs.writeFileSync(
          path.join(sessionPath, 'codex-cli.log'),
          [
            '{"type":"thread.started","thread_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}',
            '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":2}}',
            '',
          ].join('\n'),
          'utf8'
        );

        expect(
          resolveCodexNativeSessionIdAtExit({
            provider: 'codex',
            sessionPath,
          })
        ).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
      } finally {
        fs.rmSync(sessionPath, { recursive: true, force: true });
      }
    });

    it('stores the Codex native session id on the existing persisted invocation record', () => {
      const streamId = `test-codex-native-${Date.now()}`;
      const sessionId = `test-codex-session-${Date.now()}`;
      const sessionPath = path.join(os.tmpdir(), sessionId);
      const recordPath = activeInvocationPath(streamId);

      try {
        registerProviderInvocation(streamId, {
          agentId: 'root-agent',
          sessionId,
          sessionPath,
          startTime: Date.now(),
          status: 'active',
          provider: 'codex',
          model: 'gpt-5',
        });

        expect(
          setProviderNativeSessionId({
            sessionId,
            provider: 'codex',
            nativeSessionId: '11111111-2222-3333-4444-555555555555',
          })
        ).toBe(true);

        const persisted = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as Record<
          string,
          unknown
        >;
        expect(persisted.streamId).toBe(streamId);
        expect(persisted.sessionId).toBe(sessionId);
        expect(persisted.sessionPath).toBe(sessionPath);
        expect(persisted.provider).toBe('codex');
        expect(persisted.model).toBe('gpt-5');
        expect(persisted.codexSessionId).toBe('11111111-2222-3333-4444-555555555555');
        expect(persisted.ownerProcessPid).toBe(process.pid);
      } finally {
        unregisterProviderInvocation(streamId);
      }
      expect(fs.existsSync(recordPath)).toBe(false);
    });
  });
});
