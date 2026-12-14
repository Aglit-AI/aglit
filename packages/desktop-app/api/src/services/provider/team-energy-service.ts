import { getAppBaseUrl, getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { FileStorageManager } from '../core/file-storage-manager';

import { UserOAuthRouter } from '../../routers/user-oauth-router';

const defaultPublicModelProxyBaseUrl = () => `${getAppBaseUrl()}/api/models/v1`;
const TEAM_ENERGY_REQUEST_TIMEOUT_MS = 10_000;
const TEAM_ENERGY_ERROR_BODY_LIMIT = 240;

export interface TeamEnergyWindowSummary {
  label: string;
  usedPercent: number | null;
  remainingLabel: string | null;
  resetAt: string | null;
}

export interface TeamEnergySummary {
  poolName: string;
  allocatedLabel: string;
  availableShares: number | null;
  totalShares: number | null;
  fiveHour: TeamEnergyWindowSummary;
  weekly: TeamEnergyWindowSummary;
  generatedAt: string | null;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const asString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const clampPercent = (value: number | null): number | null =>
  value === null ? null : Math.max(0, Math.min(100, value));

const percentageFromTotals = (window: Record<string, unknown> | null): number | null => {
  const used = asNumber(window?.used);
  const limit = asNumber(window?.limit);
  if (used === null || limit === null || limit <= 0) return null;
  return clampPercent((used / limit) * 100);
};

const formatRemaining = (usedPercent: number | null): string | null =>
  usedPercent === null ? null : `${Math.max(0, Math.round(100 - usedPercent))}% remaining`;

export const resolveTeamEnergyStatusUrl = (baseUrl?: string): string => {
  const normalizedBase = (baseUrl || defaultPublicModelProxyBaseUrl())
    .trim()
    .replace(/\/+$/, '');
  const statusBase = normalizedBase.replace(/\/v1$/i, '');
  return `${statusBase}/status`;
};

export const normalizeTeamEnergyStatus = (payload: unknown): TeamEnergySummary | null => {
  const root = asRecord(payload);
  const pool = asRecord(root?.pool);
  const aggregate = asRecord(pool?.aggregate);
  const aggregateRateLimit = asRecord(aggregate?.rateLimit);
  const aggregatePrimary = asRecord(aggregateRateLimit?.primaryWindow);
  const aggregateSecondary = asRecord(aggregateRateLimit?.secondaryWindow);
  const aggregateHourly = asRecord(aggregate?.hourly);
  const aggregateWeekly = asRecord(aggregate?.weekly);
  const account = asRecord(root?.account);
  const normalized = asRecord(account?.normalized);
  const accountRateLimit = asRecord(normalized?.rateLimit);
  const accountPrimary = asRecord(accountRateLimit?.primaryWindow);
  const accountSecondary = asRecord(accountRateLimit?.secondaryWindow);

  const primaryUsed = clampPercent(
    asNumber(aggregatePrimary?.averageUsedPercent) ??
      asNumber(accountPrimary?.usedPercent) ??
      percentageFromTotals(aggregateHourly)
  );
  const weeklyUsed = clampPercent(
    asNumber(aggregateSecondary?.averageUsedPercent) ??
      asNumber(accountSecondary?.usedPercent) ??
      percentageFromTotals(aggregateWeekly)
  );
  const totalShares = asNumber(aggregate?.accountCount) ?? asNumber(pool?.accountCount);
  const availableShares = asNumber(aggregate?.availableAccounts);
  const poolId = asString(pool?.id);

  if (!root || (!pool && !account && primaryUsed === null && weeklyUsed === null)) {
    return null;
  }

  return {
    poolName: poolId && poolId !== 'default' ? poolId : 'Default team pool',
    allocatedLabel:
      totalShares === null
        ? 'Shared capacity'
        : `${Math.max(0, Math.round(totalShares))} team share${Math.round(totalShares) === 1 ? '' : 's'}`,
    availableShares,
    totalShares,
    fiveHour: {
      label: '5 hour',
      usedPercent: primaryUsed,
      remainingLabel: formatRemaining(primaryUsed),
      resetAt: asString(accountPrimary?.resetAt),
    },
    weekly: {
      label: 'Weekly',
      usedPercent: weeklyUsed,
      remainingLabel: formatRemaining(weeklyUsed),
      resetAt: asString(accountSecondary?.resetAt),
    },
    generatedAt: asString(root.generatedAt),
  };
};

export const fetchTeamEnergySummary = async (
  storageManager: FileStorageManager
): Promise<TeamEnergySummary | null> => {
  const token = await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storageManager);
  if (!token) throw new Error('Account sign-in required');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TEAM_ENERGY_REQUEST_TIMEOUT_MS);
  try {
    const url = resolveTeamEnergyStatusUrl(process.env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL);
    // An account session is bound to its issuing server, even with a custom model proxy.
    if (token.startsWith('aglit-session-v1.') && new URL(url).origin !== new URL(getPublicApiBaseUrl()).origin) {
      throw new Error('Team energy endpoint does not match the account server');
    }
    const headers = new Headers(createBearerAuthHeaders(token));
    headers.set('Accept', 'application/json');
    const response = await fetch(url, {
      headers,
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text())
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, TEAM_ENERGY_ERROR_BODY_LIMIT);
      throw new Error(`status ${response.status}${detail ? `: ${detail}` : ''}`);
    }
    const summary = normalizeTeamEnergyStatus(await response.json());
    if (!summary) throw new Error('status response did not contain energy data');
    return summary;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`request timed out after ${TEAM_ENERGY_REQUEST_TIMEOUT_MS}ms`);
    }
    throw error instanceof Error ? error : new Error('request failed');
  } finally {
    clearTimeout(timeout);
  }
};
