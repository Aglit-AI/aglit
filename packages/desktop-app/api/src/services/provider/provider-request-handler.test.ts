/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import * as crypto from 'node:crypto';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

jest.mock('../chat/chat-orchestrator-service', () => ({}));
jest.mock('../../routers/user-oauth-router', () => ({
  UserOAuthRouter: {
    getAccessTokenAndRefreshIfExpired: jest.fn().mockResolvedValue(null),
  },
}));

import {
  buildAglitExhaustedMessage,
  buildAglitFailoverThought,
  buildAglitFailoverThoughtMetadata,
  buildTaskWorkflowContextEnvironment,
  containsRecoveryScaffold,
  createLocalDevModelProxyAccessToken,
  getProviderProcessRetryLimit,
  getTransientProviderRetryDelayMs,
  getTransientProviderRetryDirective,
  handleSuccessfulAuditedReplyToolEvent,
  finalizeDurableTaskProviderFailure,
  isAglitNonRetriableProviderError,
  isMajorProviderOutageStatus,
  isSelectedModelAtCapacityError,
  readSessionProviderLockFromConversation,
  resolveAglitPublicModelProxyAccessToken,
  resolveNativeSearchWorkspacePathForTest,
  resolveHealthyLocalCodexSignedProxy,
  resolveOptionalProviderContextForTest,
  resolveWorkspaceRootForTest,
  resolveVisiblePendingFollowUp,
  shouldClearDurablePauseForInvocation,
  shouldHydrateOptionalProviderContextForTest,
  resolveLockedProviderTransport,
  resolveDurableAttachExpectedProviderPid,
  shouldAbortQuietProviderInvocation,
  shouldClearGrokSessionLock,
  shouldUseAglitModelProviderForAttempt,
} from './provider-request-handler';
import { PathManager } from '../../utils/path-manager';
import { appendSessionTimelineEntry } from '../chat/session-timeline-log';

describe('local Codex signed proxy routing', () => {
  it('accepts a healthy signer whose response takes 500 ms under load', async () => {
    jest.useFakeTimers();
    try {
      const delayedFetch = ((_url: unknown, options: RequestInit) =>
        new Promise((resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          setTimeout(() => resolve({ ok: true, json: async () => ({ ok: true }) }), 500);
        })) as unknown as typeof fetch;
      const result = resolveHealthyLocalCodexSignedProxy({ fetchImpl: delayedFetch });
      await jest.advanceTimersByTimeAsync(500);
      await expect(result).resolves.toBe('http://127.0.0.1:49281/backend-api/codex');
    } finally {
      jest.useRealTimers();
    }
  });

  it('requires the configured managed signer identity when dispatching an isolated dev task', async () => {
    const fetchFor = (deviceId: string, authMode = 'managed-device') => jest.fn(async () => ({
      ok: true, json: async () => ({ ok: true, authMode, deviceId }),
    })) as unknown as typeof fetch;
    await expect(resolveHealthyLocalCodexSignedProxy({ expectedDeviceId: 'dev-device', fetchImpl: fetchFor('dev-device') }))
      .resolves.toBe('http://127.0.0.1:49281/backend-api/codex');
    await expect(resolveHealthyLocalCodexSignedProxy({ expectedDeviceId: 'dev-device', fetchImpl: fetchFor('other-device') }))
      .resolves.toBeNull();
    await expect(resolveHealthyLocalCodexSignedProxy({ expectedDeviceId: 'dev-device', fetchImpl: fetchFor('dev-device', 'personal') }))
      .resolves.toBeNull();
  });

  it('uses the healthy local signer even while it reconnects its HTTP/2 upstream', async () => {
    const healthyFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, upstreamSessionConnected: true }),
    })) as unknown as typeof fetch;
    const disconnectedFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, upstreamSessionConnected: false }),
    })) as unknown as typeof fetch;
    const unhealthyFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: false, upstreamSessionConnected: false }),
    })) as unknown as typeof fetch;

    await expect(resolveHealthyLocalCodexSignedProxy({ fetchImpl: healthyFetch })).resolves.toBe(
      'http://127.0.0.1:49281/backend-api/codex'
    );
    await expect(
      resolveHealthyLocalCodexSignedProxy({ fetchImpl: disconnectedFetch })
    ).resolves.toBe('http://127.0.0.1:49281/backend-api/codex');
    await expect(
      resolveHealthyLocalCodexSignedProxy({ fetchImpl: unhealthyFetch })
    ).resolves.toBeNull();
  });
});

describe('concrete session provider lock', () => {
  it('skips the abstract Aglit router and locks the routed provider', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-session-lock-'));
    try {
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'Routing request',
        timestamp: new Date().toISOString(),
        metadata: { provider: 'aglit' },
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'Working',
        timestamp: new Date().toISOString(),
        metadata: { provider: 'codex', model: 'gpt-5.6-sol' },
      });

      expect(readSessionProviderLockFromConversation(sessionPath)).toBe('codex');
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('locks to the later Grok account after Codex quota failover', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-session-lock-grok-'));
    try {
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'hi',
        timestamp: new Date().toISOString(),
        metadata: { provider: 'codex', model: 'gpt-5.6-sol' },
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'Aglit hit a provider limit and is retrying with another provider.',
        timestamp: new Date().toISOString(),
        hidden: true,
        metadata: { provider: 'aglit', providerRetrying: true },
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'Working',
        timestamp: new Date().toISOString(),
        metadata: { provider: 'grok', model: 'grok-4.6' },
      });

      expect(readSessionProviderLockFromConversation(sessionPath)).toBe('grok');
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('does not keep a Grok lock across an unanswered follow-up', () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-session-lock-unanswered-'));
    try {
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content: 'Cached the dropdown.',
        timestamp: new Date().toISOString(),
        metadata: { provider: 'grok', model: 'grok-4.6' },
      });
      appendSessionTimelineEntry(sessionPath, {
        role: 'user',
        content: 'Now the dropdown is not updating at all?',
        timestamp: new Date().toISOString(),
      });

      expect(readSessionProviderLockFromConversation(sessionPath)).toBeUndefined();
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });
});

describe('resolveDurableAttachExpectedProviderPid', () => {
  it('claims an empty durable provider slot', () => {
    expect(
      resolveDurableAttachExpectedProviderPid({
        currentRunProviderPid: null,
        nextProviderPid: 12732,
        attachedProviderPidForThisInvocation: null,
      })
    ).toBeNull();
  });

  it('reattaches the same PID', () => {
    expect(
      resolveDurableAttachExpectedProviderPid({
        currentRunProviderPid: 12626,
        nextProviderPid: 12626,
        attachedProviderPidForThisInvocation: 12626,
      })
    ).toBe(12626);
  });

  it('lets same-request Aglit failover replace the PID this invocation already attached', () => {
    expect(
      resolveDurableAttachExpectedProviderPid({
        currentRunProviderPid: 12626,
        nextProviderPid: 12732,
        attachedProviderPidForThisInvocation: 12626,
      })
    ).toBe(12626);
  });

  it('does not steal a different live PID from another owner', () => {
    expect(
      resolveDurableAttachExpectedProviderPid({
        currentRunProviderPid: 18461,
        nextProviderPid: 12732,
        attachedProviderPidForThisInvocation: null,
      })
    ).toBeNull();
  });
});

describe('durable task provider failure finalization', () => {
  it('marks the owned durable run and persisted task run failed', async () => {
    const finishedAt = Date.now();
    const durableRun = {
      id: 'run-auth-failure',
      taskId: 'task-auth-failure',
      sessionId: 'session-auth-failure',
      ownerId: 'owner-auth-failure',
      state: 'running',
      startedAt: finishedAt - 1_000,
    } as any;
    const durableRuntime = {
      get: jest.fn().mockResolvedValue(durableRun),
      finish: jest.fn().mockResolvedValue({
        changed: true,
        run: { ...durableRun, state: 'failed', finishedAt },
      }),
    };
    const taskService = {
      getTaskRun: jest.fn().mockResolvedValue({
        id: durableRun.id,
        taskId: durableRun.taskId,
        status: 'running',
        startedAt: new Date(durableRun.startedAt).toISOString(),
      }),
      recordTaskRun: jest.fn().mockResolvedValue({}),
    };

    await expect(
      finalizeDurableTaskProviderFailure({
        identity: {
          taskId: durableRun.taskId,
          runId: durableRun.id,
          ownerId: durableRun.ownerId,
        },
        sessionId: durableRun.sessionId,
        failureMessage: '401 Unauthorized: Missing authentication',
        durableRuntime: durableRuntime as any,
        taskService: taskService as any,
      })
    ).resolves.toBe(true);

    expect(durableRuntime.finish).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: durableRun.id,
        ownerId: durableRun.ownerId,
        state: 'failed',
      })
    );
    expect(taskService.recordTaskRun).toHaveBeenCalledWith(
      durableRun.taskId,
      expect.objectContaining({
        id: durableRun.id,
        status: 'failed',
        chatSessionId: durableRun.sessionId,
        errorDetails: '401 Unauthorized: Missing authentication',
      })
    );
  });

  it('does not mutate a run owned by another invocation', async () => {
    const durableRuntime = {
      get: jest.fn().mockResolvedValue({
        id: 'run-other-owner',
        taskId: 'task-other-owner',
        sessionId: 'session-other-owner',
        ownerId: 'new-owner',
        state: 'running',
      }),
      finish: jest.fn(),
    };
    const taskService = {
      getTaskRun: jest.fn(),
      recordTaskRun: jest.fn(),
    };

    await expect(
      finalizeDurableTaskProviderFailure({
        identity: {
          taskId: 'task-other-owner',
          runId: 'run-other-owner',
          ownerId: 'stale-owner',
        },
        sessionId: 'session-other-owner',
        failureMessage: 'provider failed',
        durableRuntime: durableRuntime as any,
        taskService: taskService as any,
      })
    ).resolves.toBe(false);

    expect(durableRuntime.finish).not.toHaveBeenCalled();
    expect(taskService.recordTaskRun).not.toHaveBeenCalled();
  });
});

describe('major provider outage classification', () => {
  it('allows failover only for gateway/service outages', () => {
    expect(isMajorProviderOutageStatus(502)).toBe(true);
    expect(isMajorProviderOutageStatus(503)).toBe(true);
    expect(isMajorProviderOutageStatus(504)).toBe(true);
    expect(isMajorProviderOutageStatus(429)).toBe(false);
    expect(isMajorProviderOutageStatus(403)).toBe(false);
    expect(isMajorProviderOutageStatus(null)).toBe(false);
  });
});

describe('shouldClearGrokSessionLock', () => {
  it('clears a Grok lock only when that attempt produced no output', () => {
    expect(
      shouldClearGrokSessionLock({
        provider: 'grok',
        assistantOutputObserved: false,
      })
    ).toBe(true);
    expect(
      shouldClearGrokSessionLock({
        provider: 'grok',
        assistantOutputObserved: true,
      })
    ).toBe(false);
    expect(
      shouldClearGrokSessionLock({
        provider: 'codex',
        assistantOutputObserved: false,
      })
    ).toBe(false);
  });
});

describe('shouldAbortQuietProviderInvocation', () => {
  it('aborts a quiet Grok turn with no tools so routing can fail over', () => {
    expect(
      shouldAbortQuietProviderInvocation({
        provider: 'grok',
        assistantOutputObserved: false,
        activeToolCount: 0,
        hasUnresolvedTodos: true,
      })
    ).toBe(true);
    expect(
      shouldAbortQuietProviderInvocation({
        provider: 'grok',
        assistantOutputObserved: false,
        activeToolCount: 1,
      })
    ).toBe(false);
    expect(
      shouldAbortQuietProviderInvocation({
        provider: 'grok',
        assistantOutputObserved: true,
        activeToolCount: 0,
      })
    ).toBe(false);
    expect(
      shouldAbortQuietProviderInvocation({
        provider: 'codex',
        assistantOutputObserved: false,
        activeToolCount: 0,
      })
    ).toBe(false);
  });
});

describe('task workflow context environment', () => {
  it('builds invocation-scoped task identity without inheriting another run', () => {
    const environment = buildTaskWorkflowContextEnvironment({
      taskId: 'task-1',
      runId: 'run-1',
      sessionId: 'session-1',
    });

    expect(JSON.parse(environment.AGLIT_WORKFLOW_CONTEXT)).toEqual({
      taskId: 'task-1',
      runId: 'run-1',
      sessionId: 'session-1',
    });
    expect(buildTaskWorkflowContextEnvironment({ sessionId: 'ordinary-chat' })).toEqual({});
  });
});

describe('audited reply tool boundary', () => {
  it('finalizes the stream without terminating Codex after respond_to_user succeeds', () => {
    const emit = jest.fn();
    const markObserved = jest.fn();

    const handled = handleSuccessfulAuditedReplyToolEvent(
      {
        type: 'tool_complete',
        toolName: 'p1_system',
        arguments: {
          action: 'respond_to_user',
          finalMessage: 'The completed reply is visible in full.',
          summary: 'Completed the requested repair.',
          followUpSuggestions: ['Review the focused coverage'],
          attachments: [{ name: 'proof.png', path: '/tmp/proof.png' }],
          bugs: [{ name: 'Recovered reply', description: 'No truncation remains.' }],
        },
        isError: false,
      },
      {
        sessionId: 'reply-session',
        agentId: 'root-agent',
        emit,
        markObserved,
      }
    );

    expect(handled).toBe(true);
    expect(markObserved).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'session_finalized',
        sessionId: 'reply-session',
        auditedHandoff: true,
        finalMessage: 'The completed reply is visible in full.',
        summary: 'Completed the requested repair.',
        followUpSuggestions: ['Review the focused coverage'],
        attachments: [{ name: 'proof.png', path: '/tmp/proof.png' }],
        bugs: [{ name: 'Recovered reply', description: 'No truncation remains.' }],
      })
    );
  });

  it('keeps the stream active when respond_to_user fails', () => {
    const emit = jest.fn();
    const markObserved = jest.fn();

    const handled = handleSuccessfulAuditedReplyToolEvent(
      {
        type: 'tool_complete',
        toolName: 'p1_system',
        arguments: { action: 'respond_to_user' },
        isError: true,
      },
      {
        sessionId: 'reply-session',
        agentId: 'root-agent',
        emit,
        markObserved,
      }
    );

    expect(handled).toBe(false);
    expect(markObserved).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('resolveOptionalProviderContextForTest', () => {
  it('fails open with bounded latency when nonessential prompt context stalls', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stalled = new Promise<string[]>(() => undefined);

    const startedAt = Date.now();
    await expect(
      resolveOptionalProviderContextForTest('open_apps', stalled, [], 10)
    ).resolves.toEqual([]);

    expect(Date.now() - startedAt).toBeLessThan(250);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("'open_apps' exceeded 10ms"));
    warn.mockRestore();
  });

  it('returns completed context without waiting for the timeout', async () => {
    await expect(
      resolveOptionalProviderContextForTest('session_todos', Promise.resolve(['todo']), [], 100)
    ).resolves.toEqual(['todo']);
  });
});

describe('shouldHydrateOptionalProviderContextForTest', () => {
  it('skips nonessential prompt enrichment for task-backed invocations', () => {
    expect(shouldHydrateOptionalProviderContextForTest('task-123')).toBe(false);
    expect(shouldHydrateOptionalProviderContextForTest(undefined)).toBe(true);
  });
});

describe('resolveWorkspaceRootForTest', () => {
  it('rejects a packaged app executable directory as a native search workspace', () => {
    const originalCwd = process.cwd();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-workspace-root-'));
    const appExecutableDirectory = path.join(tempRoot, 'Aglit AI.app', 'Contents', 'MacOS');
    fs.mkdirSync(appExecutableDirectory, { recursive: true });
    jest.spyOn(PathManager, 'findWorkspaceRoot').mockReturnValue(appExecutableDirectory);
    const previousWorkspaceRoot = process.env.AGLIT_WORKSPACE_ROOT;
    delete process.env.AGLIT_WORKSPACE_ROOT;
    process.chdir(appExecutableDirectory);

    try {
      expect(resolveWorkspaceRootForTest(tempRoot)).toBeNull();
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tempRoot, { recursive: true, force: true });
      jest.restoreAllMocks();
      if (previousWorkspaceRoot === undefined) delete process.env.AGLIT_WORKSPACE_ROOT;
      else process.env.AGLIT_WORKSPACE_ROOT = previousWorkspaceRoot;
    }
  });

  it('discovers the checked-out Aglit monorepo outside a packaged app cwd', () => {
    const originalCwd = process.cwd();
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-project-discovery-'));
    const appExecutableDirectory = path.join(tempRoot, 'Aglit AI.app', 'Contents', 'MacOS');
    const projectDirectory = path.join(tempRoot, 'Projects', 'aglit-ai');
    fs.mkdirSync(appExecutableDirectory, { recursive: true });
    fs.mkdirSync(path.join(projectDirectory, 'packages'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDirectory, 'package.json'),
      JSON.stringify({ name: 'aglit-ai-monorepo', workspaces: ['packages/*'] })
    );
    jest.spyOn(PathManager, 'findWorkspaceRoot').mockReturnValue(appExecutableDirectory);
    const previousWorkspaceRoot = process.env.AGLIT_WORKSPACE_ROOT;
    delete process.env.AGLIT_WORKSPACE_ROOT;
    process.chdir(appExecutableDirectory);

    try {
      expect(resolveWorkspaceRootForTest(tempRoot)).toBe(fs.realpathSync(projectDirectory));
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tempRoot, { recursive: true, force: true });
      jest.restoreAllMocks();
      if (previousWorkspaceRoot === undefined) delete process.env.AGLIT_WORKSPACE_ROOT;
      else process.env.AGLIT_WORKSPACE_ROOT = previousWorkspaceRoot;
    }
  });
});

describe('resolveNativeSearchWorkspacePathForTest', () => {
  it('requires an explicit project and never falls back to the user home', () => {
    expect(resolveNativeSearchWorkspacePathForTest('/Users/admin/Projects/aglit-ai')).toBe(
      '/Users/admin/Projects/aglit-ai'
    );
    expect(resolveNativeSearchWorkspacePathForTest(undefined)).toBeNull();
  });
});

describe('containsRecoveryScaffold', () => {
  it('detects internal recovery prompts', () => {
    expect(
      containsRecoveryScaffold(
        'INTERNAL RECOVERY CONTEXT (do not mention this scaffold to the user):\n\nTASK TO COMPLETE:'
      )
    ).toBe(true);
  });

  it('does not flag ordinary user follow-ups', () => {
    expect(containsRecoveryScaffold('Can you send another test email and include the logs?')).toBe(
      false
    );
  });
});

describe('shouldClearDurablePauseForInvocation', () => {
  it('clears a durable stop for an explicit same-session follow-up', () => {
    expect(
      shouldClearDurablePauseForInvocation({
        isExplicitUserFollowUp: true,
        isSubInvocation: false,
      })
    ).toBe(true);
  });

  it('keeps the durable stop for automatic recovery and sub-invocations', () => {
    expect(
      shouldClearDurablePauseForInvocation({
        isExplicitUserFollowUp: false,
        isSubInvocation: false,
      })
    ).toBe(false);
    expect(
      shouldClearDurablePauseForInvocation({
        isExplicitUserFollowUp: true,
        isSubInvocation: true,
      })
    ).toBe(false);
  });
});

describe('resolveVisiblePendingFollowUp', () => {
  it('preserves a visible user request when the hidden pending payload contains recovery scaffold', () => {
    expect(
      resolveVisiblePendingFollowUp({
        message: 'INTERNAL RECOVERY CONTEXT\n\nTASK TO COMPLETE:\nContinue the recovered session.',
        displayMessage: 'Can you debug why my request was ignored here?',
      })
    ).toBe('Can you debug why my request was ignored here?');
  });

  it('drops scaffold-only pending payloads', () => {
    expect(
      resolveVisiblePendingFollowUp({
        message:
          'INTERNAL RECOVERY CONTEXT\n\nTASK TO COMPLETE:\nWhen responding to the user, do not mention recovery, retries, or internal scaffolding.',
      })
    ).toBeNull();
  });

  it('returns ordinary pending follow-ups unchanged', () => {
    expect(
      resolveVisiblePendingFollowUp({
        message: 'Please continue the validation and show the result.',
      })
    ).toBe('Please continue the validation and show the result.');
  });
});

describe('buildAglitFailoverThought', () => {
  it('keeps routed provider names out of visible failover thoughts', () => {
    expect(
      buildAglitFailoverThought({
        failedProvider: 'gemini',
        nextProvider: 'codex',
        providerEventType: 'provider_error',
      })
    ).toBe('Aglit hit a provider error and is retrying with another provider.');
  });

  it('uses a generic limit message for quota failovers', () => {
    expect(
      buildAglitFailoverThought({
        failedProvider: 'claude',
        nextProvider: 'gemini',
        providerEventType: 'provider_quota_exceeded',
      })
    ).toBe('Aglit hit a provider limit and is retrying with another provider.');
  });

  it('names the session that already started work when switching providers', () => {
    expect(
      buildAglitFailoverThought({
        failedProvider: 'codex',
        nextProvider: 'grok',
        providerEventType: 'provider_quota_exceeded',
        sessionId: '1fea2ca2-d742-49df-9e37-beb419df52ae',
      })
    ).toBe(
      'Aglit hit a provider limit and is retrying with another provider. Session 1fea2ca2-d742-49df-9e37-beb419df52ae already started this work.'
    );
  });
});

describe('buildAglitFailoverThoughtMetadata', () => {
  it('marks intermediate failovers as retries instead of provider errors', () => {
    expect(buildAglitFailoverThoughtMetadata('provider_error')).toEqual({
      provider: 'aglit',
      mode: 'one-shot',
      messageType: 'thought',
      isReasoning: true,
      providerRetrying: true,
      retryProviderEventType: 'provider_error',
    });
  });

  it('preserves the retry reason without surfacing an exhausted quota event', () => {
    expect(buildAglitFailoverThoughtMetadata('provider_quota_exceeded')).toEqual({
      provider: 'aglit',
      mode: 'one-shot',
      messageType: 'thought',
      isReasoning: true,
      providerRetrying: true,
      retryProviderEventType: 'provider_quota_exceeded',
    });
  });
});

describe('getTransientProviderRetryDirective', () => {
  it('classifies the selected-model capacity error as a retryable 429', () => {
    expect(
      getTransientProviderRetryDirective({
        providerEventType: 'provider_error',
        errorMessage: 'Selected model is at capacity. Please try a different model.',
        retryAttempt: 0,
        maxRetries: 1,
      })
    ).toEqual({
      shouldRetry: true,
      statusCode: 429,
      retryAfterMs: null,
    });
  });

  it('retries provider quota events as 429s within the retry budget', () => {
    expect(
      getTransientProviderRetryDirective({
        providerEventType: 'provider_quota_exceeded',
        retryAttempt: 0,
      })
    ).toEqual({
      shouldRetry: true,
      statusCode: 429,
      retryAfterMs: null,
    });
  });

  it('extracts retryable 5xx statuses and retry-after hints from provider details', () => {
    expect(
      getTransientProviderRetryDirective({
        providerEventType: 'provider_error',
        details: {
          status: 503,
          retryAfterSeconds: 2,
        },
        retryAttempt: 0,
      })
    ).toEqual({
      shouldRetry: true,
      statusCode: 503,
      retryAfterMs: 2000,
    });
  });

  it('does not retry after assistant output or after the retry budget is exhausted', () => {
    expect(
      getTransientProviderRetryDirective({
        providerEventType: 'provider_error',
        errorMessage: 'HTTP 502 Bad Gateway',
        retryAttempt: 1,
        maxRetries: 1,
      }).shouldRetry
    ).toBe(false);
    expect(
      getTransientProviderRetryDirective({
        providerEventType: 'provider_error',
        errorMessage: 'Too Many Requests',
        retryAttempt: 0,
        assistantOutputObserved: true,
      }).shouldRetry
    ).toBe(false);
  });
});

describe('getProviderProcessRetryLimit', () => {
  it('replays Codex three times when the selected model is temporarily at capacity', () => {
    expect(getProviderProcessRetryLimit('codex')).toBe(0);
    expect(
      getProviderProcessRetryLimit('codex', {
        details: {
          error: 'Selected model is at capacity. Please try a different model.',
        },
      })
    ).toBe(3);
    expect(getProviderProcessRetryLimit('claude')).toBe(2);
  });

  it('detects selected-model capacity errors in nested provider details', () => {
    expect(
      isSelectedModelAtCapacityError({
        details: {
          error: {
            message: 'Selected model is at capacity. Please try a different model.',
          },
        },
      })
    ).toBe(true);
  });
});

describe('getTransientProviderRetryDelayMs', () => {
  it('uses bounded exponential backoff with jitter for quota retries', () => {
    expect(
      [0, 1, 2].map(retryAttempt =>
        getTransientProviderRetryDelayMs({ retryAttempt, statusCode: 429, random: 0.5 })
      )
    ).toEqual([1_500, 3_000, 6_000]);
  });

  it('honors retry-after while keeping the delay bounded', () => {
    expect(
      getTransientProviderRetryDelayMs({ retryAttempt: 0, statusCode: 429, retryAfterMs: 30_000 })
    ).toBe(15_000);
  });
});

describe('shouldUseAglitModelProviderForAttempt', () => {
  const proxyEnv = {
    AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
    AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:9/api/models/v1',
  };
  const originalForce = process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;

  beforeEach(() => {
    delete process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
  });

  afterEach(() => {
    if (originalForce === undefined) {
      delete process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER;
    } else {
      process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = originalForce;
    }
  });

  it('uses proxy env by default for the active public-model-proxy candidate', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: true,
        currentRouteCandidate: {
          provider: 'codex',
          model: 'gpt-5.5',
          transport: 'public-model-proxy',
        },
      })
    ).toBe(true);
  });

  it('keeps Grok on public-model-proxy when that lock is persisted', () => {
    expect(resolveLockedProviderTransport('grok', 'public-model-proxy')).toBe('public-model-proxy');
    expect(resolveLockedProviderTransport('codex', 'public-model-proxy')).toBe(
      'public-model-proxy'
    );
    expect(resolveLockedProviderTransport('grok', 'local')).toBe('local');
  });

  it('uses the public model proxy for Grok when a proxy token is present', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'grok',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: true,
        currentRouteCandidate: {
          provider: 'grok',
          model: 'grok-4.6',
          transport: 'public-model-proxy',
        },
      })
    ).toBe(true);
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'grok',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: false,
      })
    ).toBe(true);
  });

  it('uses the device-signed local proxy for Grok without a public API token', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'grok',
        aglitModelProxyEnv: {
          AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:49281/backend-api/codex',
          AGLIT_PROXY_DUMMY_TOKEN: 'local-signed-proxy',
        },
        aglitRoutedAttempt: true,
        currentRouteCandidate: {
          provider: 'grok',
          model: 'grok-4.6',
          transport: 'public-model-proxy',
        },
      })
    ).toBe(true);
  });

  it('uses proxy env for the active public-model-proxy candidate when explicitly forced', () => {
    process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = '1';
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: true,
        currentRouteCandidate: {
          provider: 'codex',
          model: 'gpt-5.5',
          transport: 'public-model-proxy',
        },
      })
    ).toBe(true);
  });

  it('keeps Codex on the Aglit proxy even for a local-transport candidate', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: true,
        currentRouteCandidate: {
          provider: 'codex',
          model: 'gpt-5.5',
          transport: 'local',
        },
      })
    ).toBe(true);
  });

  it('uses the Aglit proxy for Codex whenever proxy env is present', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: false,
      })
    ).toBe(true);
  });

  it('uses model provider env for direct Codex recovery attempts when explicitly forced', () => {
    process.env.AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER = '1';
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: proxyEnv,
        aglitRoutedAttempt: false,
      })
    ).toBe(true);
  });

  it('does not use model provider env for direct Codex attempts without an explicit scoped token', () => {
    expect(
      shouldUseAglitModelProviderForAttempt({
        invocationProvider: 'codex',
        aglitModelProxyEnv: null,
        aglitRoutedAttempt: false,
      })
    ).toBe(false);
  });
});

describe('isAglitNonRetriableProviderError', () => {
  it('stops failover for Codex public-model-proxy model support errors', () => {
    expect(
      isAglitNonRetriableProviderError({
        detail: `{"detail":"The 'gpt-5.6' model is not supported when using Codex with a ChatGPT account."}`,
        currentRouteCandidate: {
          provider: 'codex',
          transport: 'public-model-proxy',
        },
      })
    ).toBe(true);
  });

  it('ignores the same message for non-proxy candidates', () => {
    expect(
      isAglitNonRetriableProviderError({
        detail: `{"detail":"The 'gpt-5.6' model is not supported when using Codex with a ChatGPT account."}`,
        currentRouteCandidate: {
          provider: 'codex',
          transport: 'local',
        },
      })
    ).toBe(false);
  });
});

describe('resolveAglitPublicModelProxyAccessToken', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('mints a local dev model proxy token when no request/env/oauth token exists', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = 'x'.repeat(64);
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_DEV_MODEL_PROXY_EMAIL;
    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    delete process.env.AGLIT_MANAGED_DEVICE;

    const storageManager = {
      get: jest.fn().mockResolvedValue({
        userSessions: {
          inactive: {
            user: {
              email: 'Allen@Aglit.AI',
              userId: 'user-123',
            },
            session: {
              isActive: false,
              lastActivity: '2026-05-31T00:00:00.000Z',
            },
          },
        },
      }),
    };

    const resolution = await resolveAglitPublicModelProxyAccessToken(storageManager as any, null);

    expect(resolution.source).toBe('local-dev-worker-identity');
    expect(resolution.token).toMatch(/^aglit_model_proxy_v1\./);
    expect(resolution.diagnostics).toMatchObject({
      hasRequestScopedToken: false,
      hasEnvToken: false,
      hasDesktopOAuthToken: false,
      hasLocalDevWorkerIdentityKey: true,
      localDevIdentitySource: 'stored-oauth-session',
      localDevIdentityEmailDomain: 'aglit.ai',
    });
  });

  it('rejects managed device signing material when desktop OAuth is unavailable', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = 'x'.repeat(64);
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = '7ff0961a4b103a28';
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;

    const storageManager = {
      get: jest.fn().mockResolvedValue({
        userSessions: {
          active: {
            user: {
              email: 'allen@aglit.ai',
              userId: 'user-123',
            },
            session: {
              isActive: true,
              lastActivity: '2026-05-31T00:00:00.000Z',
            },
          },
        },
      }),
    };

    const resolution = await resolveAglitPublicModelProxyAccessToken(storageManager as any, null);

    expect(storageManager.get).not.toHaveBeenCalled();
    expect(resolution.source).toBeNull();
    expect(resolution.token).toBeNull();
    expect(resolution.diagnostics).toMatchObject({
      hasRequestScopedToken: false,
      hasEnvToken: false,
      hasDesktopOAuthToken: false,
      managedDeviceId: '7ff0961a4b103a28',
    });
  });

  it('keeps local fallback available when no local dev signing material exists', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
    delete process.env.AGLIT_PUBLIC_API_ACCESS_TOKEN;
    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    delete process.env.AGLIT_MANAGED_DEVICE;

    const resolution = await resolveAglitPublicModelProxyAccessToken(
      { get: jest.fn().mockResolvedValue(null) } as any,
      null
    );

    expect(resolution).toMatchObject({
      token: null,
      source: null,
      diagnostics: {
        hasLocalDevWorkerIdentityKey: false,
      },
    });
    expect(resolution.diagnostics.unavailableReasons).toContain(
      'missing_local_dev_worker_identity_secret'
    );
  });
});

describe('createLocalDevModelProxyAccessToken', () => {
  it('creates tokens compatible with the public model proxy verifier format', () => {
    const secret = 'local-dev-secret-material-with-enough-length';
    const token = createLocalDevModelProxyAccessToken({
      secretMaterial: secret,
      email: 'Allen@Aglit.AI',
      userId: 'user-123',
    });

    expect(token).toMatch(/^aglit_model_proxy_v1\./);
    const [, encodedPayload, encodedSignature] = token!.split('.');
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));

    expect(encodedSignature).toBe(expectedSignature);
    expect(payload).toMatchObject({
      scope: 'model-proxy',
      email: 'allen@aglit.ai',
      userId: 'user-123',
    });
    expect(typeof payload.nonce).toBe('string');
  });
});

describe('buildAglitExhaustedMessage', () => {
  it('returns an aglit-level exhausted message for provider errors', () => {
    expect(buildAglitExhaustedMessage('provider_error')).toBe(
      'Aglit could not complete the request after trying all available routed providers.'
    );
  });

  it('returns an aglit-level exhausted message for quota exhaustion', () => {
    expect(buildAglitExhaustedMessage('provider_quota_exceeded')).toBe(
      'Aglit could not complete the request because every available routed provider hit quota or capacity limits.'
    );
  });
});
