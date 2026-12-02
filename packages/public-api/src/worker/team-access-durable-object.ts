/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers';
import { accountTeamDirectory, type TeamDefinition } from './team-access-catalog';
import type { TeamAccessEnv } from './team-access-state';
import { AccountTeamDirectory, type TeamDirectoryActor, type TeamDirectoryOperation } from './account-team-directory';
import type { TransferApproval, TransferRequest } from './account-computer-transfers';
import {
  TeamAccessState,
  TeamPolicyError,
  type InvitationConversationOperation,
  type TeamRealtimeVoicePreferenceOperation,
  type TeamAccountPoolOperation,
  type TeamTaskIdOperation,
} from './team-access-state';

/** Private namespace RPC wrapper over the original state, with no public route. */
export class TeamAccessDurableObject extends DurableObject {
  private readonly accountDirectory = new AccountTeamDirectory(this.ctx as unknown as ConstructorParameters<typeof AccountTeamDirectory>[0]);
  directory(operation: TeamDirectoryOperation) { return this.accountDirectory.run(operation); }
  retiredEnrollment(ownerId: string, deviceId: string) { return this.accountDirectory.retiredEnrollment(ownerId, deviceId); }
  requestComputerTransfer(actor: TeamDirectoryActor, input: TransferRequest) {
    return this.accountDirectory.computerTransfers().request(actor, input);
  }
  computerTransferApproval(actor: TeamDirectoryActor, input: TransferApproval) {
    return this.accountDirectory.computerTransfers().approval(actor, input);
  }
  approveComputerTransfer(actor: TeamDirectoryActor, input: TransferApproval) {
    return this.accountDirectory.computerTransfers().approve(actor, input);
  }
  computerMayUseIdentity(deviceId: string, ownerId: string, fingerprint?: string) {
    return this.accountDirectory.computerTransfers().mayUseIdentity(deviceId, ownerId, fingerprint);
  }
  computerEnrollmentAllowed(deviceId: string, ownerId: string, fingerprint: string) {
    return !this.accountDirectory.retiredEnrollment(ownerId, deviceId) && this.computerMayUseIdentity(deviceId, ownerId, fingerprint);
  }
  computerMayRegister(deviceId: string, ownerId: string, fingerprint?: string) {
    return this.accountDirectory.computerTransfers().mayRegister(deviceId, ownerId, fingerprint);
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

  async updateInvitationConversation(
    team: TeamDefinition,
    operation: InvitationConversationOperation
  ) {
    try {
      return {
        ok: true as const,
        conversation: await this.policyState.updateInvitationConversation(team, operation),
      };
    } catch (error) {
      // RPC transports do not preserve custom Error prototypes or status properties.
      if (error instanceof TeamPolicyError)
        return { ok: false as const, status: error.status, message: error.message };
      throw error;
    }
  }
}
