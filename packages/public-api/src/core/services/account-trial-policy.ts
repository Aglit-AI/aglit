import type { User } from '@aglit-ai/types';

export const NEW_ACCOUNT_TRIAL_POLICY = 'thirty-days-v2' as const;
export const NEW_ACCOUNT_TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const LEGACY_ACCOUNT_TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

/** Created once by the trusted account service; old records are never backfilled. */
export function accountTrialDuration(user: Pick<User, 'accountTrialPolicy'>): number {
  if (user.accountTrialPolicy === undefined) return LEGACY_ACCOUNT_TRIAL_DURATION_MS;
  if (user.accountTrialPolicy === 'seven-days-v1') return 7 * 24 * 60 * 60 * 1000;
  if (user.accountTrialPolicy === NEW_ACCOUNT_TRIAL_POLICY) return NEW_ACCOUNT_TRIAL_DURATION_MS;
  throw new Error('Invalid account trial policy');
}

/** Keep creation policy internal when legacy auth responses serialize a whole user. */
export function withoutAccountTrialPolicy(user: User): Omit<User, 'accountTrialPolicy'> {
  const { accountTrialPolicy: _policy, ...publicUser } = user;
  return publicUser;
}
