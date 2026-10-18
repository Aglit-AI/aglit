import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { TeamDefinition } from './team-access-catalog';
import { TeamPolicyError, type TeamPolicy } from './team-access-state';

export type AccessMigration = components['schemas']['TeamManagementTeam']['migration'];
export const isIndividualEmail = (email: string) =>
  email.length <= 254 && !email.includes('*') &&
  /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(email);

/** A reviewed write creates whole-team invitations; reads never create grants. */
export function legacyMigrationPreview(policy: TeamPolicy, team: TeamDefinition): AccessMigration {
  const receipt = policy.accessMigration;
  if (receipt) return { completed: true, completedAt: receipt.completedAt,
    completedBy: receipt.completedBy, candidates: [], retiredPatterns: [], preservedEmails: [] };
  const candidates = new Set<string>(), preserved = new Set<string>(), retired = new Set<string>();
  for (const member of policy.members) {
    if (member.status === 'accepted' && Object.hasOwn(member, 'legacyAccess')) candidates.add(member.email);
  }
  for (const rule of policy.patterns) {
    const email = rule.pattern.trim().toLowerCase();
    if (!rule.grandfathered || rule.id !== `legacy:${email}` || !isIndividualEmail(email)) {
      retired.add(rule.pattern); continue;
    }
    const member = policy.members.find(entry => entry.email === email);
    if (member) { if (!candidates.has(email)) preserved.add(email); continue; }
    if (!rule.deviceIds.length || rule.deviceIds.some(id => !team.deviceIds.includes(id)))
      throw new TeamPolicyError('Legacy team binding requires review', 409);
    candidates.add(email);
  }
  if (policy.members.length + [...candidates].filter(email => !policy.members.some(member => member.email === email)).length > 250)
    throw new TeamPolicyError('Team member limit reached', 409);
  return { completed: false, candidates: [...candidates].sort().map(email => ({ email })),
    retiredPatterns: [...retired].sort(), preservedEmails: [...preserved].sort() };
}

export function migrateLegacyAccess(policy: TeamPolicy, team: TeamDefinition, actor: string, now: number) {
  if (policy.accessMigration) return;
  const preview = legacyMigrationPreview(policy, team);
  for (const { email } of preview.candidates) {
    let member = policy.members.find(entry => entry.email === email);
    if (!member) { member = { email, role: 'member', status: 'pending' }; policy.members.push(member); }
    Object.assign(member, { role: 'member', status: 'pending', invitationId: crypto.randomUUID(),
      invitedBy: actor, inviterName: actor, delivery: 'not_sent', conversation: undefined,
      acceptedAt: undefined, deliveryAttempt: undefined, deliveryStartedAt: undefined, deliveryError: undefined });
  }
  // Historical restrictions remain in the transactional audit, never in the new authorization policy.
  for (const member of policy.members) delete member.legacyAccess;
  policy.patterns = [];
  policy.accessMigration = { completedAt: new Date(now).toISOString(), completedBy: actor };
}
