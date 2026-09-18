import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import {
  resolveAglitProviderCandidates,
  resolveAglitProviderCandidatesWithPublicModelProxyFirst,
  resolveLockedAglitRouteCandidates,
} from './aglit-routing';

import { GLM_FALLBACK_MODEL, GLM_FALLBACK_EXPIRES_AT, assignAglitProxyPeer } from './glm-fallback';
import { normalizeCodexCompatibleModel } from './codex-model-compat';

// Existing routing expectations apply after the temporary fallback expires.
describe('Aglit provider routing', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(Date.parse(GLM_FALLBACK_EXPIRES_AT)));
  afterEach(() => jest.restoreAllMocks());

  it('adds image-capable GLM as a Codex-runtime peer before expiry', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      requiresVision: true,
      now: Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1,
    });
    expect(candidates.map(c => c.provider)).toEqual(['codex', 'grok', 'codex']);
    expect(candidates.map(c => c.model)).toEqual([
      expect.any(String),
      expect.any(String),
      GLM_FALLBACK_MODEL,
    ]);
    expect(candidates[2]).toEqual({
      provider: 'codex',
      model: GLM_FALLBACK_MODEL,
      transport: 'public-model-proxy',
    });
    expect(normalizeCodexCompatibleModel('codex', GLM_FALLBACK_MODEL)).toBe(GLM_FALLBACK_MODEL);
  });

  it.each([0, 1])('removes GLM at and after the fixed deadline (%s ms)', offset => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      now: Date.parse(GLM_FALLBACK_EXPIRES_AT) + offset,
    });
    expect(candidates.some(c => c.model === GLM_FALLBACK_MODEL)).toBe(false);
  });

  it('does not add GLM without proxy access or when Codex is excluded', () => {
    for (const options of [
      { publicModelProxyAvailable: false },
      { publicModelProxyAvailable: true, excludeProviders: ['codex'] as const },
    ]) {
      expect(
        resolveAglitProviderCandidatesWithPublicModelProxyFirst({
          ...options,
          now: Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1,
        }).some(c => c.model === GLM_FALLBACK_MODEL)
      ).toBe(false);
    }
  });

  it('still adds GLM when Grok is excluded', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      excludeProviders: ['grok'],
      now: Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1,
    });
    expect(candidates.some(c => c.model === GLM_FALLBACK_MODEL)).toBe(true);
  });

  it('spreads keyed sessions evenly across Codex, Grok, and GLM', () => {
    const now = Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1;
    const counts = { codex: 0, grok: 0, glm: 0 };
    for (let index = 0; index < 90; index += 1) {
      const assignmentKey = `session-${index}`;
      const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
        publicModelProxyAvailable: true,
        publicModelProxyOnly: true,
        now,
        assignmentKey,
      });
      const first = candidates[0];
      const peer =
        first.model === GLM_FALLBACK_MODEL ? 'glm' : first.provider === 'grok' ? 'grok' : 'codex';
      counts[peer] += 1;
      expect(assignAglitProxyPeer(assignmentKey)).toBe(peer);
    }
    expect(counts.codex).toBeGreaterThan(15);
    expect(counts.grok).toBeGreaterThan(15);
    expect(counts.glm).toBeGreaterThan(15);
  });

  it('retains GLM after a Codex lock and removes an expired GLM lock', () => {
    const now = Date.parse(GLM_FALLBACK_EXPIRES_AT) - 1;
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      now,
    });
    expect(resolveLockedAglitRouteCandidates(candidates[0], candidates, now)).toEqual(candidates);
    expect(resolveLockedAglitRouteCandidates(candidates[1], candidates, now)[0]).toEqual(
      candidates[1]
    );
    expect(
      resolveLockedAglitRouteCandidates(candidates[1], candidates, now).map(c => c.model)
    ).toEqual(expect.arrayContaining([candidates[1].model, GLM_FALLBACK_MODEL]));
    expect(resolveLockedAglitRouteCandidates(candidates[2], candidates, now)[0]).toEqual(
      candidates[2]
    );
    expect(resolveLockedAglitRouteCandidates(candidates[2], candidates, now + 1)).toEqual(
      candidates.slice(0, 2)
    );
  });

  it('keeps Qwen and Ollama out of the default route targets', () => {
    const candidates = resolveAglitProviderCandidates({
      availableProviders: new Set<AglitRouteTarget>([
        'claude',
        'codex',
        'gemini',
        'copilot',
        'qwen',
        'ollama',
      ]),
    });

    expect(candidates.map(candidate => candidate.provider)).toEqual([
      'gemini',
      'copilot',
      'codex',
      'claude',
    ]);
  });

  it('places the Aglit public model proxy before local CLI candidates', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
    });

    expect(candidates[0]).toMatchObject({
      provider: 'codex',
      transport: 'public-model-proxy',
    });
    expect(candidates[1]).toMatchObject({
      provider: 'grok',
      transport: 'public-model-proxy',
    });
    expect(candidates.slice(2).every(candidate => candidate.transport === 'local')).toBe(true);
    expect(candidates.slice(2).map(candidate => candidate.provider)).toEqual([
      'gemini',
      'copilot',
      'claude',
    ]);
  });

  it('does not drop Codex when a leftover Grok model is still on the session', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      requestedModel: 'grok-4.6',
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    expect(candidates.map(candidate => candidate.provider)).toEqual(['codex', 'grok']);
    expect(candidates[0]).toMatchObject({
      provider: 'codex',
      transport: 'public-model-proxy',
    });
    expect(candidates[1]).toMatchObject({
      provider: 'grok',
      model: 'grok-4.6',
      transport: 'public-model-proxy',
    });
  });

  it('keeps an explicitly requested Sol model ahead of balanced fallback peers', () => {
    for (const assignmentKey of ['sol-a', 'sol-b', 'sol-c', 'sol-d']) {
      const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
        availableProviders: new Set<AglitRouteTarget>(['codex', 'grok']),
        requestedModel: 'gpt-5.6-sol',
        preferRequestedModel: true,
        assignmentKey,
        publicModelProxyAvailable: true,
        publicModelProxyOnly: true,
      });
      expect(candidates[0]).toMatchObject({ provider: 'codex', model: 'gpt-5.6-sol' });
    }
  });

  it('places Codex public model proxy before Grok when both are available', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>([
        'grok',
        'claude',
        'codex',
        'gemini',
        'copilot',
      ]),
      publicModelProxyAvailable: true,
    });

    expect(candidates[0]).toMatchObject({
      provider: 'codex',
      transport: 'public-model-proxy',
    });
    expect(candidates[1]).toMatchObject({
      provider: 'grok',
      transport: 'public-model-proxy',
    });
  });

  it('does not add a local Codex duplicate when public proxy is available', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      providerSettings: { aglitRouteTargets: ['codex'] } as ProviderModelSettings,
      availableProviders: new Set<AglitRouteTarget>(['codex']),
      requestedModel: 'gpt-5.1-codex',
      publicModelProxyAvailable: true,
    });

    expect(candidates).toEqual([
      {
        provider: 'codex',
        model: 'gpt-5.1-codex',
        transport: 'public-model-proxy',
      },
    ]);
  });

  it('can restrict routed candidates to the public model proxy for remote scoped sessions', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    expect(candidates.map(candidate => candidate.provider)).toEqual(['codex', 'grok']);
    expect(candidates.every(candidate => candidate.transport === 'public-model-proxy')).toBe(true);
  });

  it('falls back to local CLI candidates when public proxy is unavailable', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'gemini']),
      publicModelProxyAvailable: false,
    });

    expect(candidates.map(candidate => candidate.transport)).toEqual(['local', 'local']);
    expect(candidates.map(candidate => candidate.provider)).toEqual(['gemini', 'claude']);
  });

  it('keeps Grok first after rotation and retains non-Codex fallbacks', () => {
    const locked = {
      provider: 'grok' as const,
      model: 'grok-4.6',
      transport: 'public-model-proxy' as const,
    };
    const fallbacks = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
    });

    expect(resolveLockedAglitRouteCandidates(locked, fallbacks)).toEqual([
      locked,
      { provider: 'codex', model: expect.any(String), transport: 'public-model-proxy' },
      { provider: 'gemini', model: expect.any(String), transport: 'local' },
      { provider: 'copilot', model: expect.any(String), transport: 'local' },
      { provider: 'claude', model: expect.any(String), transport: 'local' },
    ]);
  });

  it('keeps Codex behind a Grok lock only when no other fallback remains', () => {
    const locked = {
      provider: 'grok' as const,
      model: 'grok-4.6',
      transport: 'public-model-proxy' as const,
    };
    const fallbacks = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    expect(resolveLockedAglitRouteCandidates(locked, fallbacks)).toEqual([
      locked,
      { provider: 'codex', model: expect.any(String), transport: 'public-model-proxy' },
    ]);
  });

  it('still allows Codex quota to rotate forward onto Grok', () => {
    const locked = {
      provider: 'codex' as const,
      model: 'gpt-5.6-sol',
      transport: 'public-model-proxy' as const,
    };
    const fallbacks = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    const rotated = resolveLockedAglitRouteCandidates(locked, fallbacks);
    expect(rotated[0]).toEqual(locked);
    expect(rotated.some(candidate => candidate.provider === 'grok')).toBe(true);
  });

  it('does not add the public model proxy when Codex is not an enabled route target', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      providerSettings: {
        aglitRouteTargets: ['claude', 'gemini'],
      } as ProviderModelSettings,
      availableProviders: new Set<AglitRouteTarget>(['claude', 'gemini']),
      publicModelProxyAvailable: true,
    });

    expect(candidates.map(candidate => candidate.provider)).toEqual(['gemini', 'claude']);
    expect(candidates.every(candidate => candidate.transport === 'local')).toBe(true);
  });
});
