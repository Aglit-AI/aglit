import {
  classifyProviderPolicyRejection,
  sanitizeProviderPolicyFailure,
} from './provider-policy-rejection';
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

describe('terminal provider policy rejection', () => {
  it.each([401, 403, 422, 429, 503])('rejects retry before processing HTTP %s', status => {
    const details = {
      status,
      error: 'This content was flagged for possible cybersecurity risk.',
      retryAfterMs: 10,
    };
    expect(
      getTransientProviderRetryDirective({ details, retryAttempt: 0, maxRetries: 10 })
    ).toEqual({
      shouldRetry: false,
      statusCode: null,
      retryAfterMs: null,
    });
    expect(isAglitNonRetriableProviderError({ detail: details.error })).toBe(true);
  });
  it('keeps only allowlisted rejection metadata and opaque correlation IDs', () => {
    const sanitized = sanitizeProviderPolicyFailure({
      error: {
        code: 'content_filter',
        message: 'raw-private-prompt Bearer secret-token',
        request_id: '12345678-1234-1234-1234-123456789abc',
        correlationId: 'Bearer secret-token',
      },
      details: {
        status: 503,
        token: 'secret-token',
        prompt: 'raw-private-prompt',
        nonRetryable: false,
      },
    });
    expect(sanitized?.details).toEqual({
      policyCategory: 'policy',
      nonRetryable: true,
      request_id: '12345678-1234-1234-1234-123456789abc',
    });
    expect(JSON.stringify(sanitized)).not.toContain('secret-token');
    expect(JSON.stringify(sanitized)).not.toContain('raw-private-prompt');
    expect(sanitizeProviderPolicyFailure(sanitized)).toEqual(sanitized);
  });
  it.each([
    'HTTP 403 forbidden',
    'HTTP 429 quota exceeded',
    'HTTP 503 upstream unavailable',
    'security policy proxy transport timeout',
    'not supported when using Codex with a ChatGPT account',
  ])('does not infer a policy refusal from %s', message => {
    expect(classifyProviderPolicyRejection({ error: message })).toBeNull();
  });
  it('does not inspect echoed prompts or unrelated metadata', () => {
    expect(
      classifyProviderPolicyRejection({
        status: 503,
        prompt: 'This content was flagged for possible cybersecurity risk.',
        metadata: { code: 'policy_violation' },
      })
    ).toBeNull();
  });
});
