import type { TeamDefinition } from './team-access-catalog';
import type { InvitationBootstrapPolicy } from './team-access-bootstrap';
import {
  requestTeamPolicy,
  TeamPolicyError,
  type TeamAccessEnv,
  type InvitationConversationOperation,
  type InvitationConversationResult,
} from './team-access-state';

type PrivateConversationStub = {
  updateInvitationConversation(
    team: TeamDefinition,
    operation: InvitationConversationOperation
  ): Promise<
    | { ok: true; conversation: InvitationConversationResult }
    | { ok: false; status: 400 | 403 | 409; message: string }
  >;
};

/** Server caller supplies the authenticated inviter, never a body-selected actor. */
export function invitationBootstrapPolicy(
  env: TeamAccessEnv,
  team: TeamDefinition,
  authenticatedInviterEmail: string
): InvitationBootstrapPolicy {
  if (!env.TEAM_ACCESS_STATE) throw new Error('Consistent team access storage unavailable');
  const namespace = env.TEAM_ACCESS_STATE;
  const stub = namespace.get(
    namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)
  ) as unknown as PrivateConversationStub;
  return {
    read: () => requestTeamPolicy(env, team, { action: 'view', email: authenticatedInviterEmail }),
    updateInvitationConversation: async (definition, operation) => {
      if (
        definition.companyId !== team.companyId ||
        definition.teamId !== team.teamId ||
        operation.email !== authenticatedInviterEmail
      )
        throw new Error('Mismatched authenticated invitation policy context');
      const result = await stub.updateInvitationConversation(team, operation);
      if (result.ok === false) throw new TeamPolicyError(result.message, result.status);
      return result.conversation;
    },
  };
}
