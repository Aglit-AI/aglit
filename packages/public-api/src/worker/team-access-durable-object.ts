/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers';
import {
  accountTeamDirectory,
  type EnrollmentTransferOperation,
  type EnrollmentTransferResult,
  type TeamDefinition,
} from './team-access-catalog';
import { MAX_ENROLLMENT_CHECK_BATCH } from './team-access-catalog-shared';
import type { TeamAccessEnv } from './team-access-state';
import { AccountTeamDirectory, type TeamDirectoryOperation } from './account-team-directory';
import type { TransferDirectoryOperation, TransferDirectoryResult } from './account-computer-transfers';
import {
  TeamAccessState,
  TeamPolicyError,
  type TeamRealtimeVoicePreferenceOperation,
  type TeamAccountPoolOperation,
  type TeamTaskIdOperation,
  type TaskSlotOperation,
} from './team-access-state';

/** How long an invited account keeps its reserved identity before nobody has claimed it. */
export const INVITED_ACCOUNT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The identity reserved for an invited address before that person has ever signed in.
 *
 * It carries no access of its own: team access is accepted membership, which only the
 * invited person can create from an authenticated session. This record exists so the
 * sign-in that follows lands on the same account, and so the team's administrators can
 * see that the identity is there.
 */
export type InvitedAccountRecord = {
  email: string;
  userId: string;
  /** Who invited the person, and to which team, for the roster and the access audit. */
  invitedBy?: string;
  teamId?: string;
  companyId?: string;
  invitedAt?: string;
  /** An unclaimed reservation past this moment is discarded; see pendingAccount. */
  expiresAt?: number;
};

/** Private namespace RPC wrapper over the original state, with no public route. */
export class TeamAccessDurableObject extends DurableObject {
  /**
   * Reserve, read or claim the identity held for one invited address.
   *
   * An unclaimed reservation expires, so whoever owns that address next inherits
   * nothing: they sign up to a new account with a new identifier. A repeat invitation
   * renews the window and keeps the identifier already promised to the address.
   */
  async pendingAccount(
    email: string,
    action: 'reserve' | 'lookup' | 'activate' | 'read',
    expectedId?: string,
    invitation?: { invitedBy?: string; teamId?: string; companyId?: string }
  ) {
    return this.ctx.storage.transaction(async transaction => {
      const stored = await transaction.get<InvitedAccountRecord>('pending-account');
      if (stored && stored.email !== email) throw Error('Pending account mismatch');
      const expired = stored !== undefined && stored.expiresAt !== undefined && stored.expiresAt <= Date.now();
      if (stored && expired) await transaction.delete('pending-account');
      let record = expired ? undefined : stored;
      // Reservations written before this record had an expiry start their window now,
      // rather than keeping the address promised to an invitation nobody answered.
      if (record && record.expiresAt === undefined && action !== 'activate') {
        record = { ...record, expiresAt: Date.now() + INVITED_ACCOUNT_LIFETIME_MS };
        await transaction.put('pending-account', record);
      }
      if (action === 'activate') {
        if (record?.userId === expectedId && record) await transaction.delete('pending-account');
        return null;
      }
      if (action === 'read') return record ?? null;
      if (action === 'lookup') return record?.userId ?? null;
      const userId = record?.userId ?? crypto.randomUUID();
      await transaction.put('pending-account', {
        ...record,
        email,
        userId,
        ...(invitation?.invitedBy ? { invitedBy: invitation.invitedBy } : {}),
        ...(invitation?.teamId ? { teamId: invitation.teamId } : {}),
        ...(invitation?.companyId ? { companyId: invitation.companyId } : {}),
        invitedAt: record?.invitedAt ?? new Date().toISOString(),
        expiresAt: Date.now() + INVITED_ACCOUNT_LIFETIME_MS,
      } satisfies InvitedAccountRecord);
      return userId;
    });
  }

  async readNewChatProject(employeeId: string) {
    const entries = await this.ctx.storage.get<string>(['new-chat:overall', `new-chat:employee:${employeeId}`]);
    const overallProjectId = entries.get('new-chat:overall') ?? null;
    const employeeProjectId = entries.get(`new-chat:employee:${employeeId}`) ?? null;
    // Names let the composer show the remembered project while the catalog is unreachable.
    const names = await this.ctx.storage.get<string>([overallProjectId, employeeProjectId]
      .filter((id): id is string => !!id).map(id => `new-chat:name:${id}`));
    return {
      overallProjectId,
      employeeProjectId,
      overallProjectName: overallProjectId ? names.get(`new-chat:name:${overallProjectId}`) ?? null : null,
      employeeProjectName: employeeProjectId ? names.get(`new-chat:name:${employeeProjectId}`) ?? null : null,
    };
  }

  async saveNewChatProject(employeeId: string, projectId: string, projectName?: string) {
    await this.ctx.storage.put({
      'new-chat:overall': projectId,
      [`new-chat:employee:${employeeId}`]: projectId,
      ...(projectName ? { [`new-chat:name:${projectId}`]: projectName } : {}),
    });
  }

  private readonly accountDirectory = new AccountTeamDirectory(this.ctx as unknown as ConstructorParameters<typeof AccountTeamDirectory>[0]);
  async directory(
    operation: TeamDirectoryOperation | TransferDirectoryOperation | EnrollmentTransferOperation
  ): Promise<TeamDefinition[] | TransferDirectoryResult | EnrollmentTransferResult> {
    switch (operation.action) {
      // Workers deployed from a build before 62ca632930 still send the old name
      // until every Public API Worker runs the same build.
      case 'read_enrollment_retirements':
      case 'read_enrollment_transfers': {
        const { identities } = operation;
        if (!Array.isArray(identities) || identities.length > MAX_ENROLLMENT_CHECK_BATCH) {
          throw Error('Invalid enrollment check batch');
        }
        for (const identity of identities) {
          if (!identity || typeof identity.ownerUserId !== 'string' || !identity.ownerUserId ||
              typeof identity.deviceId !== 'string' || !identity.deviceId ||
              typeof identity.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(identity.publicKeyFingerprint)) {
            throw Error('Invalid enrollment check batch');
          }
        }
        return { blocked: this.accountDirectory.transferredEnrollments(identities) };
      }
      case 'request_transfer':
        return { receipt: this.accountDirectory.computerTransfers().request(operation.actor, operation.input) ?? null };
      case 'inspect_transfer':
        return { transfer: this.accountDirectory.computerTransfers().approval(operation.actor, operation.input) ?? null };
      case 'approve_transfer':
        return { receipt: this.accountDirectory.computerTransfers().approve(operation.actor, operation.input) ?? null };
      case 'list_pending_transfers':
        return { transfers: this.accountDirectory.computerTransfers().pending(operation.actor, operation.teamId) };
      case 'decline_transfer':
        return { declined: this.accountDirectory.computerTransfers().decline(operation.actor, operation.input) };
      case 'register_transferred_computer':
        return { allowed: this.accountDirectory.computerTransfers().mayRegister(operation.deviceId, operation.ownerId, operation.fingerprint) };
      case 'use_transferred_computer':
        return { allowed: this.accountDirectory.computerTransfers().mayUseIdentity(operation.deviceId, operation.ownerId) };
      default:
        return this.accountDirectory.run(operation);
    }
  }
  invitationId(teamId: string) {
    return this.accountDirectory.invitationId(teamId);
  }
  /** Same check under its pre-62ca632930 RPC name, for Workers not yet on this build. */
  retiredEnrollment(ownerId: string, deviceId: string, fingerprint?: string) {
    return fingerprint ? this.accountDirectory.transferredEnrollment(ownerId, deviceId, fingerprint) : null;
  }
  transferredEnrollment(ownerId: string, deviceId: string, fingerprint: string) {
    return this.accountDirectory.transferredEnrollment(ownerId, deviceId, fingerprint);
  }
  /** The computer's teams and its transfer check in one call, for device-signed requests. */
  async deviceEnrollment(deviceId: string, ownerId: string, fingerprint: string) {
    if (typeof deviceId !== 'string' || !deviceId || typeof ownerId !== 'string' || !ownerId ||
        typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('Invalid enrollment check');
    const blocked = this.accountDirectory.transferredEnrollment(ownerId, deviceId, fingerprint);
    return { teams: await this.accountDirectory.run({ action: 'device', deviceId }), blocked };
  }
  async alarm() {
    const record = await this.ctx.storage.get<{ teamId: string; actor: { userId: string; email: string } }>('pending-directory-retirement');
    if (!record) return;
    // Keep a recovery attempt scheduled even if the directory is unavailable
    // longer than the platform's automatic alarm retry window.
    await this.ctx.storage.setAlarm(Date.now() + 60000);
    await accountTeamDirectory(this.env as TeamAccessEnv, {action: 'retire', ...record});
    await this.ctx.storage.delete('pending-directory-retirement');
    await this.ctx.storage.deleteAlarm();
  }
  async existingPolicy() { return this.ctx.storage.get('policy'); }
  // The Workers RPC base and the original policy use different declaration packages
  // for the same runtime context. Keep that compatibility adaptation at this boundary.
  private readonly policyState = new TeamAccessState(
    this.ctx as unknown as ConstructorParameters<typeof TeamAccessState>[0]
  );

  fetch(request: Request) {
    return this.policyState.fetch(request);
  }

  async accountPool(team: TeamDefinition, operation: TeamAccountPoolOperation) {
    try {
      return { ok: true as const, value: await this.policyState.accountPool(team, operation) };
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return { ok: false as const, status: error.status, message: error.message };
      throw error;
    }
  }

  async taskSlot(team: TeamDefinition, operation: TaskSlotOperation) {
    try {
      return { ok: true as const, value: await this.policyState.taskSlot(team, operation) };
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return { ok: false as const, status: error.status, message: error.message };
      throw error;
    }
  }

  async taskIds(team: TeamDefinition, operation: TeamTaskIdOperation) {
    try {
      return { ok: true as const, value: await this.policyState.taskIds(team, operation) };
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return { ok: false as const, status: error.status, message: error.message };
      throw error;
    }
  }

  /** Private namespace RPC only. No public route or caller-supplied role is added. */
  async updateRealtimeVoicePreference(
    team: TeamDefinition,
    operation: TeamRealtimeVoicePreferenceOperation
  ) {
    try {
      return { ok: true as const, preference: await this.policyState.updateRealtimeVoicePreference(team, operation) };
    } catch (error) {
      if (error instanceof TeamPolicyError)
        return { ok: false as const, status: error.status, message: error.message };
      throw error;
    }
  }
}
