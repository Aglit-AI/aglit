import type { DurableObjectState } from '@cloudflare/workers-types';
import type { TeamDefinition } from './team-access-catalog-shared';
import { PERSONAL_TEAM_NAME } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { createHash } from 'node:crypto';

export const personalTeamId = (ownerUserId: string) => `personal:${createHash('sha256').update(ownerUserId).digest('hex')}`;

export type TeamDirectoryActor = { userId: string; email: string };
export type TeamDirectoryOperation =
  | { action: 'migrate_personal'; actor: TeamDirectoryActor; devices: { deviceId: string; deviceName: string }[] }
  | { action: 'register_personal'; actor: TeamDirectoryActor; device: { deviceId: string; deviceName: string } }
  | { action: 'get'; teamId: string }
  | { action: 'device'; deviceId: string }
  | { action: 'list'; actor: TeamDirectoryActor }
  | { action: 'email'; email: string }
  | { action: 'save'; actor: TeamDirectoryActor; requestId: string; team: TeamDefinition; requirePersonal?: boolean }
  | { action: 'move_device'; actor: TeamDirectoryActor; sourceTeamId: string; teamId: string; deviceId: string; employeeId?: string }
  | { action: 'index_members'; teamId: string; emails: string[] };

/** A discovery directory. Every device or policy read still authorizes current membership. */
export class AccountTeamDirectory {
  private initialized = false;
  constructor(private readonly ctx: DurableObjectState) {}
  private initialize() {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS account_teams (team_id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, definition TEXT NOT NULL, request_id TEXT NOT NULL)');
    sql.exec('CREATE INDEX IF NOT EXISTS account_teams_owner ON account_teams(owner_user_id, team_id)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_devices (team_id TEXT NOT NULL, device_id TEXT NOT NULL, PRIMARY KEY(team_id, device_id))');
    sql.exec('CREATE INDEX IF NOT EXISTS account_team_devices_device ON account_team_devices(device_id, team_id)');
    sql.exec('CREATE TABLE IF NOT EXISTS account_team_people (team_id TEXT NOT NULL, email TEXT NOT NULL, PRIMARY KEY(team_id, email))');
    sql.exec('CREATE INDEX IF NOT EXISTS account_team_people_email ON account_team_people(email, team_id)');
    this.initialized = true;
  }
  async run(operation: TeamDirectoryOperation): Promise<TeamDefinition[]> {
    const fields: Record<TeamDirectoryOperation['action'], string[]> = {
      migrate_personal: ['actor', 'devices'], register_personal: ['actor', 'device'], get: ['teamId'], device: ['deviceId'], email: ['email'], list: ['actor'],
      save: ['actor', 'requestId', 'team', 'requirePersonal'], move_device: ['actor', 'sourceTeamId', 'teamId', 'deviceId', 'employeeId'],
      index_members: ['teamId', 'emails'],
    };
    if (!operation || typeof operation !== 'object' || !Object.hasOwn(fields, operation.action) ||
        Object.keys(operation).some(key => key !== 'action' && !fields[operation.action].includes(key)))
      throw Error('Invalid team directory operation');
    this.initialize();
    const sql = this.ctx.storage.sql;
    const read = (query: string, ...args: string[]) => [...sql.exec<{ definition: string }>(query, ...args)]
      .map(row => JSON.parse(row.definition) as TeamDefinition);
    switch (operation.action) {
      case 'register_personal':
      case 'migrate_personal': {
        const { actor } = operation;
        const migrating = operation.action === 'migrate_personal';
        const devices = operation.action === 'migrate_personal' ? operation.devices : [operation.device];
        if (!actor.userId || !actor.email || !Array.isArray(devices) || devices.length > 1000 ||
            devices.some(device => !device.deviceId || !device.deviceName))
          throw Error('Verified computer registration required');
        return this.ctx.storage.transactionSync(() => {
          const teamId = personalTeamId(actor.userId);
          const existing = read('SELECT definition FROM account_teams WHERE team_id = ?', teamId)[0];
          if (existing && (existing.ownerUserId !== actor.userId || existing.kind !== 'personal'))
            throw Error('Personal Team identity conflict');
          const team: TeamDefinition = existing ?? {
            kind: 'personal', ownerUserId: actor.userId, teamId, teamName: PERSONAL_TEAM_NAME,
            companyId: `account:${actor.userId}`,
            managerName: PERSONAL_TEAM_NAME, managerEmail: actor.email.trim().toLowerCase(),
            deviceIds: [], initialAdmins: [actor.email.trim().toLowerCase()],
          };
          if (migrating && team.ownerRegistrationVersion === 1) return [team];
          for (const device of devices) {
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
      case 'get': return read('SELECT definition FROM account_teams WHERE team_id = ?', operation.teamId);
      case 'device': return read('SELECT t.definition FROM account_teams t JOIN account_team_devices d ON d.team_id = t.team_id WHERE d.device_id = ? ORDER BY t.team_id LIMIT 101', operation.deviceId);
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
              target.deviceIds.length >= 50 || source.managerDeviceId === deviceId && source.kind !== 'personal')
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
        if (emails.length > 250) throw Error('Team directory member limit exceeded');
        this.ctx.storage.transactionSync(() => {
          sql.exec('DELETE FROM account_team_people WHERE team_id = ?', operation.teamId);
          for (const email of emails) sql.exec('INSERT INTO account_team_people(team_id,email) VALUES (?,?)', operation.teamId, email);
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
          const definition = JSON.stringify(team);
          const existing = [...sql.exec<{ owner_user_id: string; request_id: string; definition: string }>(
            'SELECT owner_user_id, request_id, definition FROM account_teams WHERE team_id = ?', team.teamId)][0];
          if (existing && existing.owner_user_id !== actor.userId) throw Error('Team account owner differs');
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
            if (operation.requirePersonal && (assigned.length !== 1 || assigned[0].teamId !== personalTeamId(actor.userId)))
              throw Error('Computer is no longer assigned to Personal Team');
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
