import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import {
  resolveAglitProviderCandidates,
  resolveAglitProviderCandidatesWithPublicModelProxyFirst,
  resolveLockedAglitRouteCandidates,
} from './aglit-routing';

describe('Aglit provider routing', () => {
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

    expect(resolveLockedAglitRouteCandidates(locked, fallbacks)).toEqual([
      locked,
      { provider: 'grok', model: expect.any(String), transport: 'public-model-proxy' },
    ]);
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
