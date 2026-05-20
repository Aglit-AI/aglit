import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import {
  resolveAglitProviderCandidates,
  resolveAglitProviderCandidatesWithPublicModelProxyFirst,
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
    expect(candidates.slice(1).every(candidate => candidate.transport === 'local')).toBe(true);
    expect(candidates.slice(1).map(candidate => candidate.provider)).toEqual([
      'gemini',
      'copilot',
      'codex',
      'claude',
    ]);
  });

  it('normalizes unsupported managed Codex model aliases for proxy and local candidates', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['codex']),
      requestedModel: 'gpt-5.5',
      publicModelProxyAvailable: true,
    });

    expect(candidates).toEqual([
      {
        provider: 'codex',
        model: 'gpt-5.4',
        transport: 'public-model-proxy',
      },
      {
        provider: 'codex',
        model: 'gpt-5.4',
        transport: 'local',
      },
    ]);
  });

  it('can restrict routed candidates to the public model proxy for remote scoped sessions', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'codex', 'gemini', 'copilot']),
      publicModelProxyAvailable: true,
      publicModelProxyOnly: true,
    });

    expect(candidates).toEqual([
      expect.objectContaining({
        provider: 'codex',
        transport: 'public-model-proxy',
      }),
    ]);
  });

  it('falls back to local CLI candidates when public proxy is unavailable', () => {
    const candidates = resolveAglitProviderCandidatesWithPublicModelProxyFirst({
      availableProviders: new Set<AglitRouteTarget>(['claude', 'gemini']),
      publicModelProxyAvailable: false,
    });

    expect(candidates.map(candidate => candidate.transport)).toEqual(['local', 'local']);
    expect(candidates.map(candidate => candidate.provider)).toEqual(['gemini', 'claude']);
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
