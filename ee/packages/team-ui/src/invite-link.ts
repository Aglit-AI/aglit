// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { TEAM_LINK_ROLES, isTeamInviteLinkRole, teamRoleLabel, teamRoleDescription } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../packages/shared-ui/src/management';
import { executeTool } from '../../../../packages/runtime-ui/src/hooks/useToolsAPI';
import { createDesktopPublicApiClient } from '../../../../packages/runtime-ui/src/lib/publicApiClient';

type Team = components['schemas']['TeamManagementTeam'];

export function mountTeamInviteLink(host: HTMLElement, team: Team, signal: AbortSignal) {
  if (!team.inviteLink && !team.inviteLinkUrl) return;
  const { element: el, append } = managementComponents(host.getRootNode() as Document | ShadowRoot);
  const message = el('p', '', 'muted');
  message.setAttribute('role', 'status');
  const link = el('input');
  link.readOnly = true;
  link.value = team.inviteLinkUrl ?? '';
  let savedUrl = team.inviteLinkUrl;
  link.setAttribute('aria-label', 'Team invite link');
  const copy = el('button', 'Copy link');
  copy.type = 'button';
  copy.onclick = async () => {
    if (!link.value) return;
    try {
      await navigator.clipboard.writeText(link.value);
      if (!signal.aborted) message.textContent = 'Invite link copied.';
    } catch {
      if (signal.aborted) return;
      link.focus();
      link.select();
      message.textContent = 'Select and copy the invite link.';
    }
  };
  const share = el('div', undefined, 'team-invite-link-share');
  const savedGrant = el('p', undefined, 'team-invite-grant');
  const showSavedRole = (value: Team['inviteLinkRole']) => {
    share.hidden = !link.value || !isTeamInviteLinkRole(value);
    if (value) savedGrant.replaceChildren(el('strong', 'Link role · ' + teamRoleLabel[value] + ' '), teamRoleDescription[value]);
  };
  showSavedRole(team.inviteLinkRole);
  append(share, savedGrant, link, copy);
  append(host, el('h3', 'Invite link'));
  if (team.canManage && team.inviteLink) {
    let policy = team.inviteLink;
    const form = el('form', undefined, 'team-invite-link-form');
    const toggle = el('input');
    toggle.type = 'checkbox';
    const enabled = el('label');
    append(enabled, toggle, document.createTextNode(' Enable invite link'));
    const roleLabel = el('label', 'Role for new link members');
    const role = el('select');
    for (const value of TEAM_LINK_ROLES) role.add(new Option(teamRoleLabel[value], value));
    append(roleLabel, role);
    const grant = el('p', undefined, 'team-invite-grant');
    grant.setAttribute('aria-live', 'polite');
    grant.id = 'team-link-grant-' + team.teamId;
    role.setAttribute('aria-describedby', grant.id);
    const patterns = el('textarea');
    patterns.rows = 4;
    const patternLabel = el('label');
    append(patternLabel, document.createTextNode('Allowed emails and domains'), patterns);
    const save = el('button', 'Save');
    save.type = 'submit';
    const describe = () => {
      if (!isTeamInviteLinkRole(role.value)) return;
      grant.textContent = teamRoleDescription[role.value];
      save.textContent = toggle.checked ? 'Save link as ' + teamRoleLabel[role.value] : 'Save';
    };
    form.oninput = () => {
      describe();
      if (role.value === policy.role && toggle.checked === policy.enabled && patterns.value === policy.patterns.join('\n')) {
        showSavedRole(policy.role);
        message.textContent = '';
        return;
      }
      share.hidden = true;
      message.textContent = toggle.checked
        ? 'Save before copying. All copies of this link will use the saved role for new joins. Existing members keep their roles.'
        : 'Save to apply changes. Existing members keep their roles.';
    };
    const render = () => {
      role.value = policy.role;
      toggle.checked = policy.enabled;
      describe();
      patterns.value = policy.patterns.join('\n');
      link.value = policy.enabled ? savedUrl ?? '' : '';
      showSavedRole(policy.role);
    };
    render();
    form.onsubmit = async event => {
      event.preventDefault();
      if (signal.aborted || save.disabled) return;
      const deviceId = team.managerDeviceId ?? team.agents[0]?.deviceId;
      if (!deviceId) {
        message.textContent = 'Connect a team computer to save invite link settings.';
        return;
      }
      const entries = patterns.value.split(/[\n,]+/).map(value => value.trim()).filter(Boolean);
      if (entries.length > 250 || entries.some(value => value.length > 254)) {
        message.textContent = 'Enter up to 250 email addresses or domains.';
        return;
      }
      if (toggle.checked && !entries.length) {
        message.textContent = 'Add an email address or domain before enabling the link.';
        patterns.focus();
        return;
      }
      const selected = role.value;
      if (!isTeamInviteLinkRole(selected)) {
        message.textContent = 'Choose a role before saving the link.';
        return;
      }
      toggle.disabled = patterns.disabled = role.disabled = save.disabled = true;
      message.textContent = 'Saving invite link…';
      try {
        const client = createDesktopPublicApiClient();
        const { requestId } = await client.invoke('/companies/teams/:teamId/invite-link-request', {
          teamId: team.teamId, enabled: toggle.checked, role: selected, patterns: entries, expectedRevision: policy.revision,
        }, { signal });
        if (signal.aborted) return;
        const result = await executeTool({ toolName: 'p1_employee', deviceId, signal, persistExecution: false,
          args: { action: 'apply_team_invite_link', team_id: team.teamId, request_id: requestId },
          x_aglit_ai_tool_reason: 'Apply the administrator’s invite link request' });
        if (signal.aborted) return;
        if (!result.success || result.isError || result.deferred || !result.data)
          throw Error(result.error || 'Invite link settings could not be confirmed. Reopen Teams to check the saved settings.');
        const saved = await client.invoke('/team/access', {}, { signal });
        if (signal.aborted) return;
        const verified = 'teams' in saved ? saved.teams.find(row => row.teamId === team.teamId) : undefined;
        if (!verified?.inviteLink || verified.inviteLink.role !== selected || verified.inviteLink.revision !== result.data.revision ||
            verified.inviteLink.enabled !== Boolean(verified.inviteLinkUrl))
          throw Error('Invite link settings changed. Reopen Teams to check the saved settings.');
        policy = verified.inviteLink;
        savedUrl = verified.inviteLinkUrl;
        render();
        message.textContent = 'Invite link settings saved.';
      } catch (error) {
        if (!signal.aborted) message.textContent = error instanceof Error ? error.message : 'Unable to save invite link settings.';
      } finally {
        if (!signal.aborted) toggle.disabled = patterns.disabled = role.disabled = save.disabled = false;
      }
    };
    append(form, enabled, roleLabel, grant, patternLabel,
      el('p', 'Enter one address or @domain per line. Anyone with a matching verified email can join with this role. Individual invitations keep their own roles. While the link is on, new invitations must also match this list.', 'muted'), save);
    append(host, form);
  }
  append(host, share, message);
}
