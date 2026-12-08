import type { DurableObjectState } from '@cloudflare/workers-types';
import { teamEnrollmentOwner, type EnrollmentIdentityLookup, type TeamDefinition } from './team-access-catalog-shared';
import type { TeamDirectoryActor } from './account-team-directory';

export type TransferReceipt = {
  requestId: string;
  deviceId: string;
  targetTeamId: string;
  recipientEmail: string;
  fingerprint: string;
  status: 'pending' | 'approved';
};
export type Transfer = TransferReceipt & {
  sourceTeamId: string;
  sourceOwnerId: string;
  targetOwnerId: string;
};
export type TransferRequest = Pick<Transfer, 'requestId' | 'deviceId' | 'sourceTeamId' | 'targetTeamId' | 'fingerprint'>;
export type TransferApproval = Pick<TransferReceipt, 'requestId' | 'deviceId' | 'recipientEmail' | 'fingerprint'> & { leaveSourceWithoutManager: boolean };
/** A pending request shown to the source team owner on the transferred computer's row. */
export type PendingTransfer = Pick<Transfer, 'requestId' | 'deviceId' | 'targetTeamId' | 'recipientEmail' | 'fingerprint'> & {
  targetTeamName: string;
  expiresAt: number;
  removesManager: boolean;
};
export type TransferDirectoryOperation =
  | { action: 'request_transfer'; actor: TeamDirectoryActor; input: TransferRequest }
  | { action: 'inspect_transfer' | 'approve_transfer'; actor: TeamDirectoryActor; input: TransferApproval }
  | { action: 'list_pending_transfers'; actor: TeamDirectoryActor; teamId: string }
  | { action: 'decline_transfer'; actor: TeamDirectoryActor; input: Pick<Transfer, 'requestId' | 'deviceId'> }
  | { action: 'register_transferred_computer'; deviceId: string; ownerId: string; fingerprint?: string }
  | { action: 'use_transferred_computer'; deviceId: string; ownerId: string };
export type TransferDirectoryResult = { receipt: TransferReceipt | null } | { transfer: Transfer | null } | { allowed: boolean } |
  { transfers: PendingTransfer[] } | { declined: boolean };

const PENDING_MS = 30 * 60 * 1000;
const RECEIPT_MS = 24 * 60 * 60 * 1000;
type EnrollmentOwner = { owner_id: string; fingerprint: string };
const matchesEnrollmentOwner = (bound: EnrollmentOwner | undefined, ownerId: string, fingerprint?: string) =>
  !bound || bound.owner_id === ownerId && (fingerprint === undefined || bound.fingerprint === fingerprint);
const receipt = ({ requestId, deviceId, targetTeamId, recipientEmail, fingerprint, status }: Transfer): TransferReceipt =>
  ({ requestId, deviceId, targetTeamId, recipientEmail, fingerprint, status });

export class AccountComputerTransfers {
  private initialized = false;
  constructor(private readonly storage: DurableObjectState['storage']) {}

  private database() {
    const sql = this.storage.sql;
    if (!this.initialized) {
      sql.exec('CREATE TABLE IF NOT EXISTS account_computer_transfer_requests (request_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, record TEXT NOT NULL)');
      sql.exec('CREATE INDEX IF NOT EXISTS account_computer_transfer_expiration ON account_computer_transfer_requests(expires_at)');
      sql.exec('CREATE TABLE IF NOT EXISTS account_computer_transfer_owners (device_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, fingerprint TEXT NOT NULL)');
      this.initialized = true;
    }
    return sql;
  }

  private requestRecord(requestId: string, now: number): Transfer | undefined {
    const [row] = [...this.database().exec<{ record: string }>(
      'SELECT record FROM account_computer_transfer_requests WHERE request_id=? AND expires_at>?', requestId, now)];
    return row && JSON.parse(row.record) as Transfer;
  }

  private readTeam(teamId: string): TeamDefinition | undefined {
    const [row] = [...this.database().exec<{ definition: string }>(
      'SELECT definition FROM account_teams WHERE team_id=?', teamId)];
    return row && JSON.parse(row.definition) as TeamDefinition;
  }

  private onlyAssignedTo(deviceId: string, teamId: string): boolean {
    const rows = [...this.database().exec<{ team_id: string }>(
      'SELECT team_id FROM account_team_devices WHERE device_id=?', deviceId)];
    return rows.length === 1 && rows[0].team_id === teamId;
  }

  request(actor: TeamDirectoryActor, input: TransferRequest): TransferReceipt | undefined {
    const sql = this.database();
    const now = Date.now();
    return this.storage.transactionSync(() => {
      const { requestId, deviceId, sourceTeamId, targetTeamId, fingerprint } = input;
      const existing = this.requestRecord(requestId, now);
      if (existing) {
        return existing.targetOwnerId === actor.userId && existing.deviceId === deviceId &&
          existing.sourceTeamId === sourceTeamId && existing.targetTeamId === targetTeamId &&
          existing.fingerprint === fingerprint ? receipt(existing) : undefined;
      }
      const source = this.readTeam(sourceTeamId);
      const target = this.readTeam(targetTeamId);
      if (!source?.ownerUserId || source.ownerUserId === actor.userId || target?.ownerUserId !== actor.userId ||
          !source.deviceIds.includes(deviceId) || target.deviceIds.length >= 50 ||
          !this.onlyAssignedTo(deviceId, sourceTeamId) || !this.mayUseIdentity(deviceId, source.ownerUserId, fingerprint)) return;
      const record: Transfer = { ...input, status: 'pending', sourceOwnerId: source.ownerUserId,
        targetOwnerId: actor.userId, recipientEmail: actor.email };
      sql.exec('DELETE FROM account_computer_transfer_requests WHERE expires_at<=?', now);
      sql.exec('INSERT INTO account_computer_transfer_requests(request_id,expires_at,record) VALUES (?,?,?)',
        requestId, now + PENDING_MS, JSON.stringify(record));
      return receipt(record);
    });
  }

  approval(actor: TeamDirectoryActor, input: TransferApproval): Transfer | undefined {
    const record = this.requestRecord(input.requestId, Date.now());
    return record?.sourceOwnerId === actor.userId && record.deviceId === input.deviceId &&
      record.recipientEmail === input.recipientEmail && record.fingerprint === input.fingerprint ? record : undefined;
  }

  /** Unexpired pending requests for computers still in this team, visible only to its owner. */
  pending(actor: TeamDirectoryActor, teamId: string): PendingTransfer[] {
    const source = this.readTeam(teamId);
    if (!source?.ownerUserId || source.ownerUserId !== actor.userId) return [];
    const rows = [...this.database().exec<{ record: string; expires_at: number }>(
      'SELECT record,expires_at FROM account_computer_transfer_requests WHERE expires_at>? ORDER BY expires_at', Date.now())];
    return rows.map(row => ({ record: JSON.parse(row.record) as Transfer, expiresAt: row.expires_at }))
      .filter(({ record }) => record.status === 'pending' && record.sourceTeamId === teamId &&
        record.sourceOwnerId === actor.userId && source.deviceIds.includes(record.deviceId))
      .slice(0, 50)
      .map(({ record, expiresAt }) => ({
        requestId: record.requestId, deviceId: record.deviceId, targetTeamId: record.targetTeamId,
        targetTeamName: this.readTeam(record.targetTeamId)?.teamName ?? 'another team',
        recipientEmail: record.recipientEmail, fingerprint: record.fingerprint, expiresAt,
        removesManager: source.managerDeviceId === record.deviceId,
      }));
  }

  /** The source owner refuses a pending request; nothing about either team changes. */
  decline(actor: TeamDirectoryActor, input: Pick<Transfer, 'requestId' | 'deviceId'>): boolean {
    const sql = this.database();
    return this.storage.transactionSync(() => {
      const record = this.requestRecord(input.requestId, Date.now());
      if (record?.status !== 'pending' || record.sourceOwnerId !== actor.userId || record.deviceId !== input.deviceId) return false;
      sql.exec('DELETE FROM account_computer_transfer_requests WHERE request_id=?', input.requestId);
      return true;
    });
  }

  approve(actor: TeamDirectoryActor, input: TransferApproval): TransferReceipt | undefined {
    const sql = this.database();
    const now = Date.now();
    return this.storage.transactionSync(() => {
      const prior = this.approval(actor, input);
      if (!prior) return;
      if (prior.status === 'approved') return receipt(prior);
      const record = this.requestRecord(input.requestId, now);
      if (!record) return;
      const { deviceId, sourceTeamId, targetTeamId, targetOwnerId, fingerprint } = record;
      const source = this.readTeam(sourceTeamId);
      const target = this.readTeam(targetTeamId);
      if (source?.ownerUserId !== actor.userId || target?.ownerUserId !== targetOwnerId ||
          !source.deviceIds.includes(deviceId) || target.deviceIds.includes(deviceId) || target.deviceIds.length >= 50 ||
          !this.onlyAssignedTo(deviceId, sourceTeamId) || !this.mayUseIdentity(deviceId, actor.userId, fingerprint) ||
          (source.managerDeviceId === deviceId && !input.leaveSourceWithoutManager)) return;

      const name = source.deviceNames?.[deviceId] ?? deviceId;
      const employeeId = source.deviceEmployeeIds?.[deviceId];
      source.deviceIds = source.deviceIds.filter(id => id !== deviceId);
      if (source.deviceNames) delete source.deviceNames[deviceId];
      if (source.deviceEmployeeIds) delete source.deviceEmployeeIds[deviceId];
      if (source.enrollmentOwners) delete source.enrollmentOwners[deviceId];
      if (source.managerDeviceId === deviceId) {
        delete source.managerDeviceId;
        delete source.managerEmployeeId;
        delete source.managerMailboxEmail;
        source.managerName = source.teamName;
        source.managerEmail = actor.email;
      }
      target.deviceIds.push(deviceId);
      target.deviceNames = { ...target.deviceNames, [deviceId]: name };
      if (employeeId) target.deviceEmployeeIds = { ...target.deviceEmployeeIds, [deviceId]: employeeId };
      sql.exec('UPDATE account_teams SET definition=? WHERE team_id=?', JSON.stringify(source), sourceTeamId);
      sql.exec('UPDATE account_teams SET definition=? WHERE team_id=?', JSON.stringify(target), targetTeamId);
      sql.exec('UPDATE account_team_devices SET team_id=? WHERE team_id=? AND device_id=?', targetTeamId, sourceTeamId, deviceId);
      this.assignEnrollmentOwner(deviceId, targetOwnerId, fingerprint);
      record.status = 'approved';
      sql.exec('UPDATE account_computer_transfer_requests SET record=?,expires_at=? WHERE request_id=?',
        JSON.stringify(record), now + RECEIPT_MS, input.requestId);
      return receipt(record);
    });
  }

  /** Called in the caller's directory transaction, after checking the original enrollment. */
  assignEnrollmentOwner(deviceId: string, ownerId: string, fingerprint: string) {
    this.database().exec(
      'INSERT INTO account_computer_transfer_owners(device_id,owner_id,fingerprint) VALUES (?,?,?) ON CONFLICT(device_id) DO UPDATE SET owner_id=excluded.owner_id,fingerprint=excluded.fingerprint',
      deviceId, ownerId, fingerprint);
  }

  /** Repairs a binding an owner change wrote to the new owner, back to the computer's own enrollment. */
  restoreOwnerChangeBinding(deviceId: string, teamOwnerId: string, enrollmentOwnerId: string, fingerprint: string): boolean {
    const sql = this.database();
    const [bound] = [...sql.exec<EnrollmentOwner>(
      'SELECT owner_id,fingerprint FROM account_computer_transfer_owners WHERE device_id=?', deviceId)];
    if (!bound || bound.owner_id !== teamOwnerId || bound.fingerprint !== fingerprint) return false;
    sql.exec('UPDATE account_computer_transfer_owners SET owner_id=? WHERE device_id=?', enrollmentOwnerId, deviceId);
    return true;
  }

  mayUseIdentity(deviceId: string, ownerId: string, fingerprint?: string): boolean {
    const [bound] = [...this.database().exec<EnrollmentOwner>(
      'SELECT owner_id,fingerprint FROM account_computer_transfer_owners WHERE device_id=?', deviceId)];
    return matchesEnrollmentOwner(bound, ownerId, fingerprint);
  }

  mayUseIdentities(identities: readonly EnrollmentIdentityLookup[]): boolean[] {
    if (!identities.length) return [];
    const deviceIds = [...new Set(identities.map(identity => identity.deviceId))];
    const rows = this.database().exec<EnrollmentOwner & { device_id: string }>(
      `SELECT device_id,owner_id,fingerprint FROM account_computer_transfer_owners WHERE device_id IN (${deviceIds.map(() => '?').join(',')})`,
      ...deviceIds);
    const owners = new Map([...rows].map(row => [row.device_id, row]));
    return identities.map(({ deviceId, ownerUserId, publicKeyFingerprint }) =>
      matchesEnrollmentOwner(owners.get(deviceId), ownerUserId, publicKeyFingerprint));
  }

  mayRegister(deviceId: string, ownerId: string, fingerprint?: string): boolean {
    const sql = this.database();
    const [bound] = [...sql.exec<{ fingerprint: string }>(
      'SELECT fingerprint FROM account_computer_transfer_owners WHERE device_id=?', deviceId)];
    if (bound && (!fingerprint || !this.mayUseIdentity(deviceId, ownerId, fingerprint))) return false;
    // A team computer re-registers under the account that enrolled it, which an owner change keeps.
    return [...sql.exec<{ definition: string }>(
      'SELECT t.definition FROM account_team_devices d JOIN account_teams t ON d.team_id=t.team_id WHERE d.device_id=?', deviceId)]
      .every(row => teamEnrollmentOwner(JSON.parse(row.definition) as TeamDefinition, deviceId) === ownerId);
  }
}
