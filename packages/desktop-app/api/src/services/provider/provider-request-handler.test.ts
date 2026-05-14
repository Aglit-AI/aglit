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
  containsRecoveryScaffold,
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
