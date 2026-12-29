import { DISCONNECTED_COMPUTER_WARNING, TEAM_PAIRING_REQUIRED_WARNING } from '../../utils/employeeConnectionError';
import type { TeamSecuritySnapshot } from './index';
import { trackTopLoading } from '../../components/ui/top-loading-bar';
import type { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { TeamMount, TeamOwnershipPrompt, TeamPeopleCard, TeamPeopleContext, TeamPeopleUi } from './people';

import type { managementComponents } from '../../../../shared-ui/src/management/index';

type Team = components['schemas']['TeamManagementTeam'];
export type TeamPasswordCount = { count: number; incomplete: boolean };
type DetailTab = 'members' | 'squads' | 'projects' | 'models' | 'passwords' | 'security' | 'settings';
export type TeamDialogTabs = {
  teamId: string;
  items: { id: DetailTab; label: string }[];
  value: DetailTab;
  select: (id: string) => void;
};
type TeamNavigation = {
  showTabs: (tabs: TeamDialogTabs | null) => void;
  showDetail?: (name: string | null, owner?: string, ownership?: TeamOwnershipPrompt) => void;
  /** Provider sign-in for "Confirm it's you" when the account has no passkey. */
  signIn?: () => void;
  focusActiveTab: () => void;
  selected: string | null;
  select: (id: string | null, name?: string) => void;
  connect?: (id: string, teamName: string) => void;
  connectionWarning?: (deviceId: string) => string | undefined;
  rosterLabels?: { title: string; empty: string };
  mountModels?: TeamMount;
  mountProjects?: TeamMount;
  mountSessions?: TeamMount;
  mountInviteLink?: TeamMount;
  /** People, roles, squads and ownership. Present only with the team edition. */
  people?: TeamPeopleUi;
  loadPasswordCount?: (team: Team, signal: AbortSignal) => TeamPasswordCount | Promise<TeamPasswordCount>;
  mountPasswords?: (host: HTMLElement, team: Team, signal: AbortSignal, onCount: (count: number | null, incomplete: boolean) => void) => { clear: () => void };
  securityStatus?: (team: Team) => Promise<TeamSecuritySnapshot>;
  changeSecurity?: (snapshot: TeamSecuritySnapshot, required: boolean, teamName: string) => Promise<TeamSecuritySnapshot>;
  /** Asks an approved team computer to sign this computer into the team roster; returns what to do next. */
  admitComputer?: (team: Team, deviceId: string) => Promise<string>;
  saveTaskPrefix?: (team: Team, prefix: string) => Promise<void>;
  saveAutopilot?: (team: Team, enabled: boolean, signal: AbortSignal) => Promise<void>;
  createTeam?: (input: { name: string; requestId: string; deviceId: string }) => Promise<string>;
  /** The computer's own name with its employee and platform, for pickers. */
  computerLabel?: (deviceId: string, employeeName: string) => string;
  /** The computer this UI runs on (or the VM computer a Host window shows); null in a plain browser. */
  currentDeviceId?: () => string | null;
  /** A warning when the computer hosts accounts or models shared in its team's model pool. */
  modelPoolWarning?: (teamId: string, deviceId: string, signal: AbortSignal) => Promise<string | undefined>;
};

export async function teamManagementBrowser(management: typeof managementComponents, scope: Document | ShadowRoot = document, authHeaders: () => Record<string, string> = () => ({}), accessRoute?: string, isCurrent: () => boolean = () => true, signal?: AbortSignal, navigation?: TeamNavigation, createAccessClient?: typeof createTeamAccessClient, fetchTeam: typeof fetch = fetch) {
  const root = scope.querySelector('#teams')!, message = scope.querySelector('#message')!;
  const current = () => isCurrent() && (scope instanceof Document || scope.host.isConnected);
  const { element: el, append, actionButton, confirmDialog: confirm, statusBadge, dialogFrame, dialogActions } = management();
  const request = async (body?: unknown, routeOverride?: string, clearOnForbidden = true) => {
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    const route = routeOverride ?? accessRoute ?? (window as unknown as { teamManagementRoutes: Record<string, string> }).teamManagementRoutes.access;
    const headers = new Headers(authHeaders());
    if (body) {
      headers.set('Content-Type', 'application/json');
      if (csrf) headers.set('X-AGLIT-CSRF', decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)));
    }
    const response = await fetchTeam(route, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(body ? 45000 : 30000)]) : AbortSignal.timeout(body ? 45000 : 30000), headers,
      body: body ? JSON.stringify(body) : undefined });
    const data = await response.json() as { error?: string; code?: string };
    if (!response.ok) {
      const sent = (body ?? {}) as { action?: unknown; teamId?: unknown };
      console.warn('[Teams] Request refused', { route, status: response.status, code: data.code ?? null,
        reason: data.error ?? null, action: sent.action ?? null, teamId: sent.teamId ?? null });
    }
    // The server asks for "Confirm it's you" only when an action really needs it; keep the page.
    if (response.status === 403 && data.code === 'human_team_session_required')
      throw Object.assign(Error(data.error || 'Confirm it’s you to manage teams.'), { name: 'ConfirmIdentityRequired' });
    if (current() && (response.status === 401 || (response.status === 403 && clearOnForbidden))) root.replaceChildren();
    if (response.status === 401) throw Error('Sign in to manage your teams.');
    if (!response.ok) throw Object.assign(Error(data.error || 'Unable to load teams.'), { status: response.status });
    return data;
  };
  if (!createAccessClient) throw Error('Teams runtime API unavailable');
  const listed = createAccessClient(request);
  // Revoke names one person. When the list on screen is older than the team (an invitation was
  // accepted, a squad changed), read the current revision and send the same revoke once more.
  const access: typeof listed = { ...listed, update: async body => {
    try { return await listed.update(body); } catch (error) {
      if (body.action !== 'revoke' || (error as { status?: number } | null)?.status !== 409) throw error;
      const fresh = (await listed.list()).teams.find(team => team.teamId === body.teamId);
      if (!fresh || fresh.revision === body.expectedRevision) throw error;
      return listed.update({ ...body, expectedRevision: fresh.revision });
    }
  } };
  const isConfirmIdentityRequired = (error: unknown) => error instanceof Error &&
    (error.name === 'ConfirmIdentityRequired' || error.message === 'Confirm it’s you to manage teams.');
  const action = (label: string, run: () => Promise<void>) => actionButton(label, run, {
    before: () => { message.textContent = ''; },
    onError: error => {
      message.textContent = error instanceof Error ? error.message : 'Team access update failed';
      if (isConfirmIdentityRequired(error)) message.append(' ', confirmButton());
    },
  });
  const personalOpen = new Set<string>();
  const warningDevices = new WeakMap<HTMLElement, Team['agents']>();
  const pairingActions = new WeakMap<HTMLElement, Team['agents']>();
  const deviceNames = new Intl.ListFormat('en', { type: 'conjunction' });
  const updateWarnings = () => {
    for (const element of root.querySelectorAll<HTMLElement>('.team-connection-warning')) {
      if (!warningDevices.has(element)) continue;
      const disconnected: string[] = [];
      const warnings = new Set<string>();
      for (const device of warningDevices.get(element) ?? []) {
        const warning = navigation?.connectionWarning?.(device.deviceId);
        if (warning === DISCONNECTED_COMPUTER_WARNING) disconnected.push(device.name);
        else if (warning) warnings.add(warning);
      }
      if (disconnected.length) {
        const verb = disconnected.length === 1 ? 'is' : 'are';
        warnings.add(`${deviceNames.format(disconnected)} ${verb} disconnected.`);
      }
      const message = [...warnings].join(' ');
      element.hidden = !message;
      element.textContent = message ? '!' : '';
      element.title = message;
      element.setAttribute('aria-label', message);
    }
    for (const element of root.querySelectorAll<HTMLElement>('.team-pairing-action')) {
      element.hidden = !pairingActions.get(element)?.some(device =>
        navigation?.connectionWarning?.(device.deviceId) === TEAM_PAIRING_REQUIRED_WARNING);
    }
  };
  scope.addEventListener('aglit:team-connection-status', updateWarnings, { signal });
  const connectionBadge = (devices: Team['agents']) => {
    const badge = el('span');
    badge.className = 'team-connection-warning';
    warningDevices.set(badge, devices);
    badge.setAttribute('role', 'img');
    badge.hidden = true;
    return badge;
  };
  const deviceRoster = (devices: Team['agents']) => devices.map(device => {
    const label = el('span');
    label.dataset.deviceId = device.deviceId;
    append(label, el('span', device.name), connectionBadge([device]));
    return label;
  });
  const counts = (team: Team) => team.members.filter(member => member.status === 'accepted').length + ' collaborators · ' + team.agents.length + ' employees';
  const ownerText = (team: Team) => {
    const accepted = team.members.filter(member => member.status === 'accepted');
    const owner = accepted.find(member => member.isOwner);
    if (owner) return 'Owner: ' + owner.email + (owner.isSelf ? ' (you)' : '');
    const admins = accepted.filter(member => member.role === 'team_admin').map(member => member.email);
    return admins.length ? 'Admin: ' + admins.join(', ') : '';
  };
  // "Confirm it's you": a computer-shared session (agents use it too) proves the person with
  // a passkey, and this browser gets its own human session. No passkey: provider sign-in.
  const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const encode = (value: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const post = async (path: string, body: unknown) => {
    const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
    const headers = new Headers(authHeaders());
    headers.set('Content-Type', 'application/json');
    if (csrf) headers.set('X-AGLIT-CSRF', decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)));
    const response = await fetchTeam(path, { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000) });
    return { status: response.status, data: await response.json().catch(() => ({})) as Record<string, any> };
  };
  const confirmIdentity = async () => {
    const start = await post('/api/users/me/session/confirm', {});
    if (start.status === 200) { await load(); return; }
    if (start.status === 409 && start.data.code === 'passkey_unavailable') {
      if (navigation?.signIn) { navigation.signIn(); return; }
      throw Error(start.data.error || 'Sign in with Google to confirm it’s you.');
    }
    if (start.status !== 428 || typeof start.data.verificationUrl !== 'string' || typeof start.data.ticket !== 'string')
      throw Error(start.data.error || 'Could not confirm it’s you. Try again.');
    if (!window.isSecureContext || !navigator.credentials) throw Error('This browser does not support passkeys.');
    const verification = new URL(start.data.verificationUrl);
    const base = verification.pathname.replace(/page$/, ''), ticket = verification.hash.slice(1);
    const options = await post(base + 'options', { ticket });
    if (options.status !== 200) throw Error(options.data.error || 'Passkey verification is unavailable.');
    const publicKey = options.data.options;
    publicKey.challenge = decode(publicKey.challenge);
    publicKey.allowCredentials = (publicKey.allowCredentials ?? []).map((entry: { id: string }) => ({ ...entry, id: decode(entry.id) }));
    const credential = await navigator.credentials.get({ publicKey }) as PublicKeyCredential | null;
    if (!credential) throw Error('Passkey verification was canceled.');
    const assertion = credential.response as AuthenticatorAssertionResponse;
    const verified = await post(base + 'verify', { ticket, credential: { id: credential.id, rawId: encode(credential.rawId), type: credential.type,
      response: { clientDataJSON: encode(assertion.clientDataJSON), authenticatorData: encode(assertion.authenticatorData),
        signature: encode(assertion.signature), userHandle: assertion.userHandle ? encode(assertion.userHandle) : null },
      clientExtensionResults: credential.getClientExtensionResults(), authenticatorAttachment: credential.authenticatorAttachment } });
    if (verified.status !== 200) throw Error(verified.data.error || 'Passkey verification failed.');
    const completed = await post(base + 'complete', { ticket: start.data.ticket });
    if (completed.status !== 200) throw Error(completed.data.error || 'Could not confirm it’s you. Try again.');
    await load();
  };
  const confirmButton = () => {
    const button = action('Confirm it’s you', confirmIdentity);
    button.classList.add('primary', 'team-confirm-identity');
    button.title = 'Use your passkey (Touch ID) or Google to manage teams in this browser';
    return button;
  };
  const ownershipPrompt = (team: Team) => navigation?.people?.ownershipPrompt(people, team);
  const ownerLine = (team: Team, className: string, withActions = false) => {
    const text = ownerText(team);
    const line = el('div', undefined, className + ' team-owner-line');
    line.hidden = !text;
    const owner = el('small', text);
    if (text) owner.title = text;
    append(line, owner);
    const prompt = ownershipPrompt(team);
    if (prompt) {
      append(line, el('small', '(' + prompt.text + ')', 'team-owner-request'));
      const buttons = el('span', undefined, 'team-owner-actions');
      if (withActions) for (const item of prompt.actions) append(buttons, action(item.label, item.run));
      buttons.querySelectorAll('button').forEach((button, index) => { if (prompt.actions[index]?.primary) button.classList.add('primary'); });
      append(line, buttons);
    }
    return line;
  };
  const paginate = (rows: HTMLElement[], controls: HTMLElement, label: string) => {
    const pageSize = 8;
    let page = 0;
    const previous = el('button', 'Previous'), next = el('button', 'Next'), status = el('small');
    previous.type = next.type = 'button';
    controls.className = 'team-pagination';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', label);
    status.setAttribute('aria-live', 'polite');
    append(controls, previous, status, next);
    const show = () => {
      const pages = Math.ceil(rows.length / pageSize);
      rows.forEach((row, index) => { row.hidden = Math.floor(index / pageSize) !== page; });
      controls.hidden = pages <= 1;
      previous.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      status.textContent = pages > 1 ? `Page ${page + 1} of ${pages}` : '';
    };
    previous.onclick = () => { if (!previous.disabled) { page--; show(); } };
    next.onclick = () => { if (!next.disabled) { page++; show(); } };
    show();
  };
  const roster = (label: string, names: (string | HTMLElement)[], empty: string, button?: HTMLButtonElement) => {
    const section = el('section'), list = el('ul'), controls = el('div');
    section.className = 'team-roster';
    const heading = el('h3', label);
    if (button) {
      const header = el('div', undefined, 'team-roster-heading');
      append(header, heading, button);
      append(section, header);
    } else append(section, heading);
    if (!names.length) { append(section, el('p', empty)); return section; }
    const rows = names.map(name => {
      if (typeof name === 'string') return el('li', name);
      const item = el('li');
      append(item, name);
      return item;
    });
    append(list, ...rows);
    append(section, list, controls);
    paginate(rows, controls, label + ' pages');
    return section;
  };
  const create = (computers: (Team['agents'][number] & { teamId: string })[]) => action('Create a team', async () => {
    if (!navigation?.createTeam) throw Error('Open Teams in Console settings to create a team.');
    if (!computers.length) throw Error('Register a computer that is not already managing a team.');
    if (!current()) return;
    const { dialog, content } = dialogFrame('Create a team');
    const form = el('form'), name = el('input');
    name.required = true; name.maxLength = 100; name.placeholder = 'Team name'; name.setAttribute('aria-label', 'Team name');
    const nameLabel = el('label', 'Team name'); append(nameLabel, name);
    const manager = el('select');
    manager.required = true; manager.setAttribute('aria-label', 'Managing computer');
    const placeholder = el('option', 'Choose a computer'); placeholder.value = '';
    append(manager, placeholder);
    const here = navigation.currentDeviceId?.() ?? null;
    const choices = computers.map(computer => ({ computer, local: computer.deviceId === here,
      label: navigation.computerLabel?.(computer.deviceId, computer.name) ?? computer.name }));
    choices.sort((a, b) => Number(b.local) - Number(a.local));
    for (const { computer, local, label } of choices) {
      const option = el('option', local ? label + ' (This computer)' : label); option.value = computer.deviceId;
      append(manager, option);
    }
    // The computer the user is on manages the new team unless they choose another.
    if (choices[0]?.local) manager.value = choices[0].computer.deviceId;
    const managerLabel = el('label', 'Managing computer'); append(managerLabel, manager);
    const poolWarning = el('p', undefined, 'team-dialog-note'); poolWarning.setAttribute('role', 'status'); poolWarning.hidden = true;
    let poolCheck: AbortController | undefined;
    const checkPool = () => {
      poolCheck?.abort(); poolWarning.hidden = true; poolWarning.textContent = '';
      const computer = computers.find(item => item.deviceId === manager.value);
      if (!computer || !navigation.modelPoolWarning) return;
      const check = poolCheck = new AbortController();
      void navigation.modelPoolWarning(computer.teamId, computer.deviceId, check.signal).then(warning => {
        if (check.signal.aborted || !warning) return;
        poolWarning.textContent = warning; poolWarning.hidden = false;
      }).catch(() => {});
    };
    manager.onchange = checkPool;
    const error = el('p'); error.setAttribute('role', 'alert');
    const cancel = el('button', 'Cancel'); cancel.type = 'button'; cancel.onclick = () => dialog.close();
    const save = el('button', 'Create team'); save.type = 'submit'; save.className = 'primary team-create';
    const requestId = crypto.randomUUID();
    append(form, el('p', 'The selected computer and its employees will move to the new team.'), nameLabel, managerLabel, poolWarning, error, dialogActions(cancel, save));
    append(content, form); append(scope instanceof Document ? scope.body : scope, dialog);
    let saving = false;
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || !name.value.trim() || !computers.some(computer => computer.deviceId === manager.value)) return;
      saving = true; save.disabled = true; cancel.disabled = true; name.disabled = true; manager.disabled = true;
      save.textContent = 'Creating…'; error.textContent = '';
      try {
        const id = await navigation.createTeam!({ name: name.value.trim(), requestId, deviceId: manager.value });
        if (!current()) return;
        dialog.close(); navigation.select(id, name.value.trim());
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : 'Team creation could not be confirmed. Refresh your teams before retrying.';
        if (isConfirmIdentityRequired(failure)) error.append(' ', confirmButton());
      } finally {
        saving = false; save.disabled = false; cancel.disabled = false; name.disabled = false; manager.disabled = false; save.textContent = 'Create team';
      }
    };
    dialog.addEventListener('close', () => { poolCheck?.abort(); dialog.remove(); }, { once: true });
    dialog.showModal(); name.focus(); checkPool();
  });

  const deviceSecurityControl = (team: Team) => {
    const field = el('label', undefined, 'team-security-control');
    const copy = el('span');
    const feedback = el('small', 'Checking team devices…');
    feedback.setAttribute('role', 'status');
    append(copy, el('strong', 'Require device 2FA'), feedback);
    const toggle = el('input');
    toggle.type = 'checkbox'; toggle.hidden = true; toggle.disabled = true;
    toggle.setAttribute('role', 'switch');
    append(field, copy, toggle);
    let value: TeamSecuritySnapshot | undefined;
    let loading = false;
    const visible = () => current() && field.isConnected;
    const show = (next: TeamSecuritySnapshot) => {
      value = next;
      toggle.checked = next.requireTwoFactor;
      toggle.hidden = false;
      toggle.disabled = !team.canManage || Boolean(next.pending) || !navigation?.changeSecurity;
      feedback.textContent = next.pending
        ? `${next.pending.acknowledged} of ${next.pending.total} devices acknowledged. Change pending.`
        : next.requireTwoFactor
          ? 'A new browser needs a code from a trusted team computer.'
          : 'A new browser can connect to a trusted team computer without a code.';
      // Directory entries can outlive a computer's trusted enrollment.
      const trusted = new Set(next.proposal.computers.map(peer => peer.deviceId));
      const missing = team.agents.filter(agent => !trusted.has(agent.deviceId));
      if (missing.length) {
        const names = missing.map(agent => agent.name || agent.deviceId).join(', ');
        feedback.textContent += ` Outside the current verification roster (${missing.length} of ${team.agents.length} listed computers) — ${names}. Check enrollment before relying on this setting for them.`;
      }
    };
    const load = async () => {
      if (loading || !navigation?.securityStatus) return;
      loading = true;
      try {
        const next = await navigation.securityStatus(team);
        if (visible()) show(next);
      } catch (error) {
        // Device routes answer machine codes such as device_forbidden; never show those raw.
        const text = error instanceof Error ? error.message : '';
        if (!visible()) return;
        value = undefined;
        toggle.disabled = true;
        toggle.hidden = true;
        feedback.textContent = 'Device 2FA status unavailable. ' + (text && !/^[a-z0-9_]+$/.test(text) ? text
          : text === 'device_forbidden'
            ? 'This team’s managing computer isn’t available to you right now. Open it, then reopen Security.'
            : 'Connect a team device to read its security.');
      } finally { loading = false; }
    };
    toggle.onchange = async () => {
      if (!value || !navigation?.changeSecurity) return;
      const required = toggle.checked;
      toggle.checked = value.requireTwoFactor;
      toggle.disabled = true;
      try {
        const next = await navigation.changeSecurity(value, required, team.teamName);
        if (visible()) show(next);
      } catch (error) {
        if (visible()) {
          feedback.textContent = error instanceof Error ? error.message : 'Unable to confirm the security change.';
          await load();
        }
      }
    };
    return { field, load };
  };

  let activeTab: DetailTab = 'members';
  let detailRender: AbortController | undefined;
  const mountPasswords = (team: Team, container: HTMLElement, countLabel?: HTMLElement) => {
    if (!navigation?.mountPasswords || !detailRender) return;
    const renderSignal = signal ? AbortSignal.any([signal, detailRender.signal]) : detailRender.signal;
    const host = el('div');
    append(container, host);
    if (countLabel) countLabel.textContent = counts(team);
    return navigation.mountPasswords(host, team, renderSignal, (count, incomplete) => {
      if (!current() || renderSignal.aborted || !countLabel?.isConnected) return;
      const label = count === null || incomplete && count === 0 ? 'Shared passwords unavailable' :
        passwordCount(count);
      countLabel.textContent = counts(team) + ' · ' + label;
      countLabel.title = incomplete ? 'Some team computers could not be reached.' : '';
    });
  };
  const passwordCount = (count: number) => `${count} shared password${count === 1 ? '' : 's'}`;
  type PendingTransfer = { requestId: string; deviceId: string; targetTeamId: string; targetTeamName: string;
    recipientEmail: string; fingerprint: string; expiresAt: number; removesManager: boolean };
  const TRANSFER_ROUTE = '/api/team/computer-transfer';
  // A pending transfer sits on the transferred computer's own row, with Approve and Decline beside it.
  const showPendingTransfers = (team: Team, section: HTMLElement, renderSignal: AbortSignal) => {
    const visible = () => current() && !renderSignal.aborted && section.isConnected;
    void request({ action: 'list', teamId: team.teamId }, TRANSFER_ROUTE, false).then(data => {
      const transfers = (data as { transfers?: PendingTransfer[] }).transfers ?? [];
      if (!visible()) return;
      for (const transfer of transfers) {
        const agent = team.agents.find(item => item.deviceId === transfer.deviceId);
        const row = section.querySelector<HTMLElement>(`[data-device-id="${CSS.escape(transfer.deviceId)}"]`)?.closest('li');
        if (!agent || !row || row.querySelector('.team-transfer-pending')) continue;
        const minutes = Math.max(1, Math.round((transfer.expiresAt - Date.now()) / 60000));
        const key = transfer.fingerprint.slice(0, 12);
        const block = el('div', undefined, 'team-transfer-pending');
        block.setAttribute('role', 'group');
        block.setAttribute('aria-label', 'Pending transfer of ' + agent.name);
        const copy = el('span', undefined, 'team-transfer-copy');
        const detail = el('small', 'To ' + transfer.targetTeamName + ' · requested by ' + transfer.recipientEmail +
          ' · key ' + key + ' · expires in ' + minutes + ' min');
        detail.title = 'Computer key ' + transfer.fingerprint;
        append(copy, el('strong', 'Transfer requested'), detail);
        if (transfer.removesManager) append(copy, el('small', 'This computer manages ' + team.teamName + '. Approving leaves the team without a managing computer.', 'team-transfer-warning'));
        const decline = action('Decline', async () => {
          await request({ action: 'decline', requestId: transfer.requestId, deviceId: transfer.deviceId }, TRANSFER_ROUTE, false);
          if (!current()) return;
          block.remove();
          message.textContent = 'Declined the transfer of ' + agent.name + '. It stays in ' + team.teamName + '.';
        });
        decline.setAttribute('aria-label', 'Decline transfer of ' + agent.name);
        const approve = action('Approve', async () => {
          const details = el('div');
          append(details,
            el('p', agent.name + ' will leave ' + team.teamName + ' and join ' + transfer.targetTeamName + ', owned by ' + transfer.recipientEmail + '. Existing team access to this computer will end.'),
            el('p', 'Before approving, check that the original computer shows key ' + key + '.'));
          if (transfer.removesManager) append(details, el('p', team.teamName + ' will have no managing computer until you choose another.'));
          if (!await confirm('Approve transfer of ' + agent.name + '?', details, 'Approve transfer')) return;
          await request({ action: 'approve', requestId: transfer.requestId, deviceId: transfer.deviceId,
            recipientEmail: transfer.recipientEmail, fingerprint: transfer.fingerprint,
            leaveSourceWithoutManager: transfer.removesManager }, TRANSFER_ROUTE, false);
          if (!current()) return;
          message.textContent = 'Transfer approved. Finish on the original computer.';
          void load().catch(() => {});
        });
        approve.classList.add('primary');
        approve.setAttribute('aria-label', 'Approve transfer of ' + agent.name);
        const buttons = el('span', undefined, 'team-transfer-actions');
        append(buttons, decline, approve);
        append(block, copy, buttons);
        row.classList.add('team-roster-pending');
        append(row, block);
      }
    }).catch(() => {
      // A failed read leaves the roster unchanged; the source owner can refresh Teams to retry.
    });
  };
  const loadSharedPasswordCount = (team: Team, label: HTMLElement, renderSignal: AbortSignal) => {
    if (!navigation?.loadPasswordCount) return;
    const show = ({ count, incomplete }: TeamPasswordCount) => {
      if (renderSignal.aborted || !current()) return;
      label.textContent = counts(team) + ' · ' + (incomplete && !count ? 'Shared passwords unavailable' : passwordCount(count));
      label.title = incomplete ? 'Some team computers could not be reached.' : '';
    };
    const result = navigation.loadPasswordCount(team, renderSignal);
    if (result instanceof Promise) void trackTopLoading(result, renderSignal).then(show, () => show({ count: 0, incomplete: true }));
    else show(result);
  };
  const people: TeamPeopleContext = {
    el, append, confirm, statusBadge, dialogFrame, dialogActions, scope, message, action, request, access, load, current,
    isConfirmIdentityRequired, confirmButton,
    close: async () => {
      if (navigation) navigation.select(null);
      else { location.hash = ''; await load(); }
    },
  };
  async function load() {
    const snapshot = await access.list() as components['schemas']['TeamManagementSnapshot'];
    if (!current()) return;
    const previousSearch = scope.querySelector<HTMLInputElement>('[aria-label="Find access"]');
    let selectedId: string | null = null;
    if (navigation) selectedId = navigation.selected;
    else if (location.hash.startsWith('#team=')) { try { selectedId = decodeURIComponent(location.hash.slice(6)); } catch { selectedId = ''; } }
    const selectedTeam = snapshot.teams.find(team => team.teamId === selectedId);
    if (!selectedTeam) navigation?.showTabs(null);
    navigation?.showDetail?.(selectedId ? selectedTeam?.teamName ?? 'Team unavailable' : null, selectedTeam ? ownerText(selectedTeam) || undefined : undefined,
      selectedTeam ? ownershipPrompt(selectedTeam) : undefined);
    scope.querySelector('#team-title')!.textContent = selectedId ? selectedTeam?.teamName ?? 'Team unavailable' : 'All Teams';
    (scope.querySelector('#team-back') as HTMLAnchorElement).hidden = selectedId === null;
    detailRender?.abort();
    detailRender = new AbortController();
    root.replaceChildren();
    queueMicrotask(updateWarnings);
    const search = el('input');
    search.type = 'search';
    search.placeholder = selectedId ? 'Find a member' : 'Find a person, team or agent';
    search.setAttribute('aria-label', 'Find access');
    search.dataset.teamSearchScope = selectedId ?? '';
    if (previousSearch?.dataset.teamSearchScope === search.dataset.teamSearchScope) search.value = previousSearch.value;

    const aiRoster = (team: Team) => {
      const canTransfer = team.canManage && team.canManageDevices && !snapshot.partial && team.agents.length < 50;
      const transfer = canTransfer ? action('Transfer', async () => {
        const movable = snapshot.teams.filter(source => source.teamId !== team.teamId && source.canManage && source.canManageDevices)
          .flatMap(source => source.agents.filter(agent => agent.deviceId !== source.managerDeviceId)
            .map(agent => ({ source, agent })));
        const { dialog, content } = dialogFrame('Transfer a computer');
        const form = el('form'), picker = el('select');
        picker.required = true;
        const label = el('label', 'Computer to transfer');
        append(label, picker);
        const placeholder = el('option', 'Choose a computer'); placeholder.value = '';
        append(picker, placeholder);
        for (const { source, agent } of movable) {
          const option = el('option', agent.name + ' · ' + source.teamName);
          option.value = agent.deviceId;
          append(picker, option);
        }
        const detail = el('p', 'Choose a computer to add to ' + team.teamName + '.');
        detail.setAttribute('aria-live', 'polite');
        const error = el('p'); error.setAttribute('role', 'alert');
        const cancel = el('button', movable.length ? 'Cancel' : 'Close');
        cancel.type = 'button'; cancel.onclick = () => dialog.close();
        const submit = el('button', 'Transfer computer', 'primary'); submit.type = 'submit'; submit.disabled = true;
        // A computer enrolled by an accepted member may sit in a team this owner
        // cannot see. Locate it by ID, then bring it in; its enrollment owner is kept.
        type Located = { deviceId: string; deviceName: string; enrolledBy: string;
          currentTeam: { teamId: string; teamName: string; managedByThisComputer: boolean } | null; inThisTeam: boolean };
        const member = el('form'), idLabel = el('label', 'Computer ID enrolled by a member'), idInput = el('input');
        idInput.required = true; idInput.autocomplete = 'off'; idInput.spellcheck = false;
        idInput.placeholder = 'Computer ID';
        append(idLabel, idInput);
        const found = el('p'); found.setAttribute('aria-live', 'polite');
        const memberError = el('p'); memberError.setAttribute('role', 'alert');
        const find = el('button', 'Find computer'); find.type = 'submit';
        const bring = el('button', 'Bring into ' + team.teamName, 'primary'); bring.type = 'button'; bring.hidden = true;
        // A computer already in the team but missing from its signed roster asks for a device-signed admission.
        const admit = el('button', 'Trust in team roster'); admit.type = 'button'; admit.hidden = true;
        let located: Located | undefined;
        idInput.oninput = () => { located = undefined; bring.hidden = true; admit.hidden = true; found.textContent = ''; memberError.textContent = ''; };
        member.onsubmit = async event => {
          event.preventDefault();
          const deviceId = idInput.value.trim().toLowerCase();
          if (saving || !deviceId || !current()) return;
          saving = true; find.disabled = true; memberError.textContent = ''; found.textContent = 'Looking up the computer…';
          try {
            located = await access.update({ action: 'locate_device', teamId: team.teamId, deviceId }) as unknown as Located;
            const where = located.inThisTeam ? 'It is already in ' + team.teamName + '.'
              : located.currentTeam ? 'It is in ' + located.currentTeam.teamName + '.' : 'It is not in any team.';
            found.textContent = located.deviceName + ', enrolled by ' + located.enrolledBy + '. ' + where;
            bring.hidden = located.inThisTeam || Boolean(located.currentTeam?.managedByThisComputer);
            admit.hidden = !located.inThisTeam || !navigation?.admitComputer;
            if (located.currentTeam?.managedByThisComputer)
              memberError.textContent = 'This computer manages ' + located.currentTeam.teamName + ' and cannot leave it.';
          } catch (failure) {
            located = undefined; bring.hidden = true; admit.hidden = true; found.textContent = '';
            memberError.textContent = failure instanceof Error ? failure.message : 'Unable to find that computer.';
          } finally { saving = false; find.disabled = false; }
        };
        bring.onclick = async () => {
          if (saving || !located || !current()) return;
          const target = located;
          saving = true; bring.disabled = true; find.disabled = true; memberError.textContent = '';
          bring.textContent = 'Bringing in…';
          try {
            await access.update({ action: 'bring_in_device', teamId: team.teamId, deviceId: target.deviceId });
          } catch (failure) {
            memberError.textContent = failure instanceof Error ? failure.message : 'Unable to confirm the change. Refresh Teams before trying again.';
            return;
          } finally {
            saving = false; bring.disabled = false; find.disabled = false;
            bring.textContent = 'Bring into ' + team.teamName;
          }
          dialog.close();
          try {
            await load();
            if (current()) message.textContent = target.deviceName + ' joined ' + team.teamName + '.';
          } catch {
            if (current()) message.textContent = 'Computer added. Refresh Teams to see the updated roster.';
          }
          if (!navigation?.admitComputer) return;
          try {
            const next = await navigation.admitComputer(team, target.deviceId);
            if (current()) message.textContent = target.deviceName + ' joined ' + team.teamName + '. ' + next;
          } catch (failure) {
            if (current()) message.textContent = target.deviceName + ' joined ' + team.teamName + ', but the team computers do not trust it yet: ' +
              (failure instanceof Error ? failure.message : 'the admission could not be confirmed') + ' Find it again and choose Trust in team roster.';
          }
        };
        admit.onclick = async () => {
          if (saving || !located || !current() || !navigation?.admitComputer) return;
          const target = located;
          saving = true; admit.disabled = true; find.disabled = true; memberError.textContent = '';
          admit.textContent = 'Asking team computers…';
          try {
            found.textContent = await navigation.admitComputer(team, target.deviceId);
          } catch (failure) {
            memberError.textContent = failure instanceof Error ? failure.message : 'The team computers could not confirm this admission.';
          } finally {
            saving = false; admit.disabled = false; find.disabled = false; admit.textContent = 'Trust in team roster';
          }
        };
        append(member, el('h3', 'Bring in a member’s computer'), idLabel, found, memberError, dialogActions(find, admit, bring));
        if (movable.length) {
          append(form, label, detail, error, dialogActions(cancel, submit));
          append(content, form, member);
        } else {
          append(content, el('p', 'None of your other teams has a computer to transfer to ' + team.teamName + '.'), member, dialogActions(cancel));
        }
        picker.onchange = () => {
          const selected = movable.find(({ agent }) => agent.deviceId === picker.value);
          submit.disabled = !selected;
          detail.textContent = selected ? selected.agent.name + ' will leave ' + selected.source.teamName +
            ' and join ' + team.teamName + '. Existing team access to this computer will end.'
            : 'Choose a computer to add to ' + team.teamName + '.';
          error.textContent = '';
        };
        let saving = false;
        dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
        form.onsubmit = async event => {
          event.preventDefault();
          const selected = movable.find(({ agent }) => agent.deviceId === picker.value);
          if (saving || !selected || !current()) return;
          const { source, agent } = selected;
          saving = true; submit.disabled = true; picker.disabled = true; cancel.disabled = true;
          submit.textContent = 'Transferring…'; error.textContent = '';
          try {
            await access.update({ action: 'move_device', sourceTeamId: source.teamId, teamId: team.teamId, deviceId: agent.deviceId });
          } catch (failure) {
            error.textContent = failure instanceof Error ? failure.message : 'Unable to confirm the transfer. Refresh Teams before trying again.';
            return;
          } finally {
            saving = false; submit.disabled = false; picker.disabled = false; cancel.disabled = false;
            submit.textContent = 'Transfer computer';
          }
          dialog.close();
          try {
            await load();
            if (current()) message.textContent = agent.name + ' moved to ' + team.teamName + '.';
          } catch {
            if (current()) message.textContent = 'Computer transferred. Refresh Teams to see the updated roster.';
          }
        };
        const dismiss = () => dialog.remove();
        signal?.addEventListener('abort', dismiss, { once: true });
        dialog.addEventListener('close', () => {
          signal?.removeEventListener('abort', dismiss);
          dismiss();
        }, { once: true });
        append(scope instanceof Document ? scope.body : scope, dialog);
        dialog.showModal();
        (movable.length ? picker : cancel).focus();
      }) : undefined;
      if (transfer) transfer.setAttribute('aria-label', 'Transfer a computer to ' + team.teamName);
      return roster(navigation?.rosterLabels?.title ?? 'AI Team', deviceRoster(team.agents),
        navigation?.rosterLabels?.empty ?? 'No AI employees yet.', transfer);
    };

    if (selectedId === null) {
      const managers = snapshot.partial ? [] : snapshot.teams
        .filter(team => team.canManageDevices).flatMap(team => team.agents.filter(agent => agent.deviceId !== team.managerDeviceId)
          .map(agent => ({ ...agent, teamId: team.teamId })));
      const createButton = create(managers);
      createButton.className = 'primary team-create';
      append(root, createButton);
      append(root, search);
      if (snapshot.partial) { const warning = el('p', 'Some team policies could not be read. Refresh before making changes; missing teams do not mean nobody has access.'); warning.setAttribute('role', 'alert'); append(root, warning); }
      if (!snapshot.teams.length) append(root, el('p', 'No teams yet. Create your first team.'));
      const list = el('nav'); list.className = 'team-list'; list.setAttribute('aria-label', 'Teams');
      const rows: { node: HTMLElement; text: string }[] = [];
      for (const team of snapshot.teams) {
        const details = el('details'); details.open = personalOpen.has(team.teamId);
        const summary = el('summary'); summary.className = 'team-list-row';
        summary.dataset.teamId = team.teamId;
        if (navigation) summary.onclick = event => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          navigation.select(team.teamId, team.teamName);
        };
        const copy = el('span'); copy.className = 'team-list-copy';
        const name = el('span'); name.className = 'team-list-name';
        append(name, el('strong', team.teamName), connectionBadge(team.agents));
        if (!navigation) {
          const manage = el('a', 'Manage'); manage.className = 'team-edit';
          manage.href = '#team=' + encodeURIComponent(team.teamId);
          manage.setAttribute('aria-label', 'Manage ' + team.teamName);
          append(name, manage);
        }
        const countLabel = el('small', counts(team));
        const computers = team.agents.map(agent => agent.name.trim() || agent.deviceId);
        const rosterLabel = el('small', computers.length ? 'Computers: ' + computers.join(', ') : 'No computers listed');
        rosterLabel.style.overflowWrap = 'anywhere';
        append(copy, name, ownerLine(team, 'team-list-owner'), rosterLabel);
        if (snapshot.teams.some(other => other.teamId !== team.teamId &&
          other.teamName.trim().toLowerCase() === team.teamName.trim().toLowerCase())) {
          const identifier = el('small', 'Team ID: ' + team.teamId);
          identifier.style.overflowWrap = 'anywhere';
          append(copy, identifier);
        }
        append(copy, countLabel);
        const arrow = el('span', '›'); arrow.className = 'team-list-arrow'; arrow.setAttribute('aria-hidden', 'true');
        append(summary, copy, arrow);
        const content = el('div'); content.className = 'team-personal-content';
        append(content,
          aiRoster(team),
          roster('Human Team', team.members.filter(member => member.status === 'accepted').map(member => member.email), 'No human members yet.'));
        const security = deviceSecurityControl(team);
        append(content, security.field);
        const passwords = navigation?.loadPasswordCount ? undefined : mountPasswords(team, content, countLabel);
        if (navigation?.loadPasswordCount) {
          const renderSignal = signal ? AbortSignal.any([signal, detailRender.signal]) : detailRender.signal;
          loadSharedPasswordCount(team, countLabel, renderSignal);
        }
        details.ontoggle = () => {
          if (details.open) { personalOpen.add(team.teamId); void security.load(); }
          else { personalOpen.delete(team.teamId); passwords?.clear(); }
        };
        append(details, summary, content);
        append(list, details);
        rows.push({ node: details, text: (team.teamName + ' ' + team.teamId + ' ' + computers.join(' ') + ' ' + team.members.map(member => member.email).join(' ')).toLowerCase() });
      }
      const controls = el('div'), noMatches = el('p', 'No matching teams.');
      append(root, list, controls, noMatches);
      const filterList = () => {
        const term = search.value.trim().toLowerCase();
        const matches = rows.filter(row => row.text.includes(term));
        for (const row of rows) row.node.hidden = true;
        controls.replaceChildren();
        paginate(matches.map(row => row.node), controls, 'Team pages');
        list.hidden = matches.length === 0;
        noMatches.hidden = matches.length > 0 || !rows.length;
      };
      search.oninput = filterList; filterList();
      return;
    }
    if (!selectedTeam) { append(root, el('p', 'This team is unavailable or you no longer have access to it.')); return; }
    if (!navigation?.showDetail) append(root, ownerLine(selectedTeam, 'team-detail-owner', true));
    if (snapshot.partial) {
      const warning = el('p', 'Some team policies could not be read. Refresh before making changes; missing teams do not mean nobody has access.'); warning.setAttribute('role', 'alert'); append(root, warning);
    }
    const cards: TeamPeopleCard[] = [];
    for (const team of [selectedTeam]) {
      const card = el('section'); card.className = 'access-team'; card.setAttribute('aria-label', team.teamName + ' access');
      const tabs: { id: DetailTab; label: string; panel: HTMLElement }[] = [];
      const addTab = (id: DetailTab, label: string) => {
        const panel = el('div', undefined, 'team-detail-panel');
        tabs.push({ id, label, panel });
        append(card, panel);
        return panel;
      };
      const membersPanel = addTab('members', 'Members');
      const lazyTabs = new Map<DetailTab, () => void>();
      const renderSignal = signal ? AbortSignal.any([signal, detailRender.signal]) : detailRender.signal;
      const mountSection = (panel: HTMLElement, mount: TeamMount) => {
        const host = el('section', undefined, 'team-roster');
        append(panel, host);
        mount(host, team, renderSignal);
      };
      const addManagedTab = (id: DetailTab, label: string, mount?: TeamMount) => {
        if (!mount) return;
        const panel = addTab(id, label);
        lazyTabs.set(id, () => mountSection(panel, mount));
      };
      addManagedTab('squads', 'Squads', navigation?.people?.squads(people, team));
      addManagedTab('projects', 'Projects', navigation?.mountProjects);
      addManagedTab('models', 'Models', navigation?.mountModels);
      const passwordsPanel = navigation?.mountPasswords ? addTab('passwords', 'Passwords') : undefined;
      const securityPanel = addTab('security', 'Security');
      const settingsPanel = addTab('settings', 'Settings');
      lazyTabs.set('security', () => {
        if (navigation?.mountInviteLink && (team.inviteLink || team.inviteLinkUrl))
          mountSection(securityPanel, navigation.mountInviteLink);
        if (navigation?.mountSessions) mountSection(securityPanel, navigation.mountSessions);
      });
      const security = deviceSecurityControl(team);
      const activate = (id: string) => {
        const selected = tabs.find(tab => tab.id === id);
        if (!selected || renderSignal.aborted || !current()) return;
        if (activeTab === 'passwords' && id !== 'passwords') passwords?.clear();
        activeTab = selected.id;
        for (const tab of tabs) tab.panel.hidden = tab !== selected;
        if (id === 'security') void security.load();
        const mount = lazyTabs.get(selected.id);
        if (mount) {
          lazyTabs.delete(selected.id);
          mount();
        }
        navigation?.showTabs({
          teamId: team.teamId,
          items: tabs.map(({ id, label }) => ({ id, label })),
          value: selected.id,
          select: activate,
        });
      };
      const settings = el('section', undefined, 'team-roster');
      append(settingsPanel, settings);
      const setting = (label: string, maxLength: number, readValue: (team: Team) => string | undefined,
        saveValue?: (value: string) => Promise<void>, hint?: string, isPrefix = false) => {
        const value = readValue(team) ?? '';
        const form = el('form', undefined, 'team-setting-form');
        const field = el('label', label);
        const input = el('input');
        input.value = value;
        input.maxLength = maxLength;
        input.required = true;
        input.readOnly = !saveValue;
        if (isPrefix) {
          input.pattern = '[A-Z][A-Z0-9]{1,9}';
          input.autocomplete = 'off';
        }
        append(field, input);
        append(form, field);
        if (saveValue) {
          const save = el('button', 'Save', 'primary');
          save.type = 'submit';
          save.setAttribute('aria-label', 'Save ' + label.toLowerCase());
          const update = () => { save.disabled = !input.validity.valid || !input.value.trim() || input.value.trim() === value; };
          input.oninput = () => {
            if (isPrefix) input.value = input.value.toUpperCase();
            update();
          };
          update();
          form.onsubmit = async event => {
            event.preventDefault();
            if (save.disabled) return;
            input.disabled = save.disabled = true;
            message.textContent = '';
            try {
              const value = input.value.trim();
              await saveValue(value);
              const saved = await load();
              if (!saved || readValue(saved) !== value) throw Error(label + ' could not be confirmed.');
              if (current()) {
                message.textContent = label + ' saved.';
                navigation?.focusActiveTab();
              }
            } catch (error) {
              if (current()) message.textContent = error instanceof Error ? error.message : 'Couldn’t save ' + label.toLowerCase() + '.';
            } finally {
              input.disabled = false;
              update();
            }
          };
          append(form, save);
        }
        if (hint) append(form, el('small', hint, 'muted'));
        append(settings, form);
      };
      setting('Team name', 120, team => team.teamName, team.canManageDevices ? async name => {
        await access.update({ action: 'rename_team', teamId: team.teamId, teamName: name, expectedTeamName: team.teamName });
      } : undefined);
      if (team.taskIds) {
        const savePrefix = navigation?.saveTaskPrefix;
        setting('Task prefix', 10, team => team.taskIds?.prefix, team.canManage && savePrefix ? prefix => savePrefix(team, prefix) : undefined,
          'Use 2–10 letters or numbers, starting with a letter.', true);
      } else append(settings, el('p', 'Task prefix settings are unavailable.'));
      if (typeof team.autopilotEnabled === 'boolean') {
        const field = el('div', undefined, 'team-setting-form');
        const enabled = team.autopilotEnabled;
        const status = el('strong', enabled ? 'Team Autopilot is on' : 'Team Autopilot is off');
        const save = navigation?.saveAutopilot;
        const view = detailRender.signal;
        append(field, status);
        if (team.canManage && save) {
          const toggle = action(enabled ? 'Turn off' : 'Turn on', async () => {
            if (view.aborted || !current()) return;
            await save(team, !enabled, view);
            if (view.aborted || !current()) return;
            const verified = await load();
            if (!verified || verified.teamId !== team.teamId || verified.autopilotEnabled !== !enabled)
              throw Error('Could not verify team Autopilot. Reopen Teams to check the saved value.');
            message.textContent = enabled ? 'Team Autopilot turned off.' : 'Team Autopilot turned on.';
            navigation?.focusActiveTab();
          });
          toggle.setAttribute('aria-label', (enabled ? 'Turn off' : 'Turn on') + ' team Autopilot');
          append(field, toggle);
        }
        append(field, el('small', 'Automatically approve eligible tools in new and existing chats on this team’s enrolled computers. Stricter chat settings, protected actions and system permissions still apply.', 'muted'));
        append(settings, field);
      }
      append(securityPanel, el('h3', 'Device two-factor authentication'),
        security.field);
      let passwords = passwordsPanel && !navigation?.loadPasswordCount ? mountPasswords(team, passwordsPanel) : undefined;
      if (passwordsPanel && navigation?.loadPasswordCount) lazyTabs.set('passwords', () => { passwords = mountPasswords(team, passwordsPanel); });
      const humans = navigation?.people?.members(people, team, snapshot, search);
      if (humans) append(membersPanel, humans.section);
      else append(membersPanel, el('p', 'Inviting people is a team feature. It is not included in this build.', 'muted'));
      const agentRoster = aiRoster(team);
      append(membersPanel, agentRoster);
      // Only the source team owner can approve; the server lists nothing to anyone else.
      if (snapshot.humanSession && !snapshot.partial && team.members.some(member => member.isOwner && member.isSelf))
        showPendingTransfers(team, agentRoster, detailRender.signal);
      if (navigation?.connect) {
        const pairing = action('Pair this browser using a team security code', async () => {
          if (!pairing.hidden) navigation.connect!(team.teamId, team.teamName);
        });
        pairing.classList.add('team-pairing-action');
        pairing.hidden = true;
        pairingActions.set(pairing, team.agents);
        securityPanel.append(pairing);
      }
      if (team.canManageDevices) append(settingsPanel, action('Delete team', async () => {
        const details = el('p', 'This removes the team from the registry and ends team access for everyone. When an enrolled computer reconnects, its user can erase the local Drive, keys and sessions.');
        if (!await confirm('Delete ' + team.teamName + '?', details, 'Delete team')) return;
        await request({ teamId: team.teamId, expectedRevision: team.revision }, '/api/team/retire');
        if (!current()) return;
        if (navigation) navigation.select(null);
        else { location.hash = ''; await load(); }
      }));
      const leave = navigation?.people?.leaveButton(people, team);
      if (leave) append(settingsPanel, leave);
      append(root, card);
      if (humans) cards.push(humans.card);
      activate(tabs.some(tab => tab.id === activeTab) ? activeTab : 'members');
    }
    const filter = () => {
      const query = search.value.trim().toLowerCase();
      for (const card of cards) {
        const matches = card.rows.filter(row => row.text.includes(query));
        for (const row of card.rows) row.node.hidden = true;
        card.controls.replaceChildren();
        paginate(matches.map(row => row.node), card.controls, 'Human Team pages');
        card.table.hidden = matches.length === 0;
        card.empty.hidden = matches.length > 0;
        card.empty.textContent = query ? 'No matching members.' : 'No members yet.';
      }
    };
    search.oninput = filter; filter();
    return selectedTeam;
  }
  if (navigation?.mountPasswords) {
    window.addEventListener('aglit:team-device-verified', () => {
      void load().catch(error => {
        if (current()) message.textContent = error instanceof Error ? error.message : 'Unable to refresh team access.';
      });
    }, { signal });
  }
  await load();
}
