// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { isTeamRole, teamRoleDescription, teamRoleLabel } from '@aglit-ai/types';
import { NotificationActions } from '../../../../packages/runtime-ui/src/components/notifications/NotificationActions';
import { NotificationCardHeader, NotificationCardShell } from '../../../../packages/runtime-ui/src/components/notifications/NotificationCardShell';
import { getPublicAppOrigin } from '../../../../packages/runtime-ui/src/config/service-endpoints';
import type { TeamInvitationsState, TeamUiExtension } from '../../../../packages/runtime-ui/src/edition';

function explainInvitationFailure(failure: unknown, action: 'accept' | 'reject', invitations: TeamInvitationsState) {
  if (failure instanceof PublicApiClientError && failure.status === 403 &&
      failure.payload && typeof failure.payload === 'object' && 'code' in failure.payload &&
      failure.payload.code === 'human_team_session_required') {
    return <>Your invitation is still pending. Open <a className="underline" href={`${getPublicAppOrigin()}/chats?settings=teams`} target="_blank" rel="noopener noreferrer">Team settings</a>, choose “Confirm it’s you”, then return to Notifications in that browser to accept or reject.</>;
  }
  if (failure instanceof PublicApiClientError && failure.status === 409) {
    void invitations.refresh();
    return 'The invitation changed. Review the current role before accepting.';
  }
  // Show the account server's reason (for example, the team's computers are offline).
  const reason = failure instanceof Error && failure.message.trim() ? failure.message.trim() : '';
  return reason ? 'Could not ' + action + ' this invitation: ' + reason : 'Unable to resolve this invitation. Reopen Notifications and try again.';
}

/** A team invitation or an ownership request waiting on this person, inside Notifications. */
export const TeamRequestCard: TeamUiExtension['TeamRequestCard'] = ({ entry, invitations, busy, disabled, answer, buttonClass: button, primaryButtonClass: primaryButton }) => {
  if (entry.kind === 'invitation') {
    const invitation = entry.row;
    const decide = (action: 'accept' | 'reject') => answer(invitation.teamId,
      () => invitations.decide(invitation.teamId, action), failure => explainInvitationFailure(failure, action, invitations));
    return <NotificationCardShell>
      <NotificationCardHeader
        title={<span className="block truncate">{invitation.conversation?.ticketId ? `${invitation.conversation.ticketId} · ` : ''}{invitation.teamName}</span>}
        status="Invited you" identity={invitation.invitedBy || invitation.managerName} scope={invitation.conversation}
        at={invitation.invitedAt} />
      <p className="text-sm leading-6">{invitation.invitedBy || invitation.managerName} invited you to join <span className="font-medium">{invitation.teamName}</span>.</p>
      <p className="text-sm leading-6">{isTeamRole(invitation.role)
        ? <><strong>Your role · {teamRoleLabel[invitation.role]}</strong> {teamRoleDescription[invitation.role]}</>
        : 'Role unavailable. Refresh your invitations to check your role.'}</p>
      <NotificationActions><div className="flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={!isTeamRole(invitation.role) || disabled} onClick={() => void decide('accept')}>{isTeamRole(invitation.role) ? 'Join as ' + teamRoleLabel[invitation.role] : 'Role unavailable'}</button>
        <button type="button" className={button} disabled={disabled} onClick={() => void decide('reject')}>Reject invitation</button>
      </div>
      {busy === invitation.teamId && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Saving decision…</p>}
      </NotificationActions>
    </NotificationCardShell>;
  }
  const request = entry.row;
  const decide = (action: 'accept' | 'reject') => answer(request.requestId, () => invitations.decideOwnership(request, action),
    failure => failure instanceof Error ? failure.message : 'Unable to answer this ownership request. Reopen Notifications and try again.');
  const text = request.requesterEmail === request.recipientEmail
    ? `${request.requesterEmail} has requested to become the owner of ${request.teamName}.`
    : `${request.requesterEmail} has requested to transfer ownership of ${request.teamName} to you.`;
  return <NotificationCardShell>
    <NotificationCardHeader title={<span className="block truncate">{request.teamName}</span>}
      status="Team ownership" identity={request.requesterEmail} at={request.requestedAt} />
    <p className="text-sm leading-6">{text} The previous owner stays an admin.</p>
    <NotificationActions><div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={disabled} onClick={() => void decide('accept')}>Accept</button>
      <button type="button" className={button} disabled={disabled} onClick={() => void decide('reject')}>Reject</button>
    </div>
    {busy === request.requestId && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Saving decision…</p>}
    </NotificationActions>
  </NotificationCardShell>;
};
