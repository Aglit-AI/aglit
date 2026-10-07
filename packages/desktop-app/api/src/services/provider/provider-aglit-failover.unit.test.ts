/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

jest.mock('../chat/chat-orchestrator-service', () => ({}));

import {
  extractProviderHttpStatus,
  isAllCodexAccountsExhausted,
  isCodexCliUserFacingFailure,
  isCodexPublicModelProxyPoolExhausted,
  isMajorProviderOutageStatus,
  shouldFailoverAglitAttempt,
} from './provider-request-handler';

describe('shouldFailoverAglitAttempt', () => {
  const remaining = { hasRemainingCandidates: true };

  it('fails over to Grok only after every Codex account is exhausted', () => {
    expect(
      isAllCodexAccountsExhausted({
        details: { status: 429 },
      })
    ).toBe(false);
    expect(
      isAllCodexAccountsExhausted({
        details: { status: 429, error: 'No usable Codex home remained after rotation attempts.' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        details: { status: 429 },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        details: { status: 429, error: 'No usable Codex home remained after rotation attempts.' },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
  });

  it('rotates off Codex after signed-proxy 401 even if an error thought was shown', () => {
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        assistantOutputObserved: true,
        errorMessage:
          'unexpected status 401 Unauthorized: {"error":"Unauthorized","message":"Missing signed dispatch headers."}, url: http://127.0.0.1:49281/backend-api/codex/responses',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
  });

  it('rotates on HTTP 401/422/429 from details.status, not banner text', () => {
    expect(extractProviderHttpStatus({ status: 401 })).toBe(401);
    expect(extractProviderHttpStatus({ status: 422 })).toBe(422);
    expect(extractProviderHttpStatus({ status: 429 })).toBe(429);
    expect(
      isCodexCliUserFacingFailure({
        details: { status: 401 },
      })
    ).toBe(true);
    expect(
      isCodexCliUserFacingFailure({
        details: { status: 429 },
      })
    ).toBe(true);
    expect(isCodexCliUserFacingFailure('Shared device switching is already verified.')).toBe(false);
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        assistantOutputObserved: true,
        details: { status: 401 },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        assistantOutputObserved: true,
        details: { status: 422 },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        details: { status: 429 },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
  });

  it('rotates off Codex after a direct api.openai.com 401 missing bearer', () => {
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        assistantOutputObserved: true,
        errorMessage:
          '⚠️ **Codex Error**\n\nunexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
  });

  it('fails over to Grok after Codex public-proxy retry-limit 429', () => {
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        errorMessage: 'exceeded retry limit, last status: 429 Too Many Requests',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: false,
        errorMessage: 'exceeded retry limit, last status: 429 Too Many Requests',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(false);
  });

  it('fails over from the public Codex proxy after the account pool is exhausted', () => {
    expect(
      isCodexPublicModelProxyPoolExhausted({
        providerEventType: 'provider_quota_exceeded',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_quota_exceeded',
        errorMessage:
          'exceeded retry limit, last status: 429 Too Many Requests, request id: a351a495ceb0cf0e-SJC',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      isAllCodexAccountsExhausted({
        errorMessage:
          'exceeded retry limit, last status: 429 Too Many Requests, request id: a351a495ceb0cf0e-SJC',
      })
    ).toBe(true);
  });

  it('rotates on HTTP 429 even without an exhausted-homes banner', () => {
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_quota_exceeded',
        currentRouteCandidate: { provider: 'codex', transport: 'local' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        details: { status: 429 },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
  });

  it('fails over on gateway outages and idle timeouts', () => {
    expect(isMajorProviderOutageStatus(429)).toBe(false);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage: 'Bad Gateway',
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        idleTimeoutTriggered: true,
      })
    ).toBe(true);
  });

  it('rotates away from Grok after idle timeout or gateway outage with no output', () => {
    const grokProxy = { provider: 'grok' as const, transport: 'public-model-proxy' as const };
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage: 'API error (status 502 Bad Gateway): Grok is temporarily unavailable.',
        currentRouteCandidate: grokProxy,
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        idleTimeoutTriggered: true,
        currentRouteCandidate: grokProxy,
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_error',
        errorMessage: 'Grok exited without a response.',
        currentRouteCandidate: grokProxy,
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_quota_exceeded',
        currentRouteCandidate: grokProxy,
      })
    ).toBe(true);
  });

  it('fails over from Grok quota onto GLM', () => {
    const grokProxy = { provider: 'grok' as const, transport: 'public-model-proxy' as const };
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_quota_exceeded',
        currentRouteCandidate: grokProxy,
      })
    ).toBe(true);
  });

  it('does not fail over after output, cancellation, or when no candidates remain', () => {
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: false,
        errorMessage:
          'All configured Codex homes appear quota exhausted or rate-limited (usage_limit).',
      })
    ).toBe(false);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage:
          'All configured Codex homes appear quota exhausted or rate-limited (usage_limit).',
        assistantOutputObserved: true,
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage: 'Bad Gateway',
        assistantOutputObserved: true,
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage:
          'All configured Codex homes appear quota exhausted or rate-limited (usage_limit).',
        userCancelled: true,
      })
    ).toBe(false);
  });
});

describe('policy refusals never rotate or fail over', () => {
  it.each([401, 422, 429, 503])(
    'stops before status %s rotation even with another candidate and idle timeout',
    status => {
      const options = {
        hasRemainingCandidates: true,
        idleTimeoutTriggered: true,
        details: { status, error: 'This content was flagged for possible cybersecurity risk.' },
        currentRouteCandidate: {
          provider: 'grok' as const,
          transport: 'public-model-proxy' as const,
        },
      };
      expect(isCodexCliUserFacingFailure(options)).toBe(false);
      expect(shouldFailoverAglitAttempt(options)).toBe(false);
    }
  );
  it('honors sanitized refusal metadata after the original text has been discarded', () => {
    expect(
      shouldFailoverAglitAttempt({
        hasRemainingCandidates: true,
        details: {
          nonRetryable: true,
          policyCategory: 'policy',
          status: 429,
        },
      })
    ).toBe(false);
  });
});
