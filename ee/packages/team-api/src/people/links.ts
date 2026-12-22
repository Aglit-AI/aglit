// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Invitation links: a team's public link and the team behind one.
import { buildTeamInvitationUrl, isTeamInvitationId, isTeamInvitationUuid } from '@aglit-ai/types';
import { getAppBaseUrl } from '../../../../../packages/public-api/src/worker/remote-access/http-security';
import { accountTeamDirectory, teamDefinition, teamInvitationId } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import type { TeamAccessEnv } from '../../../../../packages/public-api/src/worker/team-access-state';

export async function registeredTeamInvitationUrl(
  env: TeamAccessEnv & Parameters<typeof getAppBaseUrl>[0],
  teamId: string
) {
  const origin = new URL(getAppBaseUrl(env));
  if (origin.hostname === 'dev.aglit.ai' || origin.hostname === 'staging.aglit.ai')
    origin.hostname = 'console.' + origin.hostname;
  const invitationId = await teamInvitationId(env, teamId);
  return buildTeamInvitationUrl(origin.origin, invitationId);
}
export async function teamDefinitionForInvitation(env: TeamAccessEnv, invitationId: string) {
  if (!isTeamInvitationId(invitationId)) return;
  if (isTeamInvitationUuid(invitationId)) {
    const [team] = await accountTeamDirectory(env, { action: 'invitation', invitationId });
    if (team) return team;
  }
  // Older emails used the original team ID. The policy store still authorizes the recipient.
  return teamDefinition(env, invitationId);
}
