import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { managementComponents } from '@aglit-ai/shared-ui/management';

export async function teamManagementBrowser(management: typeof managementComponents) {
  type Team = components['schemas']['TeamManagementTeam'];
  const root = document.querySelector('#teams')!, message = document.querySelector('#message')!;
  const current = () => ['/', '/team', '/access'].includes(location.pathname);
  const { element: el, append, actionButton, confirmDialog: confirm, statusBadge } = management();
  const request = async (body?: unknown) => {
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    const route = (window as unknown as { teamManagementRoutes: Record<string, string> }).teamManagementRoutes.access;
    const response = await fetch(route, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
      signal: AbortSignal.timeout(30000), headers: body ? { 'Content-Type': 'application/json',
        'X-AGLIT-CSRF': csrf ? decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)) : '' } : {},
      body: body ? JSON.stringify(body) : undefined });
    const data = await response.json() as { error?: string };
    if (!response.ok) throw Error(data.error || 'Unable to read team access. Refresh to retry.');
    return data;
  };
  const action = (label: string, run: () => Promise<void>) => actionButton(label, run, {
    before: () => { message.textContent = ''; },
    onError: error => { message.textContent = error instanceof Error ? error.message : 'Team access update failed'; },
  });
  async function load() {
    const snapshot = await request() as components['schemas']['TeamManagementSnapshot'];
    if (!current()) return;
    const query = document.querySelector<HTMLInputElement>('[aria-label="Find access"]')?.value ?? '';
    root.replaceChildren();
    const back = el('a', 'Open Console'); back.href = 'https://console.aglit.ai'; back.className = 'back';
    const intro = el('p', 'Only teams you administer are shown. Team membership gives access to every agent in that team after the invitation is accepted.');
    const search = el('input'); search.type = 'search'; search.placeholder = 'Find a person, team or agent'; search.setAttribute('aria-label', 'Find access'); search.value = query;
    const coverage = el('p', 'Centrally registered managed teams. Customer installations are not synchronized yet.'); coverage.className = 'muted';
    append(root, back, intro, coverage, search);
    if (snapshot.partial) {
      const warning = el('p', 'Some team policies could not be read. Refresh before making changes; missing teams do not mean nobody has access.'); warning.setAttribute('role', 'alert'); append(root, warning);
    }
    if (!snapshot.teams.length) append(root, el('p', 'No administered teams available.'));
    const cards: { node: HTMLElement; team: Team; rows: { node: HTMLElement; text: string }[] }[] = [];
    for (const team of snapshot.teams) {
      const card = el('section'); card.className = 'access-team'; card.setAttribute('aria-label', team.teamName + ' access');
      const heading = el('div'); heading.className = 'resource-top';
      const counts = el('small', team.members.filter(member => member.status === 'accepted' && member.scope === 'team').length + ' accepted · ' + team.members.filter(member => member.status === 'pending').length + ' invited');
      append(heading, el('h2', team.teamName), counts);
      const agents = el('p', team.workspaceName + ' · ' + team.agents.map(agent => agent.name).join(', ')); agents.className = 'muted';
      append(card, heading, agents);
      const form = el('form'); form.className = 'access-add';
      const email = el('input'); email.type = 'email'; email.required = true; email.maxLength = 254; email.placeholder = 'person@example.com'; email.setAttribute('aria-label', team.teamName + ' email');
      const save = el('button', 'Invite to team'); save.type = 'submit'; save.className = 'primary';
      append(form, email, save); append(card, form);
      const write = async (body: Record<string, unknown>, revision = team.revision) => request({ ...body, teamId: team.teamId, expectedRevision: revision }) as Promise<Team>;
      const finish = async (result: Team) => { await load(); if (current()) message.textContent = result.invitationWarning ?? ''; };
      form.onsubmit = async event => {
        event.preventDefault(); save.disabled = true; message.textContent = '';
        try {
          await finish(await write({ action: 'invite', email: email.value.trim() }));
        } catch (error) { await load().catch(() => {}); message.textContent = error instanceof Error ? error.message : 'Invitation could not finish'; }
        finally { save.disabled = false; }
      };
      const tableWrap = el('div'); tableWrap.className = 'access-table-wrap';
      const table = el('table'); table.className = 'access-table'; table.setAttribute('aria-label', team.teamName + ' members');
      const head = el('tr'); append(head, el('th', 'Person'), el('th', 'Acceptance'), el('th', 'Invitation'), el('th', 'Actions'));
      const thead = el('thead'); append(thead, head); const tbody = el('tbody'); append(table, thead, tbody); append(tableWrap, table); append(card, tableWrap);
      const rows: { node: HTMLElement; text: string }[] = [];
      for (const member of team.members) {
        const row = el('tr'), person = el('td', member.email);
        if (member.role === 'team_admin') append(person, el('small', 'Administrator'));
        const status = member.status === 'accepted' ? member.scope === 'legacy' ? 'Needs migration' : 'Accepted' : member.status === 'pending' ? 'Not accepted' : 'Revoked';
        const delivery = member.delivery === 'not_sent' ? 'Not sent yet' : member.delivery === 'sent' ? 'Sent' : member.delivery === 'failed' ? 'Delivery failed' : member.delivery === 'uncertain' ? 'Delivery uncertain · inspect first' : member.delivery === 'sending' ? 'Sending' : '—';
        const acceptance = el('td'), badge = statusBadge(status, 'access-status');
        append(acceptance, badge);
        if (member.acceptedAt && member.status === 'accepted') append(acceptance, el('small', new Date(member.acceptedAt).toLocaleDateString()));
        append(row, person, acceptance, el('td', member.status === 'accepted' && member.scope === 'team' || delivery === '—' ? '' : delivery));
        const controls = el('td');
        if (member.status === 'pending' && (!member.delivery || member.delivery === 'not_sent' || member.delivery === 'failed'))
          append(controls, action(member.delivery === 'failed' ? 'Retry invitation' : 'Send invitation', async () => {
            await finish(await write({ action: member.delivery === 'failed' ? 'retry_invitation' : 'invite', email: member.email }));
          }));
        if (member.status !== 'revoked' && !(member.role === 'team_admin' && team.members.filter(person => person.role === 'team_admin' && person.status === 'accepted').length === 1)) append(controls, action('Revoke', async () => {
          if (await confirm('Revoke team access?', el('p', 'Remove ' + member.email + ' from ' + team.teamName + ' and all its agents?'), 'Revoke access')) await finish(await write({ action: 'revoke', email: member.email }));
        }));
        append(row, controls); append(tbody, row); rows.push({ node: row, text: member.email.toLowerCase() });
      }
      const migration = el('details'); migration.className = 'access-migration'; append(migration, el('summary', team.migration.completed ? 'Legacy access retired' : 'Legacy migration'));
      if (team.migration.completed) append(migration, el('p', 'Migrated by ' + team.migration.completedBy + ' · ' + new Date(team.migration.completedAt!).toLocaleString()));
      else {
        append(migration, el('p', team.migration.candidates.length + ' legacy users to invite to this team. Wildcard rules will be retired. Accepted team members, pending invitations and revocations are preserved.'));
        append(migration, action('Review migration', async () => {
          const detail = el('div'); append(detail, el('p', 'These people will receive a team invitation. They must accept before accessing any team agent. This replaces their old individual-agent access.'));
          const list = el('ul'); for (const candidate of team.migration.candidates) append(list, el('li', candidate.email)); append(detail, list);
          append(detail, el('p', 'Team agents: ' + team.agents.map(agent => agent.name).join(', ')));
          if (team.migration.preservedEmails.length) append(detail, el('p', 'Existing membership retained: ' + team.migration.preservedEmails.join(', ')));
          if (team.migration.retiredPatterns.length) { const retired = el('details'); append(retired, el('summary', 'Rules being retired'), el('p', team.migration.retiredPatterns.join(', '))); append(detail, retired); }
          if (!await confirm('Migrate ' + team.teamName + '?', detail, 'Migrate and send team invitations')) return;
          let result = await write({ action: 'migrate_legacy' });
          try {
            for (const [index, candidate] of team.migration.candidates.entries()) {
              if (!current()) break;
              message.textContent = 'Sending team invitations · ' + (index + 1) + ' of ' + team.migration.candidates.length;
              result = await write({ action: 'invite', email: candidate.email }, result.revision);
              if (result.invitationWarning) break;
            }
          } finally { await finish(result); }
        }));
      }
      append(card, migration); append(root, card); cards.push({ node: card, team, rows });
    }
    const filter = () => {
      const query = search.value.trim().toLowerCase();
      for (const card of cards) {
        const matchesTeam = (card.team.teamName + ' ' + card.team.agents.map(agent => agent.name).join(' ')).toLowerCase().includes(query);
        for (const row of card.rows) row.node.hidden = !matchesTeam && !row.text.includes(query);
        card.node.hidden = !matchesTeam && !card.rows.some(row => !row.node.hidden);
      }
    };
    search.oninput = filter; filter();
  }
  await load();
}

