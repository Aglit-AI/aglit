import type { DurableObjectState } from '@cloudflare/workers-types';
import { TRANSFERRED_COMPUTER_ENROLLMENT, type EnrollmentRetirementLookup, type TeamDefinition } from './team-access-catalog-shared';
import { PERSONAL_TEAM_NAME } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { createHash } from 'node:crypto';
import { isTeamInvitationUuid } from '@aglit-ai/types';
import { AccountComputerTransfers } from './account-computer-transfers';

export const personalTeamId = (ownerUserId: string) => `personal:${createHash('sha256').update(ownerUserId).digest('hex')}`;

export type TeamDirectoryActor = { userId: string; email: string };
export type TeamDirectoryOperation =
  | { action: 'login_personal'; actor: TeamDirectoryActor }
  | { action: 'get_default'; actor: TeamDirectoryActor }
  | { action: 'migrate_personal'; actor: TeamDirectoryActor; devices: { deviceId: string; deviceName: string }[] }
  | { action: 'register_personal'; actor: TeamDirectoryActor; device: { deviceId: string; deviceName: string } }
  | { action: 'rename'; actor: TeamDirectoryActor; teamId: string; teamName: string; expectedTeamName: string }
  | { action: 'retire'; teamId: string; actor: TeamDirectoryActor }
  | { action: 'get'; teamId: string }
  | { action: 'invitation'; invitationId: string }
  | { action: 'device'; deviceId: string }
  | { action: 'list'; actor: TeamDirectoryActor }
  | { action: 'email'; email: string }
  | { action: 'save'; actor: TeamDirectoryActor; requestId: string; team: TeamDefinition; create?: boolean }
  | { action: 'move_device'; actor: TeamDirectoryActor; sourceTeamId: string; teamId: string; deviceId: string; employeeId?: string }
  | { action: 'index_members'; teamId: string; emails: string[]; revision: number }
  | { action: 'transfer_ownership'; input: TeamOwnershipCommit };

export type TeamOwnershipCommit = {
  teamId: string;
  requestId: string;
  owner: TeamDirectoryActor;
  recipient: TeamDirectoryActor;
  deadline: number;
  enrollments: { deviceId: string; fingerprint: string }[];
};

/** A discovery directory. Every device or policy read still authorizes current membership. */
export class AccountTeamDirectory {
  private initialized = false;
  private readonly transfers: AccountComputerTransfers;
  constructor(private readonly ctx: DurableObjectState) {
    this.transfers = new AccountComputerTransfers(ctx.storage);
  }
  computerTransfers() {
    this.initialize();
    return this.transfers;
  }
  private initialize() {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS account_teams (team_id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, definition TEXT NOT NULL, request_id TEXT NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS account_teams_owner ON account_teams(owner_user_id, team_id)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_invitation_ids (team_id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL UNIQUE)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_devices (team_id TEXT NOT NULL, device_id TEXT NOT NULL, PRIMARY KEY(team_id, device_id))');
    sql.exec('CREATE INDEX IF NOT EXISTS account_team_devices_device ON account_team_devices(device_id, team_id)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_people (team_id TEXT NOT NULL, email TEXT NOT NULL, PRIMARY KEY(team_id, email))');
    sql.exec('CREATE INDEX IF NOT EXISTS account_team_people_email ON account_team_people(email, team_id)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_people_revisions (team_id TEXT PRIMARY KEY, revision INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_personal_teams (owner_user_id TEXT PRIMARY KEY, team_id TEXT NOT NULL UNIQUE)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_create_requests (owner_user_id TEXT NOT NULL, request_id TEXT NOT NULL, team_id TEXT NOT NULL, selection TEXT NOT NULL, PRIMARY KEY(owner_user_id,request_id))');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_retirements (team_id TEXT PRIMARY KEY, removed_by TEXT NOT NULL, retired_at INTEGER NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_retired_devices (device_id TEXT PRIMARY KEY, team_id TEXT NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_retired_team_owners (team_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)');
    this.initialized = true;
  }
  invitationId(teamId: string): string {
    this.initialize();
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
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
  retiredEnrollment(ownerId: string, deviceId: string, fingerprint?: string): string | null {
    this.initialize();
    const rows = this.ctx.storage.sql.exec<{team_id: string}>(
      'SELECT d.team_id FROM account_retired_devices d JOIN account_retired_team_owners t ON t.team_id=d.team_id WHERE d.device_id=? AND t.owner_id=?',
      deviceId, ownerId);
    const retiredTeamId = [...rows][0]?.team_id;
    if (retiredTeamId) return retiredTeamId;
    return fingerprint !== undefined && !this.transfers.mayUseIdentity(deviceId, ownerId, fingerprint)
      ? TRANSFERRED_COMPUTER_ENROLLMENT : null;
  }

  retiredEnrollments(identities: readonly EnrollmentRetirementLookup[]): (string | null)[] {
    if (!identities.length) return [];
    this.initialize();
    const deviceIds = [...new Set(identities.map(identity => identity.deviceId))];
    const rows = this.ctx.storage.sql.exec<{ device_id: string; team_id: string; owner_id: string }>(
      `SELECT d.device_id,d.team_id,t.owner_id FROM account_retired_devices d JOIN account_retired_team_owners t ON t.team_id=d.team_id WHERE d.device_id IN (${deviceIds.map(() => '?').join(',')})`,
      ...deviceIds);
    const retired = new Map([...rows].map(row => [row.device_id, row]));
    const pending: { identity: EnrollmentRetirementLookup; index: number }[] = [];
    const retirements = identities.map((identity, index) => {
      const row = retired.get(identity.deviceId);
      if (row?.owner_id === identity.ownerUserId && row.team_id) return row.team_id;
      pending.push({ identity, index });
      return null;
    });
    this.transfers.mayUseIdentities(pending.map(entry => entry.identity)).forEach((allowed, index) => {
      if (!allowed) retirements[pending[index].index] = TRANSFERRED_COMPUTER_ENROLLMENT;
    });
    return retirements;
  }

  async run(operation: TeamDirectoryOperation): Promise<TeamDefinition[]> {
    const fields: Record<TeamDirectoryOperation['action'], string[]> = {
      login_personal: ['actor'], get_default: ['actor'], migrate_personal: ['actor', 'devices'], register_personal: ['actor', 'device'], retire: ['teamId', 'actor'], get: ['teamId'], device: ['deviceId'], email: ['email'], list: ['actor'],
      save: ['actor', 'requestId', 'team', 'create'], move_device: ['actor', 'sourceTeamId', 'teamId', 'deviceId', 'employeeId'],
      invitation: ['invitationId'], index_members: ['teamId', 'emails', 'revision'], rename: ['actor', 'teamId', 'teamName', 'expectedTeamName'],
      transfer_ownership: ['input'],
    };
    if (!operation || typeof operation !== 'object' || !Object.hasOwn(fields, operation.action) ||
        Object.keys(operation).some(key => key !== 'action' && !fields[operation.action].includes(key)))
      throw Error('Invalid team directory operation');
    this.initialize();
    const sql = this.ctx.storage.sql;
    const read = (query: string, ...args: string[]) => [...sql.exec<{ definition: string }>(query, ...args)]
      .map(row => JSON.parse(row.definition) as TeamDefinition);
    switch (operation.action) {
      case 'login_personal':
      case 'get_default':
      case 'register_personal':
      case 'migrate_personal': {
        const { actor } = operation;
        const migrating = operation.action === 'migrate_personal';
        const devices = operation.action === 'migrate_personal' ? operation.devices : operation.action === 'register_personal' ? [operation.device] : [];
        if (!actor.userId || !actor.email || !Array.isArray(devices) || devices.length > 1000 ||
            devices.some(device => !device.deviceId || !device.deviceName))
          throw Error('Verified computer registration required');
        return this.ctx.storage.transactionSync(() => {
          // Existing signed personal IDs keep their original key and policy scope.
          const mapping = [...sql.exec<{team_id: string}>('SELECT team_id FROM account_personal_teams WHERE owner_user_id = ?', actor.userId)][0];
          const existing = read('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ?',
            mapping?.team_id ?? personalTeamId(actor.userId), actor.userId)[0] ??
            (operation.action === 'login_personal'
              ? read('SELECT definition FROM account_teams WHERE owner_user_id = ?', actor.userId)
                .find(team => team.teamName.trim().toLowerCase() === PERSONAL_TEAM_NAME.toLowerCase())
              : undefined);
          if (operation.action === 'get_default') return existing ? [existing] : [];
          if (!existing && operation.action !== 'login_personal') {
            if (migrating) return [];
            throw Error('Sign in again to provision your default team');
          }
          const teamId = existing?.teamId ?? crypto.randomUUID();
          if (operation.action === 'login_personal') {
            if (mapping?.team_id !== teamId)
              sql.exec('INSERT INTO account_personal_teams(owner_user_id,team_id) VALUES (?,?) ON CONFLICT(owner_user_id) DO UPDATE SET team_id=excluded.team_id', actor.userId, teamId);
            if (existing) return [existing];
          }
          const team: TeamDefinition = existing ?? {
            ...(mapping ? { ownerRegistrationVersion: 1 as const } : {}),
            ownerUserId: actor.userId, teamId, teamName: PERSONAL_TEAM_NAME,
            companyId: `account:${actor.userId}`,
            managerName: PERSONAL_TEAM_NAME, managerEmail: actor.email.trim().toLowerCase(),
            deviceIds: [], initialAdmins: [actor.email.trim().toLowerCase()],
          };
          if (migrating && team.ownerRegistrationVersion === 1) return [team];
          for (const device of devices) {
            if ([...sql.exec('SELECT 1 FROM account_retired_devices WHERE device_id = ?', device.deviceId)].length) continue;
            const assigned = read('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ?', device.deviceId);
            if (assigned.length > 1) throw Error('Computer has multiple team assignments');
            if (assigned.some(previous => previous.ownerUserId !== actor.userId)) throw Error('Computer team owner differs');
            if (assigned.length && assigned[0].teamId !== teamId) continue;
            if (!team.deviceIds.includes(device.deviceId)) team.deviceIds.push(device.deviceId);
            team.deviceNames = { ...team.deviceNames, [device.deviceId]: device.deviceName };
            sql.exec('INSERT OR IGNORE INTO account_team_devices(team_id,device_id) VALUES (?,?)', teamId, device.deviceId);
          }
          if (migrating) team.ownerRegistrationVersion = 1;
          sql.exec('INSERT INTO account_teams(team_id,owner_user_id,definition,request_id) VALUES (?,?,?,?) ON CONFLICT(team_id) DO UPDATE SET definition=excluded.definition', teamId, actor.userId, JSON.stringify(team), teamId);
          for (const email of team.initialAdmins) sql.exec('INSERT OR IGNORE INTO account_team_people(team_id,email) VALUES (?,?)', teamId, email);
          return [team];
        });
      }
      case 'retire': {
        const { teamId, actor } = operation;
        this.ctx.storage.transactionSync(() => {
          const existing = read('SELECT definition FROM account_teams WHERE team_id = ?', teamId)[0];
          if (!existing) return;
          if (!existing.ownerUserId || existing.ownerUserId !== actor.userId) throw Error('Registered team owner required');
          sql.exec('INSERT INTO account_retired_team_owners(team_id,owner_id) VALUES (?,?)', teamId, existing.ownerUserId);
          sql.exec('INSERT INTO account_team_retirements(team_id,removed_by,retired_at) VALUES (?,?,?)', teamId, actor.userId, Date.now());
          sql.exec('INSERT INTO account_retired_devices(device_id,team_id) SELECT device_id,team_id FROM account_team_devices WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_team_devices WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_team_people WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_team_people_revisions WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_personal_teams WHERE owner_user_id = ? AND team_id = ?', actor.userId, teamId);
          sql.exec('DELETE FROM account_teams WHERE team_id = ?', teamId);
        });
        return [];
      }
      case 'transfer_ownership': {
        const { teamId, requestId, owner, recipient, deadline, enrollments } = operation.input;
        return this.ctx.storage.transactionSync(() => {
          const source = read('SELECT definition FROM account_teams WHERE team_id = ?', teamId)[0];
          if (!source) return [];
          if (source.ownerUserId === recipient.userId && source.ownership?.requestId === requestId &&
              source.ownership.ownerEmail === recipient.email) return [source];
          if (source.ownerUserId !== owner.userId || owner.userId === recipient.userId ||
              !Number.isSafeInteger(deadline) || Date.now() >= deadline ||
              enrollments.length !== source.deviceIds.length || enrollments.length > 50) return [];
          const selected = new Map(enrollments.map(row => [row.deviceId, row.fingerprint]));
          if (selected.size !== source.deviceIds.length || source.deviceIds.some(deviceId => !selected.has(deviceId))) return [];
          for (const [deviceId, fingerprint] of selected) {
            const assignment = [...sql.exec<{ team_id: string }>('SELECT team_id FROM account_team_devices WHERE device_id = ?', deviceId)];
            if (assignment.length !== 1 || assignment[0].team_id !== teamId || !/^[a-f0-9]{64}$/.test(fingerprint) ||
                !this.transfers.mayUseIdentity(deviceId, owner.userId, fingerprint)) return [];
          }
          const owned = read('SELECT definition FROM account_teams WHERE owner_user_id = ? LIMIT 101', recipient.userId);
          if (owned.length >= 100 || owned.some(team => team.teamName.trim().toLowerCase() === source.teamName.trim().toLowerCase()))
            return [];
          const next: TeamDefinition = {
            ...source,
            ownerUserId: recipient.userId,
            initialAdmins: [recipient.email],
            ownership: { version: (source.ownership?.version ?? 0) + 1, requestId, ownerEmail: recipient.email },
          };
          // Switch the directory and reject each old enrollment in one transaction.
          // The recipient can re-enroll each original device using its existing key.
          for (const [deviceId, fingerprint] of selected) this.transfers.assignEnrollmentOwner(deviceId, recipient.userId, fingerprint);
          sql.exec('DELETE FROM account_personal_teams WHERE owner_user_id = ? AND team_id = ?', owner.userId, teamId);
          sql.exec('UPDATE account_teams SET owner_user_id = ?, definition = ? WHERE team_id = ?',
            recipient.userId, JSON.stringify(next), teamId);
          sql.exec('INSERT OR IGNORE INTO account_team_people(team_id,email) VALUES (?,?)', teamId, recipient.email);
          return [next];
        });
      }
      case 'get': return read('SELECT definition FROM account_teams WHERE team_id = ?', operation.teamId);
      case 'invitation':
        return read('SELECT t.definition FROM account_team_invitation_ids i JOIN account_teams t ON t.team_id = i.team_id WHERE i.invitation_id = ?', operation.invitationId);
      case 'device': return read('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ? ORDER BY t.team_id LIMIT 101', operation.deviceId);
      case 'rename': {
        const { actor, teamId, teamName, expectedTeamName } = operation;
        return this.ctx.storage.transactionSync(() => {
          const team = read('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ?', teamId, actor.userId)[0];
          if (!team) return [];
          const name = teamName.trim();
          if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(teamName))
            return [];
          if (team.teamName === name) return [team];
          if (team.teamName !== expectedTeamName) return [];
          const siblings = read('SELECT definition FROM account_teams WHERE owner_user_id = ? AND team_id <> ?', actor.userId, teamId);
          if (siblings.some(sibling => sibling.teamName.trim().toLowerCase() === name.toLowerCase())) return [];
          team.teamName = name;
          sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(team), teamId);
          return [team];
        });
      }
      case 'move_device': {
        const { actor, sourceTeamId, teamId, deviceId } = operation;
        return this.ctx.storage.transactionSync(() => {
          const source = read('SELECT definition FROM account_teams WHERE team_id = ?', sourceTeamId)[0];
          const target = read('SELECT definition FROM account_teams WHERE team_id = ?', teamId)[0];
          const assigned = [...sql.exec<{ team_id: string }>('SELECT team_id FROM account_team_devices WHERE device_id = ?', deviceId)];
          if (!source || !target || source.teamId === target.teamId ||
              source.ownerUserId !== actor.userId || target.ownerUserId !== actor.userId ||
              assigned.length !== 1 || assigned[0].team_id !== sourceTeamId ||
              !source.deviceIds.includes(deviceId) || target.deviceIds.includes(deviceId) ||
              target.deviceIds.length >= 50 || source.managerDeviceId === deviceId)
            return [];

          const sourceNames = { ...source.deviceNames }, sourceEmployees = { ...source.deviceEmployeeIds };
          const name = sourceNames[deviceId] ?? deviceId, employeeId = sourceEmployees[deviceId] ?? operation.employeeId;
          delete sourceNames[deviceId];
          delete sourceEmployees[deviceId];
          const remaining = { ...source, deviceIds: source.deviceIds.filter(id => id !== deviceId),
            deviceNames: sourceNames, deviceEmployeeIds: sourceEmployees };
          const destination = { ...target, deviceIds: [...target.deviceIds, deviceId],
            deviceNames: { ...target.deviceNames, [deviceId]: name },
            deviceEmployeeIds: { ...target.deviceEmployeeIds, ...(employeeId ? { [deviceId]: employeeId } : {}) } };
          sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(remaining), sourceTeamId);
          sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(destination), teamId);
          sql.exec('UPDATE account_team_devices SET team_id = ? WHERE team_id = ? AND device_id = ?', teamId, sourceTeamId, deviceId);
          return [destination];
        });
      }
      case 'email': return read('SELECT t.definition FROM account_teams t JOIN account_team_people p ON p.team_id = t.team_id WHERE p.email = ? ORDER BY t.team_id LIMIT 101', operation.email.trim().toLowerCase());
      case 'list': {
        return read('SELECT definition FROM account_teams WHERE owner_user_id = ? OR team_id IN (SELECT team_id FROM account_team_people WHERE email = ?) ORDER BY team_id LIMIT 101', operation.actor.userId, operation.actor.email.trim().toLowerCase());
      }
      case 'index_members': {
        const emails = [...new Set(operation.emails.map(value => value.trim().toLowerCase()))];
        if (emails.length > 250 || !Number.isSafeInteger(operation.revision) || operation.revision < 0)
          throw Error('Invalid team directory projection');
        this.ctx.storage.transactionSync(() => {
          if (!read('SELECT definition FROM account_teams WHERE team_id = ?', operation.teamId).length) return;
          const previous = [...sql.exec<{ revision: number }>('SELECT revision FROM account_team_people_revisions WHERE team_id = ?', operation.teamId)][0];
          if (previous && previous.revision >= operation.revision) return;
          sql.exec('DELETE FROM account_team_people WHERE team_id = ?', operation.teamId);
          for (const email of emails) sql.exec('INSERT INTO account_team_people(team_id,email) VALUES (?,?)', operation.teamId, email);
          sql.exec('INSERT INTO account_team_people_revisions(team_id,revision) VALUES (?,?) ON CONFLICT(team_id) DO UPDATE SET revision=excluded.revision',
            operation.teamId, operation.revision);
        });
        return [];
      }
      case 'save': {
        const { actor, requestId, team } = operation;
        if (typeof team?.teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(team.teamId))
          throw Error('A stable team ID is required');
        if (!actor.userId || !actor.email || team.ownerUserId !== actor.userId || !team.initialAdmins.includes(actor.email.trim().toLowerCase()))
          throw Error('Verified account-owned team required');
        return this.ctx.storage.transactionSync(() => {
          if (operation.create) {
            const selection = JSON.stringify([team.teamName.trim(), team.managerDeviceId, team.managerEmployeeId, [...team.deviceIds].sort()]);
            const receipt = [...sql.exec<{team_id: string; selection: string}>('SELECT team_id,selection FROM account_team_create_requests WHERE owner_user_id = ? AND request_id = ?', actor.userId, requestId)][0];
            if (receipt) {
              if (receipt.selection !== selection) throw Error('Team setup request identity conflict');
              const registered = read('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ?', receipt.team_id, actor.userId);
              if (!registered.length) throw Error('Team setup request was retired');
              return registered;
            }
            // Older APIs used the request ID as the team ID.
            const old = read('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ? AND request_id = ?', requestId, actor.userId, requestId)[0];
            if (old && (old.teamName !== team.teamName || old.managerDeviceId !== team.managerDeviceId ||
                old.managerEmployeeId !== team.managerEmployeeId || team.deviceIds.some(id => !old.deviceIds.includes(id))))
              throw Error('Team setup request identity conflict');
            sql.exec('INSERT INTO account_team_create_requests(owner_user_id,request_id,team_id,selection) VALUES (?,?,?,?)', actor.userId, requestId, old?.teamId ?? team.teamId, selection);
            if (old) return [old];
          }
          if ([...sql.exec('SELECT 1 FROM account_team_retirements WHERE team_id = ?', team.teamId)].length) throw Error('Team has been deleted');
          const definition = JSON.stringify(team);
          const existing = [...sql.exec<{ owner_user_id: string; request_id: string; definition: string }>(
            'SELECT owner_user_id, request_id, definition FROM account_teams WHERE team_id = ?', team.teamId)][0];
          if (existing && existing.owner_user_id !== actor.userId) throw Error('Team account owner differs');
          const registered = existing ? JSON.parse(existing.definition) as TeamDefinition : undefined;
          if (registered?.ownership?.requestId !== team.ownership?.requestId)
            throw Error('Team ownership changed');
          if (existing?.request_id === requestId) {
            if (existing.definition !== definition) throw Error('Team setup request identity conflict');
            return [JSON.parse(existing.definition) as TeamDefinition];
          }
          const name = team.teamName?.trim();
          if (!name) throw Error('Team name is required');
          const siblings = [...sql.exec<{ team_id: string; definition: string }>(
            'SELECT team_id, definition FROM account_teams WHERE owner_user_id = ? AND team_id <> ? LIMIT 101', actor.userId, team.teamId)];
          if (siblings.some(row => (JSON.parse(row.definition) as TeamDefinition).teamName?.trim().toLowerCase() === name.toLowerCase()))
            throw Error('Team name already exists for this owner');
          const count = [...sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM account_teams WHERE owner_user_id = ?', actor.userId)][0].count;
          if (!existing && count >= 100) throw Error('Account team limit exceeded');
          // A computer has one current team. Moving it removes the old directory
          // index and roster in the same transaction; it never erases client pins.
          const moving = new Set(team.deviceIds);
          for (const deviceId of moving) {
            if ([...sql.exec('SELECT 1 FROM account_retired_devices WHERE device_id = ?', deviceId)].length) throw Error('Fresh computer enrollment required');
            const assigned = read('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ?', deviceId);
            if (assigned.some(previous => previous.ownerUserId !== actor.userId)) throw Error('Computer team owner differs');
            if (assigned.length > 1 || (operation.create && assigned.length !== 1))
              throw Error('Current computer team assignment required');
            if (assigned.some(previous => previous.teamId !== team.teamId && previous.managerDeviceId === deviceId))
              throw Error('The managing computer cannot leave its current team');
          }
          for (const sibling of siblings) {
            const previous = JSON.parse(sibling.definition) as TeamDefinition;
            const remaining = previous.deviceIds.filter(deviceId => !moving.has(deviceId));
            if (remaining.length === previous.deviceIds.length) continue;
            const keep = new Set(remaining);
            const next = { ...previous, deviceIds: remaining,
              deviceNames: Object.fromEntries(Object.entries(previous.deviceNames ?? {}).filter(([id]) => keep.has(id))),
              deviceEmployeeIds: Object.fromEntries(Object.entries(previous.deviceEmployeeIds ?? {}).filter(([id]) => keep.has(id))) };
            sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(next), sibling.team_id);
            sql.exec('DELETE FROM account_team_devices WHERE team_id = ?', sibling.team_id);
            for (const deviceId of remaining) sql.exec('INSERT INTO account_team_devices(team_id,device_id) VALUES (?,?)', sibling.team_id, deviceId);
          }
          sql.exec('INSERT INTO account_teams(team_id,owner_user_id,definition,request_id) VALUES (?,?,?,?) ON CONFLICT(team_id) DO UPDATE SET definition=excluded.definition,request_id=excluded.request_id', team.teamId, actor.userId, definition, requestId);
          sql.exec('DELETE FROM account_team_devices WHERE team_id = ?', team.teamId);
          for (const deviceId of team.deviceIds) sql.exec('INSERT INTO account_team_devices(team_id,device_id) VALUES (?,?)', team.teamId, deviceId);
          return [team];
        });
      }
    }
  }
}
