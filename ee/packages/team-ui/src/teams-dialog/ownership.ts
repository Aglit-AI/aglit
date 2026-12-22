// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { teamOwnershipChangedEvent } from '../../../../../packages/runtime-ui/src/management/teams/ownership-events';
import type { TeamOwnershipPrompt, TeamPeopleContext, TeamPeopleUi } from '../../../../../packages/runtime-ui/src/management/teams/people';

type Team = components['schemas']['TeamManagementTeam'];

/** The pending owner change on a team, with the answers this person may give. */
export const ownershipPrompt: TeamPeopleUi['ownershipPrompt'] = ({ request, load, current, message }: TeamPeopleContext, openTeam) => {
  const respondToOwnership = async (team: Team, action: 'accept' | 'reject' | 'cancel') => {
    const pending = team.ownershipRequest;
    if (!pending) return;
    try {
      await request({ action, teamId: team.teamId, requestId: pending.requestId }, '/api/team/owner');
      window.dispatchEvent(new CustomEvent(teamOwnershipChangedEvent));
      await load();
      if (current()) message.textContent = action === 'accept' ? (pending.recipientEmail === team.members.find(member => member.isSelf)?.email
        ? 'You now own ' + team.teamName + '.' : pending.recipientEmail + ' now owns ' + team.teamName + '.') : '';
    } catch (error) {
      if (current()) message.textContent = error instanceof Error ? error.message : 'Ownership could not be changed.';
    }
  };
  const ownershipPrompt = (team: Team): TeamOwnershipPrompt | undefined => {
    const pending = team.ownershipRequest;
    if (!pending) return;
    const self = team.members.find(member => member.isSelf)?.email;
    const who = (email: string) => email === self ? 'You' : email;
    if (pending.canRespond) {
      const text = pending.requesterEmail === pending.recipientEmail
        ? pending.requesterEmail + ' has requested to become the owner'
        : who(pending.requesterEmail) + ' has requested to transfer ownership to you';
      return { text, actions: [
        { label: 'Accept', primary: true, run: () => respondToOwnership(team, 'accept') },
        { label: 'Reject', run: () => respondToOwnership(team, 'reject') },
      ] };
    }
    if (pending.canCancel) return { text: 'Waiting for ' + pending.approverEmail + ' to accept', actions: [
      { label: 'Cancel request', run: () => respondToOwnership(team, 'cancel') },
    ] };
    return { text: who(pending.requesterEmail) + ' asked ' + who(pending.recipientEmail) + ' to become the owner', actions: [] };
  };
  return ownershipPrompt(openTeam);
};
