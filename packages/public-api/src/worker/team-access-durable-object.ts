/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers';
import type { TeamDefinition } from './team-access-catalog';
import { existingLegacyAccount, type LegacyAccountBindings } from './team-access-legacy-exact';
import {
  TeamAccessState,
  TeamPolicyError,
  type InvitationConversationOperation,
  type TeamRealtimeVoicePreferenceOperation,
} from './team-access-state';

/** Private namespace RPC wrapper over the original state, with no public route. */
export class TeamAccessDurableObject extends DurableObject {
  // The Workers RPC base and the original policy use different declaration packages
  // for the same runtime context. Keep that compatibility adaptation at this boundary.
  private readonly policyState = new TeamAccessState(
    this.ctx as unknown as ConstructorParameters<typeof TeamAccessState>[0],
    email => existingLegacyAccount(this.env as LegacyAccountBindings, email)
  );

  fetch(request: Request) {
    return this.policyState.fetch(request);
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
