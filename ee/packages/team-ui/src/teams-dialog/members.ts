import type { components } from '@aglit-ai/types/generated/public-api-types';
import { DEFAULT_INVITE_ROLE, TEAM_ROLES, teamRoleLabel, teamRoleDescription, isTeamRole, isTeamRoleReduction, type TeamRole } from '@aglit-ai/types';
import { teamOwnershipChangedEvent } from '../../../../../packages/runtime-ui/src/management/teams/ownership-events';
import type { TeamPeopleUi } from '../../../../../packages/runtime-ui/src/management/teams/people';

type Team = components['schemas']['TeamManagementTeam'];

/** People on a team: invitations, roles, ownership requests and removal. */
export const members: TeamPeopleUi['members'] = (context, team, snapshot, search) => {
  const { el, append, action, request, access, load, current, message, confirm, statusBadge, isConfirmIdentityRequired, confirmButton } = context;
  const people = el('section', undefined, 'team-roster team-humans');
  const peopleHeader = el('div', undefined, 'team-human-header');
  const peopleTools = el('div', undefined, 'team-human-tools');
  search.placeholder = 'Find by email';
  append(peopleTools, search);
  append(peopleHeader, el('h3', 'Humans'), peopleTools);
  append(people, peopleHeader);
  const write = async (body: Record<string, unknown>, revision = team.revision) => access.update({ ...body, teamId: team.teamId, expectedRevision: revision } as Parameters<typeof access.update>[0]) as Promise<Team>;
  const updateMember = async (member: Team['members'][number], next: TeamRole | 'revoked', notice: string) => {
    let failure: unknown;
    try {
      await write(next === 'revoked' ? { action: 'revoke', email: member.email }
        : { action: 'set_role', email: member.email, role: next });
    } catch (error) {
      if (isConfirmIdentityRequired(error)) throw error;
      failure = error;
    }
    const refreshed = await load().catch(() => undefined);
    if (!current() || (refreshed && refreshed.teamId !== team.teamId)) return;
    const saved = refreshed?.members.find(row => row.email === member.email);
    if (!saved) throw Error('Could not confirm access for ' + member.email + '. Refresh Members before trying again.');
    const confirmed = next === 'revoked' ? saved.status === 'revoked'
      : saved.status === member.status && saved.role === next;
    if (!confirmed) throw failure ?? Error('Access changed. Review the current role and status in Members.');
    message.textContent = notice;
  };
  let sending = false;
  const sendInvitation = async (recipient: string, action: 'invite' | 'resend_invitation', role: TeamRole) => {
    if (sending) return;
    sending = true;
    message.textContent = 'Inviting ' + recipient + '…';
    try {
      const result = await write({ action, email: recipient, ...(action === 'invite' ? { role } : {}) });
      await load();
      if (current()) {
        const updated = result.members.find(member => member.email === recipient);
        message.textContent = result.invitationWarning ?? (!result.emailDeliveryAvailable
          ? 'Invitation available in Notifications → For You when ' + recipient + ' signs in.'
          : updated?.delivery === 'sent'
          ? 'Invitation sent to ' + recipient + ' as ' + teamRoleLabel[role] + '.'
          : 'The invitation email could not be confirmed. Refresh before using Resend.');
      }
    } catch (error) {
      // A delivery or readback failure can follow a committed invitation.
      // Report the refreshed grant without assuming that email was sent.
      const refreshed = await load().catch(() => undefined);
      if (!current() || (refreshed && refreshed.teamId !== team.teamId)) return;
      const saved = refreshed?.members.find(member => member.email === recipient);
      if (saved?.status === 'pending' && !isConfirmIdentityRequired(error)) {
        const delivery = action === 'invite' && saved.delivery === 'sent'
          ? 'The email was sent.'
          : 'Email delivery is unconfirmed. Check the inbox before resending.';
        message.textContent = 'Pending invitation for ' + recipient + ' as ' + teamRoleLabel[saved.role] + '. ' + delivery;
      } else {
        message.textContent = error instanceof Error ? error.message : 'Invitation could not finish. Refresh before using Resend.';
      }
    } finally { sending = false; }
  };
  if (team.canManage) {
    const invite = el('button', 'Invite person', 'primary');
    invite.type = 'button';
    invite.setAttribute('aria-expanded', 'false');
    append(peopleTools, invite);
    const form = el('form', undefined, 'team-human-invite');
    form.id = 'team-human-invite';
    form.hidden = true;
    invite.setAttribute('aria-controls', form.id);
    const email = el('input'); email.type = 'email'; email.required = true; email.maxLength = 254; email.setAttribute('aria-label', team.teamName + ' email');
    const address = el('label', 'Email address');
    append(address, email);
    const roleLabel = el('label', 'Team role');
    const role = el('select');
    for (const value of TEAM_ROLES) role.add(new Option(teamRoleLabel[value], value));
    role.value = DEFAULT_INVITE_ROLE;
    append(roleLabel, role);
    const detail = el('p', undefined, 'team-invite-grant');
    detail.id = 'team-access-warning-' + team.teamId;
    detail.setAttribute('aria-live', 'polite');
    role.setAttribute('aria-describedby', detail.id);
    const save = el('button', undefined, 'primary');
    save.type = 'submit';
    const notice = el('p', 'If device verification is on, they’ll need a code from a team computer.', 'muted');
    let chosen: TeamRole = DEFAULT_INVITE_ROLE;
    const showGrant = () => {
      const existing = team.members.find(member => member.email === email.value.trim().toLowerCase());
      const pending = existing?.status === 'pending';
      const saved = pending || existing?.status === 'accepted';
      const value = saved ? existing.role : chosen;
      role.value = value;
      role.disabled = saved;
      save.disabled = saved && !(pending && team.emailDeliveryAvailable);
      save.textContent = saved && !pending ? 'Already a member' :
        (pending ? 'Resend as ' : 'Invite as ') + teamRoleLabel[value];
      detail.replaceChildren(el('strong', teamRoleLabel[value] + ' · '), teamRoleDescription[value]);
      if (saved) detail.append(' Change this role in Members.');
    };
    role.onchange = () => { if (isTeamRole(role.value)) chosen = role.value; showGrant(); };
    email.oninput = showGrant;
    append(form, address, roleLabel, detail, notice, save);
    append(people, form);
    let suggestedEmail = '';
    invite.onclick = () => {
      form.hidden = !form.hidden;
      invite.setAttribute('aria-expanded', String(!form.hidden));
      if (form.hidden) {
        chosen = DEFAULT_INVITE_ROLE;
        return;
      }
      if (email.value === suggestedEmail || !email.value) {
        const candidate = search.value.trim();
        const query = candidate.toLowerCase();
        const hasMatch = team.members.some(member => member.email.toLowerCase().includes(query));
        email.value = !hasMatch && candidate.length <= email.maxLength && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : '';
        if (email.validity.typeMismatch) email.value = '';
        suggestedEmail = email.value;
      }
      showGrant();
      email.focus();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const recipient = email.value.trim().toLowerCase();
      const existing = team.members.find(member => member.email === recipient);
      if (existing?.status === 'accepted') { message.textContent = 'This person already has team access.'; return; }
      if (existing?.status === 'pending' && !team.emailDeliveryAvailable) { message.textContent = 'This invitation is already available in Notifications → For You after sign-in.'; return; }
      if (sending) return;
      const pending = existing?.status === 'pending';
      const selected = pending ? existing.role : chosen;
      if (selected === 'team_admin' && !pending &&
          !await confirm('Invite ' + recipient + ' as Admin?', el('p', teamRoleDescription.team_admin), 'Invite as Admin')) return;
      email.disabled = role.disabled = save.disabled = true;
      save.textContent = 'Sending…';
      try {
        await sendInvitation(recipient, pending ? 'resend_invitation' : 'invite', selected);
      } finally { email.disabled = false; showGrant(); }
    };
  }
  const tableWrap = el('div'); tableWrap.className = 'access-table-wrap';
  const table = el('table'); table.className = 'access-table'; table.setAttribute('aria-label', team.teamName + ' members');
  const head = el('tr'); append(head, el('th', 'Person'), el('th', 'Access'), el('th', 'Actions'));
  const thead = el('thead'); append(thead, head); const tbody = el('tbody'); append(table, thead, tbody); append(tableWrap, table); append(people, tableWrap);
  const rows: { node: HTMLElement; text: string }[] = [];
  for (const member of team.members) {
    const row = el('tr'), person = el('td');
    const identity = el('div', undefined, 'team-human-identity');
    const avatar = el('span', member.email.slice(0, 1).toUpperCase(), 'team-human-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    const personText = el('div');
    append(personText, el('strong', member.email), el('small', member.isOwner ? 'Owner' : teamRoleLabel[member.role] ?? 'Role unavailable'));
    append(identity, avatar, personText);
    append(person, identity);
    const acceptance = el('td');
    if (member.status !== 'accepted') {
      const badge = statusBadge(member.status === 'pending' ? 'Invited' : 'Revoked', 'access-status');
      badge.dataset.memberStatus = member.status;
      append(acceptance, badge);
      // An invitation is not access. Say whether this person's account is there yet, so
      // an administrator can tell a reserved identity from one that has been signed into.
      const account = member.status !== 'pending' ? undefined
        : member.accountState === 'active' ? 'Has an account — not accepted yet'
        : member.accountState === 'invited' ? 'Account reserved — never signed in'
        : undefined;
      if (account) append(acceptance, el('small', account));
    } else if (member.acceptedAt) {
      append(acceptance, el('small', new Date(member.acceptedAt).toLocaleDateString()));
    }
    append(row, person, acceptance);
    const controls = el('td');
    // Admins (and the owner) pick the owner straight from an accepted member's role, including their own.
    const canPickOwner = team.canManage && !snapshot.partial &&
      !member.isOwner && member.status === 'accepted';
    const canSetRole = team.canManage && !member.isSelf && !member.isOwner && member.status !== 'revoked';
    if (canSetRole || canPickOwner) {
      const role = el('select');
      role.setAttribute('aria-label', 'Role for ' + member.email);
      const roleLabel = el('span', teamRoleLabel[member.role]);
      roleLabel.setAttribute('aria-hidden', 'true');
      for (const value of canSetRole ? TEAM_ROLES : [member.role]) {
        const option = el('option', teamRoleLabel[value] + ' — ' + teamRoleDescription[value]);
        option.value = value;
        role.append(option);
      }
      if (canPickOwner) {
        const option = el('option', 'Owner — Admin who owns the team and its computers');
        option.value = 'owner';
        role.append(option);
      }
      role.value = member.role;
      role.onchange = async () => {
        const selected = role.value as TeamRole | 'owner';
        role.disabled = true;
        try {
          if (selected === 'owner') {
            const previous = team.members.find(person => person.isOwner);
            const who = member.isSelf ? 'yourself' : member.email;
            if (!await confirm('Make ' + who + ' the owner?', el('p', (member.isSelf
                ? (previous?.email ?? 'The owner') + ' will be asked to accept. '
                : member.email + ' will be asked to accept. ') +
                (previous ? (previous.isSelf ? 'You' : previous.email) + ' will stay an admin. ' : '') +
                'Team computers stay in the team and keep working as they are.'), 'Send request')) {
              role.value = member.role;
              return;
            }
            await request({ action: 'request', teamId: team.teamId, ownerEmail: member.email, expectedRevision: team.revision }, '/api/team/owner');
            window.dispatchEvent(new CustomEvent(teamOwnershipChangedEvent));
            await load();
            if (current()) message.textContent = member.isSelf
              ? 'Asked ' + (previous?.email ?? 'the owner') + ' to accept.'
              : 'Asked ' + member.email + ' to accept ownership.';
            return;
          }
          if (selected === member.role) return;
          const reduced = member.status === 'accepted' && isTeamRoleReduction(member.role, selected);
          const impact = reduced ? ' Computers will end previous sessions when they sync. The member may need to pair again.' : '';
          if (!await confirm('Change ' + member.email + ' from ' + teamRoleLabel[member.role] + ' to ' + teamRoleLabel[selected] + '?',
              el('p', teamRoleDescription[selected] + impact), 'Change role')) {
            role.value = member.role;
            return;
          }
          await updateMember(member, selected,
            teamRoleLabel[selected] + ' saved.' + impact);
        }
        catch (error) {
          role.value = member.role;
          roleLabel.textContent = teamRoleLabel[member.role];
          if (current()) {
            message.textContent = error instanceof Error ? error.message : 'Unable to change role.';
            if (isConfirmIdentityRequired(error)) message.append(' ', confirmButton());
          }
        } finally { role.disabled = false; }
      };
      const roleSelect = el('span', undefined, 'team-role-select');
      append(roleSelect, roleLabel, role);
      append(controls, roleSelect);
    }
    if (team.canManage && team.emailDeliveryAvailable && member.status === 'pending') append(controls, action('Resend as ' + teamRoleLabel[member.role], async () => {
      await sendInvitation(member.email, 'resend_invitation', member.role);
    }));
    if (team.canManage && !member.isSelf && !member.isOwner && member.status !== 'revoked' && !(member.role === 'team_admin' && team.members.filter(person => person.role === 'team_admin' && person.status === 'accepted').length === 1)) append(controls, action('Revoke', async () => {
      if (await confirm('Revoke team access?', el('p', 'Remove ' + member.email + ' from ' + team.teamName + ' and all its agents?'), 'Revoke access')) {
        await updateMember(member, 'revoked', member.status === 'pending' ? 'Invitation revoked.'
          : 'Team access revoked. Computers will end previous sessions when they sync.');
      }
    }));
    controls.className = 'team-human-actions';
    append(row, controls); append(tbody, row); rows.push({ node: row, text: member.email.toLowerCase() });
  }
  const controls = el('div');
  const empty = el('p');
  empty.setAttribute('role', 'status');
  append(people, empty, controls);
  return { section: people, card: { rows, controls, table: tableWrap, empty } };
};
