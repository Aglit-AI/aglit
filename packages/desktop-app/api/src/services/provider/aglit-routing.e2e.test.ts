import 'reflect-metadata';

import type { AglitRouteTarget, ProviderModelSettings } from '@aglit-ai/types';

import { getProviderCliStatusSnapshot } from './provider-auth-status';
import { resolveAglitProviderCandidates } from './aglit-routing';
import { resolveProviderPlanInfo } from './provider-plan-status';

describe('Aglit routing live plan prioritization', () => {
  it('prioritizes higher detected paid plans before free providers', async () => {
    const cliStatus = await getProviderCliStatusSnapshot();
    const availableProviders = new Set<AglitRouteTarget>();

    if (cliStatus.codex.loggedIn) availableProviders.add('codex');
    if (cliStatus.claude.loggedIn) availableProviders.add('claude');
    if (cliStatus.gemini.loggedIn) availableProviders.add('gemini');
    if (cliStatus.copilot.loggedIn) availableProviders.add('copilot');
    if (cliStatus.qwen.loggedIn) availableProviders.add('qwen');

    expect(availableProviders.size).toBeGreaterThan(0);

    const planInfoByProvider = {
      claude: resolveProviderPlanInfo('claude'),
      codex: resolveProviderPlanInfo('codex'),
      gemini: resolveProviderPlanInfo('gemini'),
      copilot: resolveProviderPlanInfo('copilot'),
      qwen: resolveProviderPlanInfo('qwen'),
      ollama: resolveProviderPlanInfo('ollama'),
    };

    const providerPlanPriority = Object.fromEntries(
      Object.entries(planInfoByProvider).map(([provider, planInfo]) => [
        provider,
        planInfo.priority,
      ])
    ) as Partial<Record<AglitRouteTarget, number>>;

    const candidates = resolveAglitProviderCandidates({
      providerSettings: {
        aglitRouteTargets: Array.from(availableProviders),
      } as ProviderModelSettings,
      availableProviders,
      providerPlanPriority,
    });

    console.log(
      JSON.stringify(
        {
          availableProviders: Array.from(availableProviders),
          planInfoByProvider,
          candidates,
        },
        null,
        2
      )
    );

    expect(candidates.length).toBeGreaterThan(0);

    const candidatePriorities = candidates.map(
      candidate => providerPlanPriority[candidate.provider] ?? 0
    );
    const highestPriority = Math.max(...candidatePriorities);
    expect(providerPlanPriority[candidates[0].provider] ?? 0).toBe(highestPriority);

    const positivePriorityCandidates = candidates.filter(
      candidate => (providerPlanPriority[candidate.provider] ?? 0) > 0
    );
    const zeroPriorityCandidates = candidates.filter(
      candidate => (providerPlanPriority[candidate.provider] ?? 0) === 0
    );

    if (positivePriorityCandidates.length > 0 && zeroPriorityCandidates.length > 0) {
      const lastPaidIndex = Math.max(
        ...positivePriorityCandidates.map(candidate =>
          candidates.findIndex(entry => entry.provider === candidate.provider)
        )
      );
      const firstFreeIndex = candidates.findIndex(
        candidate => (providerPlanPriority[candidate.provider] ?? 0) === 0
      );
      expect(lastPaidIndex).toBeLessThan(firstFreeIndex);
    }

    const claudePriority = providerPlanPriority.claude ?? 0;
    const geminiPriority = providerPlanPriority.gemini ?? 0;
    if (
      claudePriority > geminiPriority &&
      candidates.some(candidate => candidate.provider === 'claude') &&
      candidates.some(candidate => candidate.provider === 'gemini')
    ) {
      expect(candidates.findIndex(candidate => candidate.provider === 'claude')).toBeLessThan(
        candidates.findIndex(candidate => candidate.provider === 'gemini')
      );
    }
  });
});
