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
      signal: AbortSignal.timeout(body ? 45000 : 30000), headers: body ? { 'Content-Type': 'application/json',
        'X-AGLIT-CSRF': csrf ? decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)) : '' } : {},
      body: body ? JSON.stringify(body) : undefined });
    const data = await response.json() as { error?: string };
    if (response.status === 401 || response.status === 403) root.replaceChildren();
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
    let selectedId: string | null = null;
    if (location.hash.startsWith('#team=')) { try { selectedId = decodeURIComponent(location.hash.slice(6)); } catch { selectedId = ''; } }
    const selectedTeam = snapshot.teams.find(team => team.teamId === selectedId);
    document.querySelector('#team-title')!.textContent = selectedId ? selectedTeam?.teamName ?? 'Team unavailable' : 'Teams';
    (document.querySelector('#team-back') as HTMLAnchorElement).hidden = selectedId === null;
    (document.querySelector('#team-console') as HTMLAnchorElement).hidden = selectedId !== null;
    root.replaceChildren();
    const intro = el('p', snapshot.canMonitorAllTeams
      ? 'Monitoring all managed teams. Member emails and access status are visible. You can change access only for teams you administer.'
      : 'Only teams you administer are shown. An invitation email is sent when you add a person. They get access to every team agent after accepting.');
    const search = el('input'); search.type = 'search'; search.placeholder = 'Find a person, team or agent'; search.setAttribute('aria-label', 'Find access'); search.value = query;
    const coverage = el('p', 'Centrally registered managed teams. Customer installations are not synchronized yet.'); coverage.className = 'muted';
    if (selectedId === null) {
      append(root, intro, coverage, search);
      if (snapshot.partial) { const warning = el('p', 'Some team policies could not be read. Refresh before making changes; missing teams do not mean nobody has access.'); warning.setAttribute('role', 'alert'); append(root, warning); }
      if (!snapshot.teams.length) append(root, el('p', snapshot.canMonitorAllTeams ? 'No managed teams available.' : 'No administered teams available.'));
      const list = el('nav'); list.className = 'team-list'; list.setAttribute('aria-label', 'Teams');
      const rows: { node: HTMLElement; text: string }[] = [];
      for (const team of snapshot.teams) {
        const link = el('a'); link.className = 'team-list-row'; link.href = '#team=' + encodeURIComponent(team.teamId);
        const copy = el('span'); copy.className = 'team-list-copy';
        append(copy, el('strong', team.teamName), el('small', team.workspaceName + ' · ' + team.members.filter(member => member.status === 'accepted').length + ' accepted · ' + team.members.filter(member => member.status === 'pending').length + ' pending'));
        const arrow = el('span', '→'); arrow.className = 'team-list-arrow'; arrow.setAttribute('aria-hidden', 'true');
        append(link, copy, arrow); append(list, link);
        rows.push({ node: link, text: (team.teamName + ' ' + team.workspaceName + ' ' + team.agents.map(agent => agent.name).join(' ') + ' ' + team.members.map(member => member.email).join(' ')).toLowerCase() });
      }
      append(root, list);
      const filterList = () => { const term = search.value.trim().toLowerCase(); for (const row of rows) row.node.hidden = !row.text.includes(term); };
      search.oninput = filterList; filterList();
      return;
    }
    if (!selectedTeam) { append(root, el('p', 'This team is unavailable or you no longer have access to it.')); return; }
    append(root, intro, coverage, search);
    if (snapshot.partial) {
      const warning = el('p', 'Some team policies could not be read. Refresh before making changes; missing teams do not mean nobody has access.'); warning.setAttribute('role', 'alert'); append(root, warning);
    }
    if (!snapshot.teams.length) append(root, el('p', snapshot.canMonitorAllTeams ? 'No managed teams available.' : 'No administered teams available.'));
    const cards: { node: HTMLElement; team: Team; rows: { node: HTMLElement; text: string }[] }[] = [];
    for (const team of [selectedTeam]) {
      const card = el('section'); card.className = 'access-team'; card.setAttribute('aria-label', team.teamName + ' access');
      const heading = el('div'); heading.className = 'resource-top';
      const counts = el('small', team.members.filter(member => member.status === 'accepted').length + ' accepted · ' +
        team.members.filter(member => member.status === 'pending').length + ' pending');
      append(heading, el('h2', team.teamName), counts, statusBadge(team.canManage ? 'Administrator' : 'Read-only monitoring', 'access-status'));
      const agents = el('p', team.companyId + ' · ' + team.workspaceName + ' · Team agents: ' + team.agents.map(agent => agent.name).join(', ')); agents.className = 'muted';
      append(card, heading, agents);
      const write = async (body: Record<string, unknown>, revision = team.revision) => request({ ...body, teamId: team.teamId, expectedRevision: revision }) as Promise<Team>;
      const finish = async (result: Team) => { await load(); if (current()) message.textContent = result.invitationWarning ?? ''; };
      if (team.canManage) {
        const form = el('form'); form.className = 'access-add';
        const email = el('input'); email.type = 'email'; email.required = true; email.maxLength = 254; email.placeholder = 'person@example.com'; email.setAttribute('aria-label', team.teamName + ' email');
        const save = el('button', 'Send invitation'); save.type = 'submit'; save.className = 'primary';
        append(form, email, save); append(card, form);
        form.onsubmit = async event => {
          event.preventDefault();
          const recipient = email.value.trim().toLowerCase();
          const existing = team.members.find(member => member.email === recipient);
          if (existing?.status === 'accepted') { message.textContent = 'This person already has team access.'; return; }
          if (existing?.status === 'pending' && existing.delivery === 'sent') { message.textContent = 'Invitation already sent. This person still needs to accept it.'; return; }
          if (existing?.status === 'pending' && (existing.delivery === 'uncertain' || existing.delivery === 'sending')) {
            message.textContent = 'Delivery may already be in progress. Check the sender’s Sent mail before trying again.'; return;
          }
          save.disabled = true; save.textContent = 'Sending…'; message.textContent = 'Sending invitation to ' + recipient + '…';
          try {
            const result = await write({ action: existing?.status === 'pending' && existing.delivery === 'failed' ? 'retry_invitation' : 'invite', email: recipient });
            await load();
            if (current()) {
              const updated = result.members.find(member => member.email === recipient);
              message.textContent = result.invitationWarning ?? (updated?.delivery === 'sent'
                ? 'Invitation sent to ' + recipient + '. They can accept it using that email address.'
                : updated?.delivery === 'failed' ? 'Email delivery failed. Check the sender, then enter this email to retry.'
                : updated?.delivery === 'uncertain' ? 'Delivery is uncertain. Check Sent before trying again.'
                : 'Invitation saved, but email delivery is not confirmed. Refresh to check its status.');
            }
          } catch (error) { await load().catch(() => {}); message.textContent = error instanceof Error ? error.message : 'Invitation could not finish'; }
          finally { save.disabled = false; save.textContent = 'Send invitation'; }
        };
      }
      const tableWrap = el('div'); tableWrap.className = 'access-table-wrap';
      const table = el('table'); table.className = 'access-table'; table.setAttribute('aria-label', team.teamName + ' members');
      const head = el('tr'); append(head, el('th', 'Person'), el('th', 'Acceptance'), el('th', 'Invitation'), el('th', 'Actions'));
      const thead = el('thead'); append(thead, head); const tbody = el('tbody'); append(table, thead, tbody); append(tableWrap, table); append(card, tableWrap);
      const rows: { node: HTMLElement; text: string }[] = [];
      for (const member of team.members) {
        const row = el('tr'), person = el('td', member.email);
        if (member.role === 'team_admin') append(person, el('small', 'Administrator'));
        const status = member.status === 'accepted' ? 'Accepted' : member.status === 'pending' ? 'Not accepted' : 'Revoked';
        const delivery = member.delivery === 'not_sent' ? 'Not sent yet' : member.delivery === 'sent' ? 'Sent' : member.delivery === 'failed' ? 'Delivery failed' : member.delivery === 'uncertain' ? 'Delivery uncertain · inspect first' : member.delivery === 'sending' ? 'Sending' : '—';
        const acceptance = el('td'), badge = statusBadge(status, 'access-status');
        append(acceptance, badge);
        if (member.acceptedAt && member.status === 'accepted') append(acceptance, el('small', new Date(member.acceptedAt).toLocaleDateString()));
        append(row, person, acceptance, el('td', member.status !== 'pending' || delivery === '—' ? '' : delivery));
        const controls = el('td');
        if (team.canManage && member.status !== 'revoked' && !(member.role === 'team_admin' && team.members.filter(person => person.role === 'team_admin' && person.status === 'accepted').length === 1)) append(controls, action('Revoke', async () => {
          if (await confirm('Revoke team access?', el('p', 'Remove ' + member.email + ' from ' + team.teamName + ' and all its agents?'), 'Revoke access')) await finish(await write({ action: 'revoke', email: member.email }));
        }));
        append(row, controls); append(tbody, row); rows.push({ node: row, text: member.email.toLowerCase() });
      }
      append(root, card); cards.push({ node: card, team, rows });
    }
    const filter = () => {
      const query = search.value.trim().toLowerCase();
      for (const card of cards) {
        const matchesTeam = (card.team.companyId + ' ' + card.team.teamName + ' ' + card.team.agents.map(agent => agent.name).join(' ')).toLowerCase().includes(query);
        for (const row of card.rows) row.node.hidden = !matchesTeam && !row.text.includes(query);
        card.node.hidden = !matchesTeam && !card.rows.some(row => !row.node.hidden);
      }
    };
    search.oninput = filter; filter();
  }
  await load();
}
