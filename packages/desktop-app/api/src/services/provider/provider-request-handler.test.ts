/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

import {
  buildAglitExhaustedMessage,
  buildAglitFailoverThought,
  buildAglitFailoverThoughtMetadata,
  containsRecoveryScaffold,
  shouldUseAglitModelProviderForAttempt,
} from './provider-request-handler';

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

describe('shouldUseAglitModelProviderForAttempt', () => {
  const proxyEnv = {
    AGLIT_PUBLIC_API_ACCESS_TOKEN: 'token',
    AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:9/api/models/v1',
  };

  it('uses proxy env only for the active public-model-proxy candidate', () => {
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

  it('does not leak proxy env into local Aglit fallback attempts', () => {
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
    ).toBe(false);
  });

  it('uses model provider env for direct Codex recovery attempts with an explicit scoped token', () => {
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
