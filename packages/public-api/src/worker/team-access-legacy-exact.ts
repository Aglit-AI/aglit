import type { KVNamespace } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { TeamDefinition } from './team-access-catalog';
import type { TeamMember, TeamPolicy } from './team-access-state';

export type LegacyAccess = NonNullable<components['schemas']['PublicApiTeamAccess']['members'][number]['legacyAccess']>;
export type LegacyAccountBindings = {
  EMAIL_TO_USER_ID?: KVNamespace;
  USER_REGISTRY?: KVNamespace;
};
export type LegacyAccount = { id: string; userId: string; email: string; createdAt: string };
// The accepted-only policy first shipped in this configuration migration.
const policyChangedAt = Date.parse('2026-10-15T19:15:31.000Z');

/** Point reads only. A rule label or newly claimed email cannot prove an old account. */
export async function existingLegacyAccount(env: LegacyAccountBindings, email: string): Promise<LegacyAccount | null> {
  if (!env.EMAIL_TO_USER_ID || !env.USER_REGISTRY) return null;
  const id = await env.EMAIL_TO_USER_ID.get(email, 'text');
  // The original email-code identities predate this policy too. Match the
  // canonical registry identity and provider together; a newly claimed email
  // or a provider mismatch cannot establish an old account.
  const provider = id && /^google_[0-9]+$/.test(id) ? 'google' :
    id && /^email_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id) ? 'email' : null;
  if (!id || !provider) return null;
  const user = await env.USER_REGISTRY.get<Record<string, unknown>>(`user:${id}`, 'json');
  if (!user || user.id !== id || user.email !== email || user.provider !== provider ||
      typeof user.userId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(user.userId) ||
      typeof user.createdAt !== 'string' || !Number.isFinite(Date.parse(user.createdAt)) ||
      Date.parse(user.createdAt) >= policyChangedAt) return null;
  return { id, userId: user.userId, email, createdAt: user.createdAt };
}

/** Existing explicit grants only; pending/revoked membership always wins. */
export function exactLegacyRule(policy: TeamPolicy, team: TeamDefinition, email: string) {
  if (policy.members.some(member => member.email === email) || policy.members.length >= 250) return null;
  const rules = policy.patterns.filter(rule => rule.grandfathered === true && rule.pattern === email && rule.id === `legacy:${email}`);
  if (rules.length !== 1) return null;
  const rule = rules[0];
  if (!rule.deviceIds.length || rule.deviceIds.length > 50 || new Set(rule.deviceIds).size !== rule.deviceIds.length ||
      rule.deviceIds.some(id => !/^[a-f0-9]{16}$/.test(id) || !team.deviceIds.includes(id))) return null;
  return rule;
}

export function memberHasDevice(member: TeamMember | undefined, deviceId: string): boolean {
  if (member?.status !== 'accepted') return false;
  if (!Object.prototype.hasOwnProperty.call(member, 'legacyAccess')) return true;
  const scope = member.legacyAccess;
  return !!scope && Object.keys(scope).length === 4 &&
    ['kind', 'ruleId', 'deviceIds', 'restoredAt'].every(key => Object.prototype.hasOwnProperty.call(scope, key)) &&
    scope.kind === 'restored-exact-email-v1' && scope.ruleId === `legacy:${member.email}` &&
    Array.isArray(scope.deviceIds) && scope.deviceIds.length > 0 && scope.deviceIds.length <= 50 &&
    new Set(scope.deviceIds).size === scope.deviceIds.length && scope.deviceIds.every(id => /^[a-f0-9]{16}$/.test(id)) &&
    scope.deviceIds.includes(deviceId) && Number.isFinite(Date.parse(scope.restoredAt));
}
