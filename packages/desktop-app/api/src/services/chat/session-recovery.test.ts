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

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

import {
  clearFinalizedFlag,
  clearUserCancelledFlag,
  getAndIncrementErrorRetryAttempts,
  getAndIncrementRestartAttempts,
  isSessionActive,
  markSessionAsClarificationRequested,
  markSessionAsFinalized,
  markSessionAsUserCancelled,
  registerProviderInvocation,
  shouldRetryOnError,
  shouldRestartForFinalization,
  skipScheduledRecoveryRestartIfUserCancelled,
  unregisterProviderInvocation,
  wasSessionFinalized,
  wasSessionUserCancelled,
} from './chat-orchestrator-service';

describe('Session Recovery Mechanism', () => {
  const testSessionId = 'test-session-' + Date.now();
  const testStreamId = 'test-stream-' + Date.now();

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
});
