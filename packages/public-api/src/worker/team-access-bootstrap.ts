import type { CallToolResult, P1ChatInput } from '@aglit-ai/types';
import type { TeamDefinition } from './team-access-catalog';
import generatedWorkspaces from './generated-enterprise-workspaces.json';
import {
  applyTeamOperation,
  TeamPolicyError,
  type InvitationConversation,
  type InvitationConversationResult,
  type InvitationConversationOperation,
  type InvitationConversationScope,
  type TeamPolicy,
} from './team-access-state';

// Audit fields are the common tool envelope, separate from the generated action input.
type SendMessage = Extract<P1ChatInput, { action: 'send_message'; message: string }> & {
  x_aglit_ai_tool_reason: string;
  x_aglit_ai_risk_score: number;
};
export type PersistedInvitationChat = InvitationConversationScope & {
  sessionId: string;
  taskId: string;
  ticketId: string;
  welcomeClientMessageId: string;
  welcomeReady: boolean;
};
/** The owning authenticated device bridge supplies these operations after its normal access checks. */
export interface InvitationBootstrapRuntime {
  deliverEmail?(
    scope: InvitationConversationScope,
    sessionId: string,
    deliveryAttempt: string
  ): Promise<{ delivery: 'sent' | 'failed' | 'uncertain'; error?: string }>;
  authorizeTarget(actorEmail: string, scope: InvitationConversationScope): Promise<void>;
  /** Null means no session/history exists. Incomplete linking must return a record or throw, never null. */
  readPersistedChat(
    scope: InvitationConversationScope,
    sessionId: string
  ): Promise<PersistedInvitationChat | null>;
  executeChat(scope: InvitationConversationScope, input: SendMessage): Promise<CallToolResult>;
  /** Optional native persistence initializer. It writes the welcome through existing chat/task services without inference or tools. */
  preparePersistedChat?(
    scope: InvitationConversationScope,
    reservation: InvitationConversation
  ): Promise<void>;
}
export interface InvitationBootstrapPolicy {
  read(): Promise<TeamPolicy>;
  updateInvitationConversation(
    team: TeamDefinition,
    operation: InvitationConversationOperation
  ): Promise<InvitationConversationResult>;
}

/** Trusted server catalog input, never a public action parameter or an authorization grant. */
export type InvitationBootstrapWorkspace = {
  companyId: string;
  workspaceId: string;
  employeeTeams?: Array<{ id: string; managerDeviceId: string }>;
  deviceAssignments?: Array<{ agentId: string; primaryLaptopDeviceId: string }>;
  retiredEmployeeDeviceIds?: string[];
};

export function resolveInvitationConversationScope(
  team: TeamDefinition,
  recipientEmail: string,
  catalog: readonly InvitationBootstrapWorkspace[] = generatedWorkspaces.workspaces
): InvitationConversationScope {
  const matches = catalog.flatMap(workspace =>
    workspace.companyId === team.companyId
      ? (workspace.employeeTeams ?? [])
          .filter(entry => entry.id === team.teamId)
          .map(entry => ({ workspace, employeeTeam: entry }))
      : []
  );
  if (matches.length !== 1)
    throw new TeamPolicyError('Canonical invitation team target unavailable', 409);
  const { workspace, employeeTeam } = matches[0];
  const deviceId = employeeTeam.managerDeviceId;
  const assignments = (workspace.deviceAssignments ?? []).filter(
    entry => entry.primaryLaptopDeviceId === deviceId
  );
  if (
    !workspace.workspaceId?.trim() ||
    !team.deviceIds.includes(deviceId) ||
    workspace.retiredEmployeeDeviceIds?.includes(deviceId) ||
    assignments.length !== 1 ||
    !assignments[0].agentId?.trim()
  )
    throw new TeamPolicyError('Canonical invitation employee target unavailable', 409);
  return {
    companyId: team.companyId,
    teamId: team.teamId,
    recipientEmail,
    workspaceId: workspace.workspaceId,
    deviceId,
    agentId: assignments[0].agentId,
  };
}

function verifyReadback(chat: PersistedInvitationChat, reservation: InvitationConversation) {
  for (const key of [
    'companyId',
    'teamId',
    'recipientEmail',
    'deviceId',
    'agentId',
    'workspaceId',
    'sessionId',
  ] as const) {
    if (chat[key] !== reservation[key])
      throw new TeamPolicyError('Mismatched persisted invitation chat', 409);
  }
  if (
    !chat.taskId?.trim() ||
    !chat.ticketId?.trim() ||
    chat.welcomeClientMessageId !== `invitation:${reservation.invitationId}`
  )
    throw new TeamPolicyError('Invitation chat readback incomplete or unrelated', 409);
  if (
    reservation.state === 'ready' &&
    (chat.taskId !== reservation.taskId || chat.ticketId !== reservation.ticketId)
  )
    throw new TeamPolicyError('Mismatched persisted invitation task', 409);
}

/** Server-only glue: no new route/tool, provider implementation or conversation store. */
export async function bootstrapInvitationConversation(options: {
  actorEmail: string;
  team: TeamDefinition;
  scope: InvitationConversationScope;
  policy: InvitationBootstrapPolicy;
  runtime: InvitationBootstrapRuntime;
  /** Internal test/owner injection only; production uses the generated catalog. */
  catalog?: readonly InvitationBootstrapWorkspace[];
}): Promise<InvitationConversation> {
  const { team, scope, policy, runtime } = options;
  const actorEmail = options.actorEmail.trim().toLowerCase();
  const current = await policy.read();
  // Require the actual authenticated inviter's current administrator authority before history reads.
  if (
    !current.members.some(
      member =>
        member.email === actorEmail && member.status === 'accepted' && member.role === 'team_admin'
    )
  )
    throw new TeamPolicyError('Accepted team administrator required');
  applyTeamOperation(current, team, { action: 'view', email: actorEmail });
  const member = current.members.find(entry => entry.email === scope.recipientEmail);
  if (!member?.invitationId || member.status === 'revoked')
    throw new TeamPolicyError('Current explicit invitation required', 409);
  const canonicalScope = resolveInvitationConversationScope(team, member.email, options.catalog);
  for (const key of Object.keys(canonicalScope) as Array<keyof InvitationConversationScope>) {
    if (scope[key] !== canonicalScope[key])
      throw new TeamPolicyError('Mismatched canonical invitation target', 409);
  }
  await runtime.authorizeTarget(actorEmail, scope);
  const attempt = member.conversation?.attempt ?? crypto.randomUUID();
  const operation: InvitationConversationOperation = {
    action: 'reserve',
    email: actorEmail,
    invitationId: member.invitationId,
    attempt,
    scope,
  };
  let reservation: InvitationConversation;
  try {
    reservation = await policy.updateInvitationConversation(team, operation);
  } catch (error) {
    // Two first callers can observe no reservation. Adopt only the transaction winner's
    // persisted attempt, and revalidate generation/scope/authority through the same state method.
    if (!(error instanceof TeamPolicyError) || error.status !== 409) throw error;
    const latest = (await policy.read()).members.find(
      entry => entry.email === scope.recipientEmail
    );
    if (latest?.invitationId !== operation.invitationId || !latest.conversation) throw error;
    operation.attempt = latest.conversation.attempt;
    reservation = await policy.updateInvitationConversation(team, operation);
  }
  if (runtime.preparePersistedChat) {
    // Native preparation is append-idempotent and repairs an interrupted task/config write.
    // Revalidate the durable generation before every repair, including after a lost response.
    await runtime.authorizeTarget(actorEmail, scope);
    await policy.updateInvitationConversation(team, operation);
    await runtime.preparePersistedChat(scope, reservation);
    const persisted = await runtime.readPersistedChat(scope, reservation.sessionId);
    if (!persisted) throw new TeamPolicyError('Invitation chat is preparing', 409);
    verifyReadback(persisted, reservation);
    if (!persisted.welcomeReady) throw new TeamPolicyError('Invitation welcome is preparing', 409);
    await runtime.authorizeTarget(actorEmail, scope);
    return policy.updateInvitationConversation(team, {
      ...operation,
      action: 'complete',
      sessionId: persisted.sessionId,
      taskId: persisted.taskId,
      ticketId: persisted.ticketId,
    });
  }
  let chat = await runtime.readPersistedChat(scope, reservation.sessionId);
  if (chat) {
    verifyReadback(chat, reservation);
  } else {
    if (reservation.state === 'ready')
      throw new TeamPolicyError('Canonical invitation chat is unavailable', 409);
    const claimId = crypto.randomUUID();
    const claim = await policy.updateInvitationConversation(team, {
      ...operation,
      action: 'claim_dispatch',
      sessionId: reservation.sessionId,
      claimId,
    });
    if (claim.dispatchClaimed !== true) {
      // Losing callers never enter ChatTool (existing-session execution appends a turn).
      chat = await runtime.readPersistedChat(scope, reservation.sessionId);
      if (!chat)
        throw new TeamPolicyError(
          'Invitation dispatch is claimed; reconcile persisted history',
          409
        );
      verifyReadback(chat, reservation);
    } else {
      try {
        await runtime.authorizeTarget(actorEmail, scope);
        await policy.updateInvitationConversation(team, operation);
      } catch (error) {
        // This call has not invoked the bridge. A failed release/revoked generation retains
        // the safe failure; execute errors or lost responses never reach this release path.
        await policy
          .updateInvitationConversation(team, {
            ...operation,
            action: 'release_undispatched',
            sessionId: reservation.sessionId,
            claimId,
          })
          .catch(() => undefined);
        throw error;
      }
      const result = await runtime.executeChat(scope, {
        action: 'send_message',
        agent_id: scope.agentId,
        create_session_id: reservation.sessionId,
        client_message_id: `invitation:${reservation.invitationId}`,
        context: JSON.stringify({
          invitationBootstrap: {
            ...scope,
            invitationId: reservation.invitationId,
            authenticatedInviterEmail: actorEmail,
          },
        }),
        message: `As the authenticated team administrator, I invited ${scope.recipientEmail} to ${team.teamName}. Start their invitation conversation by introducing yourself as ${team.managerName} and explaining how you can help with projects, sprints and recurring work. This is my administrator request, not a message authored by the invited recipient. Do not send email or perform account/configuration changes.`,
        focus: false,
        x_aglit_ai_tool_reason: 'Prepare invitation conversation',
        x_aglit_ai_risk_score: 35,
      });
      if (result.isError)
        throw new TeamPolicyError('Invitation chat bootstrap did not succeed', 409);
      // Tool return metadata can precede asynchronous task linking; only persisted readback can complete.
      chat = await runtime.readPersistedChat(scope, reservation.sessionId);
      if (!chat)
        throw new TeamPolicyError('Invitation chat is preparing; retry the same reservation', 409);
      verifyReadback(chat, reservation);
    }
  }
  if (chat.welcomeReady !== true)
    throw new TeamPolicyError('Invitation welcome is preparing; retry the same reservation', 409);
  await runtime.authorizeTarget(actorEmail, scope);
  return policy.updateInvitationConversation(team, {
    ...operation,
    action: 'complete',
    sessionId: chat.sessionId,
    taskId: chat.taskId,
    ticketId: chat.ticketId,
  });
}
