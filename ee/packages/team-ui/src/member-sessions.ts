// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { operations } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../packages/shared-ui/src/management';
import type { TeamUiExtension } from '../../../../packages/runtime-ui/src/edition';

type MemberSessions = operations['team_sessions']['responses'][200]['content']['application/json']['members'][number];

/** Active sign-ins of every accepted member, read by an administrator. */
export const memberSessions: TeamUiExtension['memberSessions'] = async (client, host, team, signal, { row, describe, describeTimes }) => {
  const { element: el, append } = managementComponents(host);
  const result = await client.invoke('/team/sessions', { teamId: team.teamId },
    { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
  const members = (result.members ?? []) as MemberSessions[];
  const total = members.reduce((sum, member) => sum + member.sessions.length, 0);
  const unavailable = members.filter(member => !member.available).length;
  const summary = `${total} active ${total === 1 ? 'sign-in' : 'sign-ins'} across ${members.length} ${members.length === 1 ? 'member' : 'members'}.` +
    (unavailable ? ` ${unavailable} could not be read.` : '');
  const groups: HTMLElement[] = [];
  for (const member of members) {
    const group = el('li', undefined, 'team-session-member');
    const label = el('strong', member.email);
    const sessions = el('ul', undefined, 'team-folder-list team-session-list');
    append(group, label, sessions);
    if (!member.available) append(sessions, el('li', 'Sign-ins unavailable right now.', 'muted'));
    else if (!member.sessions.length) append(sessions, el('li', 'No active sessions found.', 'muted'));
    for (const session of member.sessions)
      append(sessions, row(session.deviceName || session.app || 'Unknown device', describe(session),
        describeTimes(session)));
    groups.push(group);
  }
  return { summary, groups };
};
