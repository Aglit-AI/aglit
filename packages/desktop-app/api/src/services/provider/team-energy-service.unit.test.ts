import { describe, expect, it } from '@jest/globals';

import { normalizeTeamEnergyStatus, resolveTeamEnergyStatusUrl } from './team-energy-service';

describe('team-energy-service', () => {
  it('resolves status beside the versioned public model proxy path', () => {
    expect(resolveTeamEnergyStatusUrl('https://console.aglit.ai/api/models/v1')).toBe(
      'https://console.aglit.ai/api/models/status'
    );
  });

  it('normalizes pooled usage and active-account reset times', () => {
    const summary = normalizeTeamEnergyStatus({
      generatedAt: '2026-07-16T19:00:00.000Z',
      pool: {
        id: 'default',
        accountCount: 2,
        aggregate: {
          accountCount: 2,
          availableAccounts: 2,
          rateLimit: {
            primaryWindow: { averageUsedPercent: 31.6 },
            secondaryWindow: { averageUsedPercent: 48.2 },
          },
        },
      },
      account: {
        normalized: {
          rateLimit: {
            primaryWindow: { resetAt: '2026-07-16T22:00:00.000Z' },
            secondaryWindow: { resetAt: '2026-07-20T19:00:00.000Z' },
          },
        },
      },
    });

    expect(summary).toEqual({
      poolName: 'Default team pool',
      allocatedLabel: '2 team shares',
      availableShares: 2,
      totalShares: 2,
      fiveHour: {
        label: '5 hour',
        usedPercent: 31.6,
        remainingLabel: '68% remaining',
        resetAt: '2026-07-16T22:00:00.000Z',
      },
      weekly: {
        label: 'Weekly',
        usedPercent: 48.2,
        remainingLabel: '52% remaining',
        resetAt: '2026-07-20T19:00:00.000Z',
      },
      generatedAt: '2026-07-16T19:00:00.000Z',
    });
  });

  it('uses aggregate totals when provider percentages are unavailable', () => {
    const summary = normalizeTeamEnergyStatus({
      pool: {
        aggregate: {
          hourly: { used: 25, limit: 100 },
          weekly: { used: 30, limit: 200 },
        },
      },
      account: {},
    });

    expect(summary?.fiveHour.usedPercent).toBe(25);
    expect(summary?.weekly.usedPercent).toBe(15);
  });
});
