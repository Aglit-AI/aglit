// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { TeamPeopleUi } from '../../../../../packages/runtime-ui/src/management/teams/people';

export const leaveButton: TeamPeopleUi['leaveButton'] = ({ el, action, confirm, request, current, close }, team) => {
  if (!team.canLeave) return;
  return action('Leave team', async () => {
    if (!await confirm('Leave ' + team.teamName + '?', el('p', 'You will lose access to this team and its computers.'), 'Leave team')) return;
    await request({ action: 'leave', teamId: team.teamId, expectedRevision: team.revision }, '/api/team/membership');
    if (!current()) return;
    await close();
  });
};
