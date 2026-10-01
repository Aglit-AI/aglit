import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import {
  resolveAglitProviderCandidates,
  resolveAglitProviderCandidatesWithPublicModelProxyFirst,
  resolveLockedAglitRouteCandidates,
} from './aglit-routing';

import { GLM_FALLBACK_MODEL, assignAglitProxyPeer } from './glm-fallback';

describe('Aglit provider routing', () => {
  it('never includes the retired GLM model in proxy candidates', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      proxyHarnessProviders: ['codex', 'grok'],
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      requiresVision: true,
    });
    expect(candidates.map(c => c.provider)).toEqual(['codex', 'grok']);
    expect(candidates.some(c => c.model === GLM_FALLBACK_MODEL)).toBe(false);
  });

  it('normalizes a persisted GLM selection away from the retired model', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      proxyHarnessProviders: ['codex', 'grok'],
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      requestedModel: GLM_FALLBACK_MODEL,
    });
    expect(candidates.some(c => c.model === GLM_FALLBACK_MODEL)).toBe(false);
  });

  it('spreads keyed sessions evenly across Codex and Grok', () => {
    const counts = { codex: 0, grok: 0 };
    for (let index = 0; index < 90; index += 1) {
      const assignmentKey = `session-${index}`;
      const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
        proxyHarnessProviders: ['codex', 'grok'],
        publicModelProxyAvailable: true,
        publicModelProxyOnly: true,
        assignmentKey,
      });
      const first = candidates[0];
      const peer = first.provider === 'grok' ? 'grok' : 'codex';
      counts[peer] += 1;
      expect(assignAglitProxyPeer(assignmentKey)).toBe(peer);
    }
    expect(counts.codex).toBeGreaterThan(30);
    expect(counts.grok).toBeGreaterThan(30);
  });

  it('keeps only non-GLM candidates after a provider lock', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      proxyHarnessProviders: ['codex', 'grok'],
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });
    expect(resolveLockedAglitRouteCandidates(candidates[0], candidates)).toEqual(candidates);
    expect(resolveLockedAglitRouteCandidates(candidates[1], candidates)[0]).toEqual(candidates[1]);
    expect(candidates.some(candidate => candidate.model === GLM_FALLBACK_MODEL)).toBe(false);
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
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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
        proxyHarnessProviders: ['codex', 'grok'],
        availableProviders: new Set<AglitRouteTarget>(['codex', 'grok']),
        requestedModel: 'gpt-6.1-sol',
        preferRequestedModel: true,
        assignmentKey,
        publicModelProxyAvailable: true,
        publicModelProxyOnly: true,
      });
      expect(candidates[0]).toMatchObject({ provider: 'codex', model: 'gpt-6.1-sol' });
    }
  });

  it('places Codex public model proxy before Grok when both are available', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    expect(candidates.map(candidate => candidate.provider)).toEqual(['codex', 'grok']);
    expect(candidates.every(candidate => candidate.transport === 'public-model-proxy')).toBe(true);
  });

  it('falls back to local CLI candidates when public proxy is unavailable', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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
      proxyHarnessProviders: ['codex', 'grok'],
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

describe('installed proxy harness routing', () => {
  it('does not choose a proxy CLI that is not installed', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      availableProviders: [],
      proxyHarnessProviders: ['codex'],
      assignmentKey: 'session-1',
    });
    expect(candidates.map(candidate => candidate.provider)).toEqual(['codex']);
  });

  it('allows an installed harness without a personal CLI login', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
      availableProviders: [],
      proxyHarnessProviders: ['grok'],
    });
    expect(candidates).toEqual([
      expect.objectContaining({ provider: 'grok', transport: 'public-model-proxy' }),
    ]);
  });

  it('returns no proxy route when no native harness is installed', () => {
    expect(
      resolveAglitProviderCandidatesWithPublicModelProxyFirst({
        publicModelProxyAvailable: true,
        publicModelProxyOnly: true,
        proxyHarnessProviders: [],
      })
    ).toEqual([]);
  });

  it('recovers a persisted proxy lock whose CLI has been removed', () => {
    const fallback = {
      provider: 'codex' as const,
      model: 'gpt-6.1-sol',
      transport: 'public-model-proxy' as const,
    };
    expect(
      resolveLockedAglitRouteCandidates(
        { provider: 'grok', model: 'grok-4.6', transport: 'public-model-proxy' },
        [fallback],
        Date.now(),
        ['codex']
      )
    ).toEqual([fallback]);
  });
});
