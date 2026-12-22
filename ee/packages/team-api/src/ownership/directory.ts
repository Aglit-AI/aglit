// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// People-only operations of the account team directory. The core directory owns its tables.
import type { DurableObjectStorage } from '@cloudflare/workers-types';
import { isTeamInvitationUuid } from '@aglit-ai/types';
import type { AccountComputerTransfers } from '../../../../../packages/public-api/src/worker/account-computer-transfers';
import type { TeamOwnershipCommit } from '../../../../../packages/public-api/src/worker/account-team-directory';
import { teamEnrollmentOwner, type TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';

/** The stable public ID behind a team's invitation link, created on first use. */
export function invitationId(storage: DurableObjectStorage, teamId: string): string {
  const sql = storage.sql;
  return storage.transactionSync(() => {
    if (![...sql.exec('SELECT 1 FROM account_teams WHERE team_id = ?', teamId)].length)
      throw Error('Team invitation unavailable');
    const previous = [...sql.exec<{ invitation_id: string }>(
      'SELECT invitation_id FROM account_team_invitation_ids WHERE team_id = ?', teamId
    )][0];
    if (previous) return previous.invitation_id;
    const invitationId = isTeamInvitationUuid(teamId) ? teamId : crypto.randomUUID();
    if (invitationId !== teamId && [...sql.exec('SELECT 1 FROM account_teams WHERE team_id = ?', invitationId)].length)
      throw Error('Invitation UUID collision');
    sql.exec('INSERT INTO account_team_invitation_ids(team_id,invitation_id) VALUES (?,?)', teamId, invitationId);
    return invitationId;
  });
}

/** Switches a team's owner in one directory transaction. Each computer keeps its own enrollment. */
export function commitOwnership(storage: DurableObjectStorage, transfers: AccountComputerTransfers, input: TeamOwnershipCommit): TeamDefinition[] {
  const sql = storage.sql;
  const read = (query: string, ...args: string[]) =>
    [...sql.exec<{ definition: string }>(query, ...args)].map(row => JSON.parse(row.definition) as TeamDefinition);
  const { teamId, requestId, owner, recipient, deadline, enrollments } = input;
  return storage.transactionSync(() => {
    const source = read('SELECT definition FROM account_teams WHERE team_id = ?', teamId)[0];
    if (!source) return [];
    if (source.ownerUserId === recipient.userId && source.ownership?.requestId === requestId &&
        source.ownership.ownerEmail === recipient.email) return [source];
    if (source.ownerUserId !== owner.userId || owner.userId === recipient.userId ||
        !Number.isSafeInteger(deadline) || Date.now() >= deadline ||
        enrollments.length !== source.deviceIds.length || enrollments.length > 50) return [];
    const selected = new Map(enrollments.map(row => [row.deviceId, row]));
    if (selected.size !== source.deviceIds.length || source.deviceIds.some(deviceId => !selected.has(deviceId))) return [];
    for (const [deviceId, { fingerprint, ownerUserId }] of selected) {
      const assignment = [...sql.exec<{ team_id: string }>('SELECT team_id FROM account_team_devices WHERE device_id = ?', deviceId)];
      if (assignment.length !== 1 || assignment[0].team_id !== teamId || !/^[a-f0-9]{64}$/.test(fingerprint) ||
          typeof ownerUserId !== 'string' || ownerUserId !== teamEnrollmentOwner(source, deviceId) ||
          !transfers.mayUseIdentity(deviceId, ownerUserId, fingerprint)) return [];
    }
    const owned = read('SELECT definition FROM account_teams WHERE owner_user_id = ? LIMIT 101', recipient.userId);
    if (owned.length >= 100 || owned.some(team => team.teamName.trim().toLowerCase() === source.teamName.trim().toLowerCase()))
      return [];
    // An owner change never rebinds a team computer: each keeps the enrollment and key it has.
    const retained = [...selected].filter(([, row]) => row.ownerUserId !== recipient.userId)
      .map(([deviceId, row]) => [deviceId, row.ownerUserId] as const);
    const next: TeamDefinition = {
      ...source,
      ownerUserId: recipient.userId,
      initialAdmins: [recipient.email],
      ownership: { version: (source.ownership?.version ?? 0) + 1, requestId, ownerEmail: recipient.email },
    };
    if (retained.length) next.enrollmentOwners = Object.fromEntries(retained);
    else delete next.enrollmentOwners;
    sql.exec('DELETE FROM account_personal_teams WHERE owner_user_id = ? AND team_id = ?', owner.userId, teamId);
    sql.exec('UPDATE account_teams SET owner_user_id = ?, definition = ? WHERE team_id = ?',
      recipient.userId, JSON.stringify(next), teamId);
    sql.exec('INSERT OR IGNORE INTO account_team_people(team_id,email) VALUES (?,?)', teamId, recipient.email);
    return [next];
  });
}
