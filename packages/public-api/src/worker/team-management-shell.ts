import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import type { components } from '@aglit-ai/types/generated/public-api-types';

/** Serialized into the nonce-protected team-management page. */
export async function teamManagementBrowser() {
  type Team = components['schemas']['TeamManagementTeam'];
  const root = document.querySelector('#teams')!, message = document.querySelector('#message')!;
  const current = () => ['/', '/team', '/access'].includes(location.pathname);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
    const node = document.createElement(tag); if (text) node.textContent = text; return node;
  };
  const append = (parent: Node, ...children: (Node | string)[]) => {
    for (const child of children) parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  };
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
  const action = (label: string, run: () => Promise<void>) => {
    const node = el('button', label); node.type = 'button';
    node.onclick = async () => { node.disabled = true; message.textContent = '';
      try { await run(); } catch (error) { message.textContent = error instanceof Error ? error.message : 'Team access update failed'; }
      finally { node.disabled = false; } };
    return node;
  };
  const confirm = (title: string, detail: HTMLElement, submitLabel: string): Promise<boolean> => new Promise(resolve => {
    const dialog = el('dialog'), content = el('div'); content.className = 'dialog-content';
    const cancel = el('button', 'Cancel'), submit = el('button', submitLabel); submit.className = 'primary';
    let accepted = false; cancel.onclick = () => dialog.close();
    submit.onclick = () => { accepted = true; dialog.close(); };
    const footer = el('div'); footer.className = 'dialog-footer'; append(footer, cancel, submit);
    append(content, el('h2', title), detail, footer); append(dialog, content); append(document.body, dialog);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(accepted); }, { once: true });
    dialog.showModal(); cancel.focus();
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
        const acceptance = el('td'), badge = el('span', status); badge.className = 'access-status';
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

export function teamManagementShell(nonce: string) {
  const spec = GENERATED_PUBLIC_API_ROUTE_SPECS['/team/access'];
  const routes = { access: (spec.target === 'api' ? '/api' : '') + spec.pathTemplate };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Teams</title><style nonce="${nonce}">${teamStyle}</style></head><body class="access-page"><main><header><div><div class="eyebrow">Aglit / Administration</div><h1>Teams</h1><p class="muted">Manage invitations and team access.</p></div><div class="refresh-tools"><span id="sync-state" class="sync-state" role="status"></span><button id="refresh" type="button">Refresh</button></div></header><p id="message" role="status"></p><div id="teams"></div></main><script nonce="${nonce}">window.teamManagementRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});const render=${teamManagementBrowser.toString()};let pending=false;async function refresh(){if(pending)return;pending=true;document.getElementById('refresh').disabled=true;const status=document.getElementById('sync-state');status.textContent='Loading...';try{await render();status.textContent='Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});}catch(error){document.getElementById('message').textContent=error instanceof Error?error.message:'Unable to read team access';status.textContent='Refresh to retry';}finally{pending=false;document.getElementById('refresh').disabled=false;}}document.getElementById('refresh').onclick=()=>{document.getElementById('message').textContent='';void refresh();};void refresh();</script></body></html>`;
}

const teamStyle = `
:root{color-scheme:light;--ink:#181818;--muted:#606060;--line:#e3e3e3;--accent:#222222;--soft:#fafafa}
*{box-sizing:border-box}body{margin:0;background:var(--soft);color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:1080px;margin:auto;padding:32px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:24px}h1{font-size:28px;letter-spacing:-.8px;margin:7px 0}h2{font-size:18px;margin:0}h3{font-size:13px;margin:0}p{line-height:1.55}small,.muted{font-size:12px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button,select,input{max-width:100%;font:inherit;border:1px solid #cfcfcf;background:#fff;color:var(--ink);border-radius:8px;padding:8px 11px;min-height:36px}button{cursor:pointer;margin:4px 5px 4px 0;font-weight:550}button:hover{background:#f5f5f5;border-color:#a0a0a0}button:disabled{color:#737373;background:#f5f5f5;border-color:var(--line);cursor:default;opacity:.8}button.primary{background:var(--accent);color:white;border-color:var(--accent)}button.primary:hover{background:#111111}button.primary:disabled{background:#e5e5e5;color:#737373;border-color:var(--line)}:focus-visible{outline:3px solid #555555;outline-offset:3px}summary{cursor:pointer}summary:hover{color:var(--accent)}[hidden]{display:none!important}.eyebrow{font-size:10px;letter-spacing:1.5px;font-weight:700;text-transform:uppercase;color:var(--accent)}header p{margin:0}.refresh-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.sync-state{font-size:11px;color:var(--muted)}.sync-state[data-state=error]{color:#222;font-weight:600}.mono{font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.back{display:inline-block;margin:4px 0 20px;font-size:12px}.access-page main{max-width:1080px}.access-status{display:inline-block;border:1px solid var(--line);background:#fafafa;border-radius:6px;padding:4px 8px;font-size:11px}.access-team h2{font-size:16px}.access-team{background:#fff;border:1px solid var(--line);border-radius:12px;padding:24px;margin:20px 0}.access-add{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:20px}.access-add>input{min-width:230px;flex:1}.access-table-wrap{overflow-x:auto;margin:20px 0}.access-table{width:100%;border-collapse:collapse;text-align:left;white-space:nowrap}.access-table th,.access-table td{padding:12px 10px;border-bottom:1px solid var(--line);font-size:12px}.access-table th{font-size:11px;color:var(--muted);font-weight:550}.access-table small{display:block;font-size:10px;margin-top:5px;color:var(--muted)}.access-migration{border-top:1px solid var(--line);padding-top:16px}.access-migration p{font-size:12px;color:var(--muted)}
@media(max-width:640px){.access-team{padding:18px}.access-add{gap:8px}.access-add>input{min-width:0;flex:1 1 200px}.access-table{white-space:normal}.access-table thead{display:none}.access-table tbody{display:block}.access-table tr{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;row-gap:6px;padding:14px 0;border-bottom:1px solid var(--line)}.access-table td{display:block;padding:0;border:0}.access-table td:first-child{grid-column:1;overflow-wrap:anywhere}.access-table td:nth-child(2){grid-column:1;grid-row:2}.access-table td:nth-child(3){grid-column:1;grid-row:3;font-size:11px;color:var(--muted)}.access-table td:nth-child(3):empty{display:none}.access-table td:last-child{grid-column:2;grid-row:1/4;align-self:center}.access-table td:last-child button{font-size:11px;padding:6px 8px}.access-table-wrap{overflow:visible}}
dialog{width:calc(100% - 32px);max-width:660px;max-height:90vh;border:1px solid var(--line);border-radius:16px;padding:0;box-shadow:0 20px 90px #00000040;color:var(--ink)}dialog::backdrop{background:#0000005c}.dialog-content{padding:26px}.dialog-footer{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}.resource-top{display:flex;align-items:center;justify-content:space-between;gap:12px}.back{display:inline-block;margin:4px 0 20px}#message{font-size:12px;line-height:1.6}#message:empty{display:none}@media(max-width:560px){main{padding:24px 16px}header{align-items:flex-start}h1{font-size:26px}.dialog-content{padding:20px}}`;
