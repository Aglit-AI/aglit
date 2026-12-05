import type { components, operations } from '@aglit-ai/types/generated/public-api-types';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Team = components['schemas']['TeamManagementTeam'];
type Transfer = components['schemas']['TeamOwnershipTransfer'];
type Change = operations['manage_team_ownership_transfer']['requestBody']['content']['application/json'];
export type ConfirmTeamOwnership = (title: string, detail: string, label: string) => Promise<boolean>;

export function mountTeamOwnershipSettings(
  host: HTMLElement, team: Team, signal: AbortSignal, confirm: ConfirmTeamOwnership, refresh: () => Promise<void>
) {
  const client = createDesktopPublicApiClient();
  const document = host.ownerDocument;
  const title = document.createElement('h3');
  title.textContent = 'Team ownership';
  const controls = document.createElement('div');
  controls.className = 'team-setting-form';
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  host.hidden = !team.canManageDevices;
  host.append(title, controls, feedback);

  const button = (label: string, action: () => void, primary = false) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    if (primary) element.className = 'primary';
    element.onclick = action;
    return element;
  };

  let busy = false;
  const change = async (input: Change) => {
    if (busy || signal.aborted) return;
    busy = true;
    const disabled = Array.from(controls.querySelectorAll('button, select')).filter(
      (element): element is HTMLButtonElement | HTMLSelectElement =>
        (element instanceof HTMLButtonElement || element instanceof HTMLSelectElement) && !element.disabled);
    disabled.forEach(element => { element.disabled = true; });
    feedback.textContent = '';
    try {
      const { transfer } = await client.invoke('/team/ownership-transfer', input, { signal });
      if (signal.aborted) return;
      render(transfer);
      if (input.action === 'accept') {
        if (transfer?.status !== 'completed') throw Error('Ownership could not be confirmed. Refresh Teams.');
        await refresh();
      }
    } catch (error) {
      if (!signal.aborted) feedback.textContent = error instanceof Error ? error.message : 'Ownership transfer could not be confirmed.';
    } finally {
      busy = false;
      disabled.forEach(element => { element.disabled = false; });
    }
  };

  const render = (transfer: Transfer | null) => {
    if (signal.aborted) return;
    controls.replaceChildren();
    host.hidden = !team.canManageDevices && !transfer;
    if (host.hidden) return;
    const detail = document.createElement('p');
    const actions = document.createElement('div');
    actions.className = 'team-human-tools';
    if (transfer?.status === 'pending') {
      const { ownerEmail, recipientEmail, requestId } = transfer;
      detail.textContent = transfer.canAccept
        ? ownerEmail + ' has offered you ownership of ' + team.teamName + '.'
        : 'Waiting for ' + recipientEmail + ' to accept ownership.';
      if (transfer.canAccept) {
        actions.append(button('Accept ownership', () => {
          void confirm('Accept ownership of ' + team.teamName + '?',
            'You’ll become the team owner and an admin. The team keeps its members and invitation link. Team computers must reconnect under your account.',
            'Accept ownership').then(approved => {
            if (approved) void change({ teamId: team.teamId, action: 'accept', requestId });
          });
        }, true), button('Decline', () => { void change({ teamId: team.teamId, action: 'decline', requestId }); }));
      }
      if (transfer.canCancel) actions.append(button('Cancel offer', () => {
        void change({ teamId: team.teamId, action: 'cancel', requestId });
      }));
      controls.append(detail, actions);
      return;
    }

    if (transfer?.status === 'completed') {
      detail.textContent = recipientText(transfer.recipientEmail, Boolean(team.canManageDevices));
      controls.append(detail);
    }
    if (!team.canManageDevices) return;
    const eligible = team.members.filter(member => member.status === 'accepted' && !member.isSelf);
    if (!eligible.length) {
      if (!transfer) {
        detail.textContent = 'Invite someone and wait for them to join before offering ownership.';
        controls.append(detail);
      }
      return;
    }
    const form = document.createElement('form');
    form.className = 'team-setting-form';
    const label = document.createElement('label');
    label.textContent = 'Offer ownership to';
    const selector = document.createElement('select');
    selector.required = true;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a team member';
    selector.append(placeholder);
    for (const member of eligible) {
      const choice = document.createElement('option');
      choice.value = member.email;
      choice.textContent = member.email;
      selector.append(choice);
    }
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Offer ownership';
    submit.className = 'primary';
    label.append(selector);
    form.append(label, submit);
    form.onsubmit = event => {
      event.preventDefault();
      const recipientEmail = selector.value;
      if (!recipientEmail || busy) return;
      void confirm('Offer ownership to ' + recipientEmail + '?',
        'If they accept, they’ll become the owner and an admin. You’ll remain an admin, and team computers must reconnect under their account.',
        'Offer ownership').then(approved => {
        if (approved) void change({ teamId: team.teamId, action: 'offer', recipientEmail, expectedRevision: team.revision });
      });
    };
    controls.append(form);
  };

  void client.invoke('/team/ownership-transfer', { teamId: team.teamId }, { signal }).then(
    ({ transfer }) => render(transfer),
    error => {
      if (!signal.aborted && team.canManageDevices) {
        feedback.textContent = error instanceof Error ? error.message : 'Ownership details are unavailable.';
      }
    }
  );
}

function recipientText(recipient: string, owner: boolean) {
  return owner ? 'You own the team. Reconnect each team computer under your account.'
    : 'Ownership transferred to ' + recipient + '.';
}
