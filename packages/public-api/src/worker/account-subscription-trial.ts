import type { KVNamespace } from '@cloudflare/workers-types';

export const ACCOUNT_TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const ACCOUNT_TRIAL_OVERRIDE_PREFIX = 'subscription-trial-start:v1:';

/** Only deployment operators can write this separate KV key; public profile updates cannot. */
export async function accountSubscriptionTrial(registry: KVNamespace, user: { id: string; createdAt: string }) {
  const raw = await registry.get(ACCOUNT_TRIAL_OVERRIDE_PREFIX + user.id, 'text');
  let startedAt = user.createdAt;
  if (raw !== null) {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'reason,startedAt,updatedAt,version'
      || value.version !== 1 || typeof value.startedAt !== 'string'
      || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))
      || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 240) {
      throw new Error('Invalid account trial override');
    }
    startedAt = value.startedAt;
  }
  const parsed = Date.parse(startedAt);
  const trialStartedAt = Number.isFinite(parsed) ? parsed : null;
  const trialExpiresAt = trialStartedAt === null ? null : trialStartedAt + ACCOUNT_TRIAL_DURATION_MS;
  const now = Date.now();
  return { trialStartedAt, trialExpiresAt,
    trialActive: trialStartedAt !== null && trialStartedAt <= now && trialExpiresAt! > now };
}
