import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { teamRemovedMembersPath } from './team-enrollment-route';
import type { RemoteSessionService } from './remote-session-service';
import { syncTeamInviteLink } from './team-invite-link';

/**
 * Team removal reaches this computer by pull, not push: on start-up and then every
 * RECONCILE_INTERVAL_MS this computer asks the Public API (device-signed) which people were
 * removed from its team, and revokes every client key each of them enrolled here before the
 * removal. An offline computer catches up on its first successful read. The response can only
 * revoke, never grant, so a wrong or stale answer cannot widen access.
 */
const RECONCILE_INTERVAL_MS = 2 * 60_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const namespace = 'security/team-member-removals';
const cutoffNamespace = 'security/team-member-removal-cutoffs';
type Applied = Record<string, string>;
type Cutoffs = Record<string, number>;
const state = new WeakMap<FileStorageManager, { nextAt: number; running?: Promise<number> }>();

const EMAIL = /^[^\s@]{1,200}@[^\s@]{1,120}$/;
function parseRemoved(value: unknown): Array<{ email: string; revokedAt: string | null }> {
  const result = value as { removedMembers?: unknown };
  if (!result || Object.keys(result).join(',') !== 'removedMembers' || !Array.isArray(result.removedMembers) ||
      result.removedMembers.length > 250)
    throw new Error('Invalid removed-member response');
  return result.removedMembers.map(entry => {
    const row = entry as { email?: unknown; revokedAt?: unknown };
    const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
    const revokedAt = row?.revokedAt === null ? null : typeof row?.revokedAt === 'string' ? row.revokedAt : undefined;
    if (!EMAIL.test(email) || revokedAt === undefined || (revokedAt !== null && !Number.isFinite(Date.parse(revokedAt))))
      throw new Error('Invalid removed-member entry');
    return { email, revokedAt };
  });
}

/** A grant approved before the member's latest known removal stays unusable after a new
 * invitation, including on a computer that member never opened and so holds no key to revoke. */
export async function enrollmentPredatesRemoval(storage: FileStorageManager, teamId: string,
  account: string, issuedAt: number): Promise<boolean> {
  const cutoff = (await storage.get<Cutoffs>(cutoffNamespace, teamId))?.[account.trim().toLowerCase()];
  return cutoff !== undefined && issuedAt <= cutoff;
}

/** Revoke removed members' keys now. Returns how many accounts were newly revoked. */
export async function reconcileRemovedTeamMembers(storage: FileStorageManager, deviceId: string,
  sessions: RemoteSessionService): Promise<number> {
  // Same roster that issues member grants, so every grant has a working removal path.
  const team = await approvedEnrollmentTeam(storage) ?? await personalDeviceEnrollmentTeam(storage, deviceId);
  if (!team?.teamId) return 0;
  const owner = team.account?.trim().toLowerCase();
  if (!owner) throw new Error('Team owner account unavailable');
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const result = await signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(),
    path: teamRemovedMembersPath(team.teamId), method: 'GET',
    deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(), timeoutMs: 5000 });
  const removed = parseRemoved(result);
  const applied = await storage.get<Applied>(namespace, team.teamId) ?? {};
  let count = 0;
  for (const { email, revokedAt } of removed) {
    // The computer's own account is never removed through its team roster.
    if (email === owner) continue;
    // Members removed before removal times were recorded are revoked once, as of now.
    const stamp = revokedAt ?? 'legacy';
    if (applied[email] === stamp) continue;
    const cutoff = revokedAt ? Math.min(Date.parse(revokedAt), Date.now()) : Date.now();
    // Refuse older grants before ending sessions, so one cannot open a new session meanwhile.
    const cutoffs = await storage.get<Cutoffs>(cutoffNamespace, team.teamId) ?? {};
    cutoffs[email] = Math.max(cutoffs[email] ?? 0, cutoff);
    await storage.put(cutoffNamespace, team.teamId, cutoffs);
    await sessions.revokeAccount(email, cutoff, `team_removal:${team.teamId}`);
    applied[email] = stamp;
    await storage.put(namespace, team.teamId, applied);
    count += 1;
  }
  await syncTeamInviteLink(storage, deviceId, team.teamId).catch(error => {
    if (![403, 404].includes(error?.status)) throw error;
  });
  return count;
}

/** Called from the runtime's 5-second security retry loop; reads at most every 2 minutes. */
export function reconcileRemovedTeamMembersWhenDue(storage: FileStorageManager, deviceId: () => Promise<string>,
  sessions: RemoteSessionService): Promise<number> {
  const current = state.get(storage) ?? { nextAt: 0 };
  state.set(storage, current);
  if (current.running) return current.running;
  if (Date.now() < current.nextAt) return Promise.resolve(0);
  current.running = (async () => {
    try {
      const count = await reconcileRemovedTeamMembers(storage, await deviceId(), sessions);
      current.nextAt = Date.now() + RECONCILE_INTERVAL_MS;
      return count;
    } catch (error) {
      current.nextAt = Date.now() + RETRY_AFTER_FAILURE_MS;
      throw error;
    } finally {
      current.running = undefined;
    }
  })();
  return current.running;
}
