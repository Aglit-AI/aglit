// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import type { FileStorageManager } from '../../../../packages/desktop-app/api/src/services/core/file-storage-manager';
import { getPublicApiBaseUrl } from '../../../../packages/desktop-app/api/src/config/remote-config';
import { readRemoteDeviceIdentity } from '../../../../packages/desktop-app/api/src/services/remote/remote-device-identity';
import { approvedEnrollmentTeam } from '../../../../packages/desktop-app/api/src/services/remote/team-enrollment-state';
import { personalDeviceEnrollmentTeam } from '../../../../packages/desktop-app/api/src/services/remote/personal-device-enrollment';
import { teamRemovedMembersPath } from '../../../../packages/desktop-app/api/src/services/remote/team-enrollment-route';
import type { RemoteSessionService } from '../../../../packages/desktop-app/api/src/services/remote/remote-session-service';
import type { EnrollmentTeam } from '../../../../packages/desktop-app/api/src/services/remote/remote-client-enrollment';

const namespace = 'security/team-member-removals';
const cutoffNamespace = 'security/team-member-removal-cutoffs';
type Applied = Record<string, string>;
type Cutoffs = Record<string, number>;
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

/** Runs when a member is admitted, never on a timer. Shares any concurrent check for the same enrollment. */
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
  const failures: unknown[] = [];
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
    try {
      await sessions.revokeAccount(email, cutoffs[email], `team_access_cutoff:${teamId}`);
    } catch (error) {
      // Keep this cutoff pending without delaying cleanup for other members.
      failures.push(error);
      continue;
    }
    applied[email] = stamp;
    await storage.put(namespace, teamId, applied);
    count += 1;
  }
  if (failures.length) throw failures[0];
  return count;
}
