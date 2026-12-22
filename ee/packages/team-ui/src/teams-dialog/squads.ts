// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { teamRoleLabel } from '@aglit-ai/types';
import type { TeamPeopleUi } from '../../../../../packages/runtime-ui/src/management/teams/people';

type Squad = { id: string; name: string; memberEmails: string[] };
type SquadSnapshot = { squads: Squad[]; eligibleMembers: string[]; canManage: boolean; revision: number };

/** Groups of people on a team who share chats and notifications. */
export const squads: TeamPeopleUi['squads'] = (context, team) => (host, squadTeam, squadSignal) => {
  const { el, append, action, request, confirm, dialogFrame, dialogActions, scope, isConfirmIdentityRequired, confirmButton } = context;
  // Only accepted people on this team are eligible for automatic chat sharing.
  const section = el('section', undefined, 'team-roster team-humans team-squads');
  const header = el('div', undefined, 'team-human-header');
  const tools = el('div', undefined, 'team-human-tools');
  const contents = el('div', undefined, 'team-squad-list');
  const status = el('p', undefined, 'muted');
  status.setAttribute('role', 'status');
  append(header, el('h3', 'Squads'), tools);
  append(section, header, contents, status);
  append(host, section);
  const personRole = (email: string) => {
    const member = squadTeam.members.find(item => item.email === email);
    return member ? (member.isOwner ? 'Owner' : teamRoleLabel[member.role] ?? 'Role unavailable') : 'Former member';
  };
  const avatarFor = (email: string) => {
    const avatar = el('span', email.slice(0, 1).toUpperCase(), 'team-human-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    return avatar;
  };
  const run = async (operation: object) => {
    status.textContent = 'Loading squads…';
    contents.inert = true;
    try {
      const result = await request({ ...operation, teamId: squadTeam.teamId }, '/api/team/squads') as unknown as SquadSnapshot;
      if (squadSignal.aborted) return;
      renderSquads(result);
      status.textContent = '';
    } catch (error) {
      if (squadSignal.aborted) return;
      status.textContent = error instanceof Error ? error.message : 'Squads unavailable';
      append(status, action('Refresh', () => run({ action: 'list_squads' })));
    } finally { contents.inert = false; }
  };
  const edit = (result: SquadSnapshot, squad?: Squad) => {
    const { dialog, content } = dialogFrame(squad ? 'Edit squad' : 'New squad');
    dialog.classList.add('team-squad-dialog');
    const form = el('form');
    const name = el('input');
    name.value = squad?.name ?? '';
    name.required = true; name.maxLength = 80; name.placeholder = 'For example, Design';
    name.autocomplete = 'off';
    const nameLabel = el('label', 'Squad name'); append(nameLabel, name);
    const members = el('fieldset', undefined, 'team-squad-members');
    append(members, el('legend', 'People'));
    // Only accepted people on the team can join; a stale member stays listed so it can be removed.
    const choices = [...result.eligibleMembers, ...(squad?.memberEmails ?? []).filter(email => !result.eligibleMembers.includes(email))];
    if (!choices.length) append(members, el('p', 'No one has accepted an invitation to this team yet.', 'muted'));
    for (const email of choices) {
      const choice = el('label', undefined, 'team-squad-choice');
      const checkbox = el('input');
      checkbox.type = 'checkbox'; checkbox.name = 'member'; checkbox.value = email;
      checkbox.checked = squad?.memberEmails.includes(email) ?? false;
      const text = el('span', undefined, 'team-squad-choice-text');
      append(text, el('strong', email), el('small', personRole(email)));
      append(choice, checkbox, avatarFor(email), text);
      append(members, choice);
    }
    const error = el('p', undefined, 'dialog-error'); error.setAttribute('role', 'alert');
    const cancel = el('button', 'Cancel'); cancel.type = 'button'; cancel.onclick = () => dialog.close();
    const save = el('button', 'Save'); save.type = 'submit'; save.className = 'primary';
    const buttons: HTMLElement[] = [];
    let saving = false;
    const busy = (value: boolean, label?: string) => {
      saving = value;
      for (const control of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')) control.disabled = value;
      save.textContent = label && value ? label : 'Save';
    };
    const submit = async (operation: object, pending: string) => {
      if (saving) return;
      busy(true, pending); error.textContent = '';
      try {
        const next = await request({ ...operation, teamId: squadTeam.teamId }, '/api/team/squads') as unknown as SquadSnapshot;
        if (squadSignal.aborted) return;
        // A squad mutation also advances the Members tab's access revision.
        // Never adopt a revision that can include someone else's edits.
        if (team.revision === result.revision && next.revision === result.revision + 1) {
          team.revision = next.revision;
        }
        busy(false); dialog.close(); renderSquads(next);
      } catch (failure) {
        busy(false);
        error.textContent = failure instanceof Error ? failure.message : 'The squad could not be saved. Refresh and try again.';
        if (isConfirmIdentityRequired(failure)) {
          const verify = confirmButton();
          verify.type = 'button';
          error.append(' ', verify);
        }
      }
    };
    if (squad) {
      const remove = el('button', 'Delete squad', 'team-squad-delete'); remove.type = 'button';
      remove.onclick = async () => {
        if (saving) return;
        const detail = el('p', 'This removes the squad. Its people stay on the team.');
        if (await confirm('Delete ' + squad.name + '?', detail, 'Delete squad'))
          await submit({ action: 'delete_squad', squadId: squad.id, expectedRevision: result.revision }, 'Deleting…');
      };
      buttons.push(remove);
    }
    buttons.push(cancel, save);
    const footer = dialogActions(...buttons); footer.classList.add('team-squad-footer');
    append(form, nameLabel, members, error, footer);
    form.onsubmit = event => {
      event.preventDefault();
      const trimmed = name.value.trim();
      if (!trimmed) { error.textContent = 'Give the squad a name.'; name.focus(); return; }
      void submit({ action: 'save_squad', expectedRevision: result.revision, squadId: squad?.id,
        name: trimmed, memberEmails: new FormData(form).getAll('member') }, 'Saving…');
    };
    append(content, form);
    append(scope instanceof Document ? scope.body : scope, dialog);
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    const abort = () => dialog.close();
    squadSignal.addEventListener('abort', abort, { once: true });
    dialog.addEventListener('close', () => { squadSignal.removeEventListener('abort', abort); dialog.remove(); }, { once: true });
    dialog.showModal(); name.focus();
  };
  const renderSquads = (result: SquadSnapshot) => {
    tools.replaceChildren();
    contents.replaceChildren();
    if (result.canManage) {
      const create = el('button', 'New squad', 'primary'); create.type = 'button';
      create.onclick = () => edit(result);
      append(tools, create);
    }
    if (!result.squads.length) {
      append(contents, el('p', 'No squads yet. A squad is a group of people on this team who share chats and notifications.', 'team-squad-empty'));
      return;
    }
    append(contents, el('p', 'New chats automatically include people who share a squad with the starter on this team. They receive updates according to their notification settings.', 'team-squad-empty'));
    const list = el('ul', undefined, 'team-squad-rows');
    list.setAttribute('aria-label', squadTeam.teamName + ' squads');
    for (const squad of result.squads) {
      const row = el('li', undefined, 'team-squad-row');
      const summary = el('div', undefined, 'team-squad-summary');
      const count = squad.memberEmails.length;
      append(summary, el('strong', squad.name), el('small', count === 1 ? '1 person' : count + ' people'));
      const people = el('ul', undefined, 'team-squad-people');
      people.setAttribute('aria-label', 'People in ' + squad.name);
      if (!count) append(people, el('li', 'No people yet', 'muted'));
      for (const email of squad.memberEmails) {
        const person = el('li', undefined, 'team-human-identity');
        const text = el('div');
        append(text, el('strong', email), el('small', personRole(email)));
        append(person, avatarFor(email), text);
        append(people, person);
      }
      append(row, summary, people);
      if (result.canManage) {
        const editButton = el('button', 'Edit', 'team-squad-edit'); editButton.type = 'button';
        editButton.setAttribute('aria-label', 'Edit ' + squad.name);
        editButton.onclick = () => edit(result, squad);
        append(row, editButton);
      }
      append(list, row);
    }
    append(contents, list);
  };
  void run({ action: 'list_squads' });
};
