import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { teamRemovedMembersPath } from './team-enrollment-route';
import type { RemoteSessionService } from './remote-session-service';
import type { EnrollmentTeam } from './remote-client-enrollment';
import { hasLiveRemoteResponses } from './live-remote-responses';

// Registered member sessions and open streams still need reconciliation until they
// receive removal events. Fresh member enrollment also catches up before admission.
const RECONCILE_INTERVAL_MS = 2 * 60_000;
const RETRY_AFTER_FAILURE_MS = 60_000;
const namespace = 'security/team-member-removals';
const cutoffNamespace = 'security/team-member-removal-cutoffs';
type Applied = Record<string, string>;
type Cutoffs = Record<string, number>;
const state = new WeakMap<FileStorageManager, { nextAt: number; running?: Promise<number> }>();
type RemovalRead = { scope: string; pending: Promise<number> };
const removalReads = new WeakMap<FileStorageManager, Map<string, RemovalRead>>();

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

/** Reconcile once on admission and share any concurrent check for the same enrollment. */
export async function reconcileRemovedTeamMembers(storage: FileStorageManager, deviceId: string,
  sessions: RemoteSessionService, enrolledTeam?: EnrollmentTeam): Promise<number> {
  const team = enrolledTeam ?? await approvedEnrollmentTeam(storage) ?? await personalDeviceEnrollmentTeam(storage, deviceId);
  if (!team?.teamId) return 0;
  const owner = team.account?.trim().toLowerCase();
  if (!owner) throw new Error('Team owner account unavailable');
  const baseUrl = getPublicApiBaseUrl();
  const scope = JSON.stringify([baseUrl, deviceId, team.teamId, owner]);
  const reads = removalReads.get(storage) ?? new Map<string, RemovalRead>();
  removalReads.set(storage, reads);
  const existing = reads.get(team.teamId);
  if (existing) {
    if (existing.scope === scope) return existing.pending;
    await existing.pending.catch(() => undefined);
    return reconcileRemovedTeamMembers(storage, deviceId, sessions, enrolledTeam);
  }
  const pending = readAndApplyRemovals(storage, sessions, baseUrl, deviceId, team.teamId, owner);
  reads.set(team.teamId, { scope, pending });
  try {
    return await pending;
  } finally {
    reads.delete(team.teamId);
  }
}

async function readAndApplyRemovals(storage: FileStorageManager, sessions: RemoteSessionService,
  baseUrl: string, deviceId: string, teamId: string, owner: string): Promise<number> {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const result = await signedManagedDeviceRequest({ baseUrl,
    path: teamRemovedMembersPath(teamId), method: 'GET',
    deviceId, privateKey: identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(), timeoutMs: 5000 });
  if (baseUrl !== getPublicApiBaseUrl()) throw new Error('Team removal account server changed');
  const removed = parseRemoved(result);
  const applied = await storage.get<Applied>(namespace, teamId) ?? {};
  const cutoffs = await storage.get<Cutoffs>(cutoffNamespace, teamId) ?? {};
  let count = 0;
  for (const { email, revokedAt } of removed) {
    // The computer's own account is never removed through its team roster.
    if (email === owner) continue;
    // Members removed before removal times were recorded are revoked once, as of now.
    const stamp = revokedAt ?? 'legacy';
    const lastApplied = applied[email];
    if (lastApplied === stamp || (lastApplied && (!revokedAt || Date.parse(lastApplied) >= Date.parse(revokedAt))))
      continue;
    const cutoff = revokedAt ? Math.min(Date.parse(revokedAt), Date.now()) : (cutoffs[email] ?? Date.now());
    // Save the cutoff before ending sessions, so an older grant cannot reopen one.
    cutoffs[email] = Math.max(cutoffs[email] ?? 0, cutoff);
    await storage.put(cutoffNamespace, teamId, cutoffs);
    await sessions.revokeAccount(email, cutoffs[email], `team_removal:${teamId}`);
    applied[email] = stamp;
    await storage.put(namespace, teamId, applied);
    count += 1;
  }
  return count;
}

/** Keep the existing revocation safeguard only while this device may be serving members. */
export function reconcileRemovedTeamMembersWhenDue(storage: FileStorageManager, deviceId: () => Promise<string>,
  sessions: RemoteSessionService): Promise<number> {
  const current = state.get(storage) ?? { nextAt: 0 };
  state.set(storage, current);
  if (current.running) return current.running;
  if (Date.now() < current.nextAt) return Promise.resolve(0);
  current.running = (async () => {
    try {
      const approved = await approvedEnrollmentTeam(storage);
      const owner = approved?.account?.trim().toLowerCase();
      const { hasActiveRemoteDesktopViewers } = await import('../core/desktop/remote-desktop-webrtc-service');
      if (!hasLiveRemoteResponses(owner) && !hasActiveRemoteDesktopViewers(owner) &&
          !await sessions.hasActiveClientSessions(owner)) {
        current.nextAt = Date.now() + RECONCILE_INTERVAL_MS;
        return 0;
      }
      const count = await reconcileRemovedTeamMembers(storage, await deviceId(), sessions, approved ?? undefined);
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
