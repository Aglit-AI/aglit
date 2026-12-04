import type { components } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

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
  append(share, link, copy);
  append(host, el('h3', 'Invite link'));
  if (team.canManage && team.inviteLink) {
    let policy = team.inviteLink;
    const form = el('form', undefined, 'team-invite-link-form');
    const toggle = el('input');
    toggle.type = 'checkbox';
    const enabled = el('label');
    append(enabled, toggle, document.createTextNode(' Enable invite link'));
    const patterns = el('textarea');
    patterns.rows = 4;
    patterns.placeholder = 'person@example.com\n@example.org';
    const patternLabel = el('label');
    append(patternLabel, document.createTextNode('Allowed emails and domains'), patterns);
    const save = el('button', 'Save');
    save.type = 'submit';
    const render = () => {
      toggle.checked = policy.enabled;
      patterns.value = policy.patterns.join('\n');
      link.value = policy.enabled ? savedUrl ?? '' : '';
      share.hidden = !link.value;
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
      toggle.disabled = patterns.disabled = save.disabled = true;
      message.textContent = 'Saving invite link…';
      try {
        const client = createDesktopPublicApiClient();
        const { requestId } = await client.invoke('/companies/teams/:teamId/invite-link-request', {
          teamId: team.teamId, enabled: toggle.checked, patterns: entries, expectedRevision: policy.revision,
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
        if (!verified?.inviteLink || verified.inviteLink.revision !== result.data.revision ||
            verified.inviteLink.enabled !== Boolean(verified.inviteLinkUrl))
          throw Error('Invite link settings changed. Reopen Teams to check the saved settings.');
        policy = verified.inviteLink;
        savedUrl = verified.inviteLinkUrl;
        render();
        message.textContent = 'Invite link settings saved.';
      } catch (error) {
        if (!signal.aborted) message.textContent = error instanceof Error ? error.message : 'Unable to save invite link settings.';
      } finally {
        if (!signal.aborted) toggle.disabled = patterns.disabled = save.disabled = false;
      }
    };
    append(form, enabled, patternLabel,
      el('p', 'Enter one address or @domain per line. People with a matching verified email can join as members.', 'muted'), save);
    append(host, form);
  }
  append(host, share, message);
}
