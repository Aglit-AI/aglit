import type { DurableObjectState } from '@cloudflare/workers-types';
import { TRANSFERRED_COMPUTER_ENROLLMENT, teamEnrollmentOwner, type EnrollmentIdentityLookup, type TeamDefinition } from './team-access-catalog-shared';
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
  /** Places the actor's enrolled computer in their Personal Team when it has no team. */
  | { action: 'place_unassigned'; actor: TeamDirectoryActor; device: PlacedDevice }
  /** The owner brings in a computer enrolled by an accepted member, from whichever team holds it. */
  | { action: 'bring_in_device'; actor: TeamDirectoryActor; teamId: string; enrollmentOwnerUserId: string; device: PlacedDevice }
  | { action: 'index_members'; teamId: string; emails: string[]; revision: number }
  | { action: 'transfer_ownership'; input: TeamOwnershipCommit };

export type PlacedDevice = { deviceId: string; deviceName: string; employeeId?: string };

export type TeamOwnershipCommit = {
  teamId: string;
  requestId: string;
  owner: TeamDirectoryActor;
  recipient: TeamDirectoryActor;
  deadline: number;
  /** Each computer's current enrollment, which the owner change keeps. */
  enrollments: { deviceId: string; fingerprint: string; ownerUserId: string }[];
};

// 2026-12-07: the Production Demo Team owner change rebound these computers' enrollments to the new
// owner. Each is restored on its next enrollment check when its key still matches the rebound one.
const OWNER_CHANGE_REPAIR = { teamId: '7bb635b1-3c9f-4a45-b082-02e3a63fbda8',
  deviceIds: ['72e2ef70-d12d-45fb-ae50-cc321cca370f', '17c036d6-72ab-441a-bda2-0392b9a65235'] };
// 2026-12-07: deleting its team left Joe's demo computer with no team. It is placed once in the
// Production Demo Team on its next heartbeat; its enrolling account stays its enrollment owner.
const TEAMLESS_DEMO_REPAIR = { key: 'teamless-demo:2026-12-07', teamId: OWNER_CHANGE_REPAIR.teamId, devicePrefix: '4fe753f1-' };
const MAX_TEAM_COMPUTERS = 50;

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
    sql.exec('CREATE TABLE IF NOT EXISTS account_directory_repairs (repair_key TEXT PRIMARY KEY, device_id TEXT NOT NULL)');
    this.initialized = true;
  }
  private definitions(query: string, ...args: string[]) {
    return [...this.ctx.storage.sql.exec<{ definition: string }>(query, ...args)].map(row => JSON.parse(row.definition) as TeamDefinition);
  }
  private personalTeam(ownerUserId: string): TeamDefinition | undefined {
    const mapping = [...this.ctx.storage.sql.exec<{ team_id: string }>('SELECT team_id FROM account_personal_teams WHERE owner_user_id = ?', ownerUserId)][0];
    return this.definitions('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ?',
      mapping?.team_id ?? personalTeamId(ownerUserId), ownerUserId)[0];
  }
  /**
   * Moves one computer into a team inside the caller's transaction, removing it from the team that
   * holds it. The computer keeps its name, employee and enrollment owner. Callers check authority.
   */
  private relocate(deviceId: string, target: TeamDefinition, enrollmentOwner: string, device?: PlacedDevice): TeamDefinition {
    const sql = this.ctx.storage.sql;
    const source = this.definitions('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ?', deviceId)[0];
    let name = device?.deviceName, employeeId = device?.employeeId;
    if (source) {
      const names = { ...source.deviceNames }, employees = { ...source.deviceEmployeeIds }, owners = { ...source.enrollmentOwners };
      name = names[deviceId] ?? name;
      employeeId = employees[deviceId] ?? employeeId;
      delete names[deviceId]; delete employees[deviceId]; delete owners[deviceId];
      const remaining: TeamDefinition = { ...source, deviceIds: source.deviceIds.filter(id => id !== deviceId),
        deviceNames: names, deviceEmployeeIds: employees, enrollmentOwners: owners };
      if (!Object.keys(owners).length) delete remaining.enrollmentOwners;
      sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(remaining), source.teamId);
      sql.exec('DELETE FROM account_team_devices WHERE device_id = ?', deviceId);
    }
    const owners = { ...target.enrollmentOwners };
    if (enrollmentOwner !== target.ownerUserId) owners[deviceId] = enrollmentOwner;
    const destination: TeamDefinition = { ...target, deviceIds: [...target.deviceIds.filter(id => id !== deviceId), deviceId],
      deviceNames: { ...target.deviceNames, [deviceId]: name ?? deviceId },
      deviceEmployeeIds: { ...target.deviceEmployeeIds, ...(employeeId ? { [deviceId]: employeeId } : {}) },
      enrollmentOwners: owners };
    if (!Object.keys(owners).length) delete destination.enrollmentOwners;
    sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(destination), target.teamId);
    sql.exec('INSERT OR IGNORE INTO account_team_devices(team_id,device_id) VALUES (?,?)', target.teamId, deviceId);
    return destination;
  }
  /** Whether a computer may leave the team holding it, given who enrolled it. */
  private movable(deviceId: string, enrollmentOwner: string, targetTeamId: string) {
    const held = this.definitions('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ?', deviceId);
    if (held.length > 1) return false;
    const [source] = held;
    return !source || (source.teamId !== targetTeamId && source.managerDeviceId !== deviceId &&
      teamEnrollmentOwner(source, deviceId) === enrollmentOwner);
  }
  private repairTeamlessDemo(actor: TeamDirectoryActor, device: PlacedDevice) {
    const sql = this.ctx.storage.sql;
    if (!device.deviceId.startsWith(TEAMLESS_DEMO_REPAIR.devicePrefix) ||
        [...sql.exec('SELECT 1 FROM account_directory_repairs WHERE repair_key = ?', TEAMLESS_DEMO_REPAIR.key)].length) return;
    const target = this.definitions('SELECT definition FROM account_teams WHERE team_id = ?', TEAMLESS_DEMO_REPAIR.teamId)[0];
    if (!target?.ownerUserId || target.deviceIds.length >= MAX_TEAM_COMPUTERS ||
        !this.movable(device.deviceId, actor.userId, target.teamId)) return;
    this.relocate(device.deviceId, target, actor.userId, device);
    sql.exec('INSERT INTO account_directory_repairs(repair_key,device_id) VALUES (?,?)', TEAMLESS_DEMO_REPAIR.key, device.deviceId);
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
  private repairOwnerChange(identity: EnrollmentIdentityLookup) {
    if (!OWNER_CHANGE_REPAIR.deviceIds.includes(identity.deviceId)) return;
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      const [row] = [...sql.exec<{ definition: string }>('SELECT definition FROM account_teams WHERE team_id = ?', OWNER_CHANGE_REPAIR.teamId)];
      const team = row && JSON.parse(row.definition) as TeamDefinition;
      if (!team?.ownerUserId || !team.ownership || !team.deviceIds.includes(identity.deviceId) ||
          identity.ownerUserId === team.ownerUserId || teamEnrollmentOwner(team, identity.deviceId) === identity.ownerUserId) return;
      if (!this.transfers.restoreOwnerChangeBinding(identity.deviceId, team.ownerUserId, identity.ownerUserId, identity.publicKeyFingerprint)) return;
      team.enrollmentOwners = { ...team.enrollmentOwners, [identity.deviceId]: identity.ownerUserId };
      sql.exec('UPDATE account_teams SET definition = ? WHERE team_id = ?', JSON.stringify(team), team.teamId);
    });
  }

  /** A computer transferred to another owner can no longer use its old owner's enrollment. */
  transferredEnrollment(ownerId: string, deviceId: string, fingerprint: string): string | null {
    this.initialize();
    this.repairOwnerChange({ ownerUserId: ownerId, deviceId, publicKeyFingerprint: fingerprint });
    return this.transfers.mayUseIdentity(deviceId, ownerId, fingerprint) ? null : TRANSFERRED_COMPUTER_ENROLLMENT;
  }

  transferredEnrollments(identities: readonly EnrollmentIdentityLookup[]): (string | null)[] {
    if (!identities.length) return [];
    this.initialize();
    for (const identity of identities) this.repairOwnerChange(identity);
    return this.transfers.mayUseIdentities(identities).map(allowed => allowed ? null : TRANSFERRED_COMPUTER_ENROLLMENT);
  }

  async run(operation: TeamDirectoryOperation): Promise<TeamDefinition[]> {
    const fields: Record<TeamDirectoryOperation['action'], string[]> = {
      login_personal: ['actor'], get_default: ['actor'], migrate_personal: ['actor', 'devices'], register_personal: ['actor', 'device'], retire: ['teamId', 'actor'], get: ['teamId'], device: ['deviceId'], email: ['email'], list: ['actor'],
      save: ['actor', 'requestId', 'team', 'create'], move_device: ['actor', 'sourceTeamId', 'teamId', 'deviceId', 'employeeId'],
      invitation: ['invitationId'], index_members: ['teamId', 'emails', 'revision'], rename: ['actor', 'teamId', 'teamName', 'expectedTeamName'],
      transfer_ownership: ['input'], place_unassigned: ['actor', 'device'],
      bring_in_device: ['actor', 'teamId', 'enrollmentOwnerUserId', 'device'],
    };
    if (!operation || typeof operation !== 'object' || !Object.hasOwn(fields, operation.action) ||
        Object.keys(operation).some(key => key !== 'action' && !fields[operation.action].includes(key)))
      throw Error('Invalid team directory operation');
    this.initialize();
    const sql = this.ctx.storage.sql;
    const read = (query: string, ...args: string[]) => [...sql.exec<{ definition: string }>(query, ...args)]
      .map(row => JSON.parse(row.definition) as TeamDefinition);
    switch (operation.action) {
      case 'get_default': {
        const { actor } = operation;
        if (!actor.userId || !actor.email) throw Error('Verified computer registration required');
        // One read snapshot for the mapping and its owned team. A device
        // listing should not queue a write transaction just to read the default.
        return read(`SELECT definition FROM account_teams WHERE owner_user_id = ?
          AND team_id = COALESCE((SELECT team_id FROM account_personal_teams WHERE owner_user_id = ?), ?)`,
          actor.userId, actor.userId, personalTeamId(actor.userId));
      }
      case 'login_personal':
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
            const assigned = read('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ?', device.deviceId);
            if (assigned.length > 1) throw Error('Computer has multiple team assignments');
            if (assigned.some(previous => teamEnrollmentOwner(previous, device.deviceId) !== actor.userId))
              throw Error('Computer team owner differs');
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
          sql.exec('DELETE FROM account_team_devices WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_team_people WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_team_people_revisions WHERE team_id = ?', teamId);
          sql.exec('DELETE FROM account_personal_teams WHERE owner_user_id = ? AND team_id = ?', actor.userId, teamId);
          sql.exec('DELETE FROM account_teams WHERE team_id = ?', teamId);
          // A deleted team's computers return to their enrolling account's Personal Team.
          for (const deviceId of existing.deviceIds) {
            const owner = teamEnrollmentOwner(existing, deviceId);
            const personal = owner ? this.personalTeam(owner) : undefined;
            if (!owner || !personal || personal.deviceIds.includes(deviceId) ||
                [...sql.exec('SELECT 1 FROM account_team_devices WHERE device_id = ?', deviceId)].length) continue;
            this.relocate(deviceId, personal, owner, { deviceId, deviceName: existing.deviceNames?.[deviceId] ?? deviceId,
              employeeId: existing.deviceEmployeeIds?.[deviceId] });
          }
        });
        return [];
      }
      case 'place_unassigned': {
        const { actor, device } = operation;
        if (!actor?.userId || !device?.deviceId || !device.deviceName) throw Error('Verified computer registration required');
        return this.ctx.storage.transactionSync(() => {
          this.repairTeamlessDemo(actor, device);
          if ([...sql.exec('SELECT 1 FROM account_team_devices WHERE device_id = ?', device.deviceId)].length) return [];
          const personal = this.personalTeam(actor.userId);
          return personal ? [this.relocate(device.deviceId, personal, actor.userId, device)] : [];
        });
      }
      case 'bring_in_device': {
        const { actor, teamId, enrollmentOwnerUserId, device } = operation;
        if (!actor?.userId || !enrollmentOwnerUserId || !device?.deviceId || !device.deviceName) return [];
        return this.ctx.storage.transactionSync(() => {
          const target = read('SELECT definition FROM account_teams WHERE team_id = ? AND owner_user_id = ?', teamId, actor.userId)[0];
          if (!target || target.deviceIds.includes(device.deviceId) || target.deviceIds.length >= MAX_TEAM_COMPUTERS ||
              !this.movable(device.deviceId, enrollmentOwnerUserId, teamId)) return [];
          return [this.relocate(device.deviceId, target, enrollmentOwnerUserId, device)];
        });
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
          const selected = new Map(enrollments.map(row => [row.deviceId, row]));
          if (selected.size !== source.deviceIds.length || source.deviceIds.some(deviceId => !selected.has(deviceId))) return [];
          for (const [deviceId, { fingerprint, ownerUserId }] of selected) {
            const assignment = [...sql.exec<{ team_id: string }>('SELECT team_id FROM account_team_devices WHERE device_id = ?', deviceId)];
            if (assignment.length !== 1 || assignment[0].team_id !== teamId || !/^[a-f0-9]{64}$/.test(fingerprint) ||
                typeof ownerUserId !== 'string' || ownerUserId !== teamEnrollmentOwner(source, deviceId) ||
                !this.transfers.mayUseIdentity(deviceId, ownerUserId, fingerprint)) return [];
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
          const enrollmentOwner = teamEnrollmentOwner(source, deviceId);
          const sourceOwners = { ...source.enrollmentOwners };
          delete sourceOwners[deviceId];
          const targetOwners = { ...target.enrollmentOwners };
          if (enrollmentOwner && enrollmentOwner !== target.ownerUserId) targetOwners[deviceId] = enrollmentOwner;
          const remaining: TeamDefinition = { ...source, deviceIds: source.deviceIds.filter(id => id !== deviceId),
            deviceNames: sourceNames, deviceEmployeeIds: sourceEmployees, enrollmentOwners: sourceOwners };
          const destination: TeamDefinition = { ...target, deviceIds: [...target.deviceIds, deviceId],
            deviceNames: { ...target.deviceNames, [deviceId]: name },
            deviceEmployeeIds: { ...target.deviceEmployeeIds, ...(employeeId ? { [deviceId]: employeeId } : {}) },
            enrollmentOwners: targetOwners };
          for (const team of [remaining, destination]) if (!Object.keys(team.enrollmentOwners ?? {}).length) delete team.enrollmentOwners;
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
          // Enrollment owners are server-held; a saved definition keeps the registered ones.
          const kept = Object.entries(read('SELECT definition FROM account_teams WHERE team_id = ?', team.teamId)[0]?.enrollmentOwners ?? {})
            .filter(([deviceId, ownerId]) => team.deviceIds.includes(deviceId) && ownerId !== team.ownerUserId);
          if (kept.length) team.enrollmentOwners = Object.fromEntries(kept);
          else delete team.enrollmentOwners;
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
