/// <reference types="jest" />
/** @jest-environment node */

jest.mock('../chat/chat-orchestrator-service', () => ({}));

import {
  isAllCodexAccountsExhausted,
  isCodexPublicModelProxyPoolExhausted,
  isMajorProviderOutageStatus,
  shouldFailoverAglitAttempt,
} from './provider-request-handler';

describe('shouldFailoverAglitAttempt', () => {
  const remaining = { hasRemainingCandidates: true };

  it('fails over to Grok only after every Codex account is exhausted', () => {
    expect(
      isAllCodexAccountsExhausted({
        errorMessage:
          'All configured Codex homes appear quota exhausted or rate-limited (usage_limit).',
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        errorMessage:
          'All configured Codex homes appear quota exhausted or rate-limited (usage_limit).',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        details: {
          error: 'No usable Codex home remained after rotation attempts.',
        },
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(true);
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

  it('does not fail over on a local single-account Codex 429', () => {
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        providerEventType: 'provider_quota_exceeded',
        currentRouteCandidate: { provider: 'codex', transport: 'local' },
      })
    ).toBe(false);
    expect(
      shouldFailoverAglitAttempt({
        ...remaining,
        detail: 'API error (status 429 Too Many Requests)',
        currentRouteCandidate: { provider: 'codex', transport: 'public-model-proxy' },
      })
    ).toBe(false);
    expect(
      isAllCodexAccountsExhausted({
        errorMessage: 'Too Many Requests',
      })
    ).toBe(false);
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
      })
    ).toBe(false);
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

