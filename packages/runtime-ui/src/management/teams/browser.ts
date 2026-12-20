import { DISCONNECTED_COMPUTER_WARNING, TEAM_PAIRING_REQUIRED_WARNING } from '../../utils/employeeConnectionError';
import type { TeamSecuritySnapshot } from './index';
import { trackTopLoading } from '../../components/ui/top-loading-bar';
import type { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { teamOwnershipChangedEvent } from './ownership-events';
import { DEFAULT_INVITE_ROLE, TEAM_ROLES, teamRoleLabel, teamRoleDescription, isTeamRole, isTeamRoleReduction, type TeamRole } from '@aglit-ai/types';

import type { managementComponents } from '../../../../shared-ui/src/management/index';

/** A pending owner change shown inline after "Owner: X", with its Accept/Reject (or Cancel) buttons. */
export type TeamOwnershipPrompt = { text: string; actions: { label: string; primary?: boolean; run: () => Promise<void> }[] };

type TeamMount = (host: HTMLElement, team: components['schemas']['TeamManagementTeam'], signal: AbortSignal) => void;
type Team = components['schemas']['TeamManagementTeam'];
type Squad = { id: string; name: string; memberEmails: string[] };
type SquadSnapshot = { squads: Squad[]; eligibleMembers: string[]; canManage: boolean; revision: number };
export type TeamPasswordCount = { count: number; incomplete: boolean };
type DetailTab = 'members' | 'squads' | 'projects' | 'models' | 'passwords' | 'security' | 'settings';
export type TeamDialogTabs = {
  teamId: string;
  items: { id: DetailTab; label: string }[];
  value: DetailTab;
  select: (id: string) => void;
};
// An admin link is an untrusted form draft. It never submits, changes a
// security setting, requests a code or supplies identity to an API call.
function teamReviewLink() {
  if (!location.hash.startsWith('#team=')) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const teamId = params.get('team'), action = params.get('action');
  const id = /^[A-Za-z0-9._:-]{1,128}$/;
  if (!teamId || !id.test(teamId) || [...params.keys()].length !== 3) return;
  const email = params.get('email'), device = params.get('device'), required = params.get('require');
  if (action === 'add-admin' && email && email.length <= 254 && /^[^\s@*,]+@[^\s@*,]+\.[^\s@*,]+$/.test(email))
    return { teamId, action, email: email.toLowerCase() } as const;
  if (action === 'transfer' && device && id.test(device)) return { teamId, action, device } as const;
  if (action === 'device-2fa' && (required === 'on' || required === 'off'))
    return { teamId, action, required } as const;
}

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
    // The server asks for "Confirm it's you" only when an action really needs it; keep the page.
    if (response.status === 403 && data.code === 'human_team_session_required')
      throw Object.assign(Error(data.error || 'Confirm it’s you to manage teams.'), { name: 'ConfirmIdentityRequired' });
    if (current() && (response.status === 401 || (response.status === 403 && clearOnForbidden))) root.replaceChildren();
    if (response.status === 401) throw Error('Sign in to manage your teams.');
    if (!response.ok) throw Error(data.error || 'Unable to load teams.');
    return data;
  };
  if (!createAccessClient) throw Error('Teams runtime API unavailable');
  const access = createAccessClient(request);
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
  const respondToOwnership = async (team: Team, action: 'accept' | 'reject' | 'cancel') => {
    const pending = team.ownershipRequest;
    if (!pending) return;
    try {
      await request({ action, teamId: team.teamId, requestId: pending.requestId }, '/api/team/owner');
      window.dispatchEvent(new CustomEvent(teamOwnershipChangedEvent));
      await load();
      if (current()) message.textContent = action === 'accept' ? (pending.recipientEmail === team.members.find(member => member.isSelf)?.email
        ? 'You now own ' + team.teamName + '.' : pending.recipientEmail + ' now owns ' + team.teamName + '.') : '';
    } catch (error) {
      if (current()) message.textContent = error instanceof Error ? error.message : 'Ownership could not be changed.';
    }
  };
  const ownershipPrompt = (team: Team): TeamOwnershipPrompt | undefined => {
    const pending = team.ownershipRequest;
    if (!pending) return;
    const self = team.members.find(member => member.isSelf)?.email;
    const who = (email: string) => email === self ? 'You' : email;
    if (pending.canRespond) {
      const text = pending.requesterEmail === pending.recipientEmail
        ? pending.requesterEmail + ' has requested to become the owner'
        : who(pending.requesterEmail) + ' has requested to transfer ownership to you';
      return { text, actions: [
        { label: 'Accept', primary: true, run: () => respondToOwnership(team, 'accept') },
        { label: 'Reject', run: () => respondToOwnership(team, 'reject') },
      ] };
    }
    if (pending.canCancel) return { text: 'Waiting for ' + pending.approverEmail + ' to accept', actions: [
      { label: 'Cancel request', run: () => respondToOwnership(team, 'cancel') },
    ] };
    return { text: who(pending.requesterEmail) + ' asked ' + who(pending.recipientEmail) + ' to become the owner', actions: [] };
  };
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
    toggle.type = 'checkbox'; toggle.checked = true; toggle.disabled = true;
    toggle.setAttribute('role', 'switch');
    append(field, copy, toggle);
    let value: TeamSecuritySnapshot | undefined;
    let loading = false;
    const visible = () => current() && field.isConnected;
    const show = (next: TeamSecuritySnapshot) => {
      value = next;
      toggle.checked = next.requireTwoFactor;
      toggle.disabled = !team.canManage || Boolean(next.pending) || !navigation?.changeSecurity;
      feedback.textContent = next.pending
        ? `${next.pending.acknowledged} of ${next.pending.total} devices acknowledged. Change pending.`
        : next.requireTwoFactor
          ? 'A new browser needs a code from a trusted team computer.'
          : 'A new browser can connect to a trusted team computer without a code.';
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
        if (visible()) feedback.textContent = text && !/^[a-z0-9_]+$/.test(text) ? text
          : text === 'device_forbidden'
            ? 'This team’s managing computer isn’t available to you right now. Open it, then reopen Security.'
            : 'Connect a team device to read its security.';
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
  async function load() {
    const snapshot = await access.list() as components['schemas']['TeamManagementSnapshot'];
    if (!current()) return;
    const previousSearch = scope.querySelector<HTMLInputElement>('[aria-label="Find access"]');
    let selectedId: string | null = null;
    if (navigation) selectedId = navigation.selected;
    else if (location.hash.startsWith('#team=')) { try { selectedId = decodeURIComponent(location.hash.slice(6)); } catch { selectedId = ''; } }
    const review = navigation && teamReviewLink();
    if (navigation && review && !selectedId) {
      const target = snapshot.teams.find(team => team.teamId === review.teamId);
      if (target) return navigation.select(target.teamId, target.teamName);
    }
    if (review) history.replaceState(history.state, '', location.pathname + location.search);
    const draft = review && review.teamId === selectedId && snapshot.humanSession && !snapshot.partial ? review : undefined;
    if (review && !draft) message.textContent = 'Open the requested team in a signed-in browser to review this action.';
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
      let proposedDevice = draft?.action === 'transfer' && draft.teamId === team.teamId ? draft.device : undefined;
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
        if (proposedDevice) {
          idInput.value = proposedDevice;
          proposedDevice = undefined;
          idInput.focus();
        } else (movable.length ? picker : cancel).focus();
      }) : undefined;
      if (transfer) transfer.setAttribute('aria-label', 'Transfer a computer to ' + team.teamName);
      if (proposedDevice && transfer) queueMicrotask(() => { if (current() && transfer.isConnected) transfer.click(); });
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
    const cards: { controls: HTMLElement; table: HTMLElement; empty: HTMLElement; rows: { node: HTMLElement; text: string }[] }[] = [];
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
      addManagedTab('squads', 'Squads', (host, squadTeam, squadSignal) => {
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
      });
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
      const people = el('section', undefined, 'team-roster team-humans');
      const peopleHeader = el('div', undefined, 'team-human-header');
      const peopleTools = el('div', undefined, 'team-human-tools');
      search.placeholder = 'Find by email';
      append(peopleTools, search);
      append(peopleHeader, el('h3', 'Humans'), peopleTools);
      append(people, peopleHeader);
      append(membersPanel, people);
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
      if (team.canLeave) append(settingsPanel, action('Leave team', async () => {
        if (!await confirm('Leave ' + team.teamName + '?', el('p', 'You will lose access to this team and its computers.'), 'Leave team')) return;
        await request({ action: 'leave', teamId: team.teamId, expectedRevision: team.revision }, '/api/team/membership');
        if (!current()) return;
        if (navigation) navigation.select(null);
        else { location.hash = ''; await load(); }
      }));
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
        const existingRecipient = (recipient: string) => team.members.find(member => member.email === recipient);
        // A separate non-submit button keeps Enter on the normal invitation path.
        const direct = team.canAddAdminDirectly === true && snapshot.humanSession && !snapshot.partial
          ? action('Add admin directly', async () => {
            const recipient = email.value.trim().toLowerCase();
            if (sending || form.hidden || chosen !== 'team_admin' || existingRecipient(recipient) || !form.reportValidity()) return;
            const details = el('p', recipient + ' will immediately have Admin access to ' + team.teamName +
              ' without accepting an invitation. ' + teamRoleDescription.team_admin, 'team-invite-grant');
            if (!await confirm('Add admin directly?', details, 'Add admin directly')) return;
            if (sending || renderSignal.aborted || !current()) return;
            sending = email.disabled = role.disabled = save.disabled = true;
            message.textContent = 'Adding ' + recipient + ' as Admin…';
            try {
              let failure: unknown;
              try {
                await write({ action: 'add_admin', email: recipient, role: 'team_admin' });
              } catch (error) {
                if (isConfirmIdentityRequired(error)) throw error;
                failure = error;
              }
              // A lost response can follow a committed grant. Verify membership without retrying.
              if (!current() || renderSignal.aborted) return;
              const refreshed = await load().catch(() => undefined);
              if (!current() || (refreshed && refreshed.teamId !== team.teamId)) return;
              const saved = refreshed?.members.find(member => member.email === recipient);
              if (saved?.status !== 'accepted' || saved.role !== 'team_admin')
                throw failure ?? Error('Could not confirm Admin access for ' + recipient + '. Refresh Members before trying again.');
              message.textContent = recipient + ' is now an Admin on ' + team.teamName + '.';
            } finally {
              sending = email.disabled = false;
              showGrant();
            }
          }) : undefined;
        const showGrant = () => {
          const existing = existingRecipient(email.value.trim().toLowerCase());
          const pending = existing?.status === 'pending';
          const saved = pending || existing?.status === 'accepted';
          const value = saved ? existing.role : chosen;
          role.value = value;
          role.disabled = saved;
          if (direct) direct.hidden = Boolean(existing) || value !== 'team_admin';
          save.disabled = saved && !(pending && team.emailDeliveryAvailable);
          save.textContent = saved && !pending ? 'Already a member' :
            (pending ? 'Resend as ' : 'Invite as ') + teamRoleLabel[value];
          detail.replaceChildren(el('strong', teamRoleLabel[value] + ' · '), teamRoleDescription[value]);
          if (saved) detail.append(' Change this role in Members.');
        };
        role.onchange = () => { if (isTeamRole(role.value)) chosen = role.value; showGrant(); };
        email.oninput = showGrant;
        const actions = el('div', undefined, 'team-invite-actions');
        if (direct) append(actions, direct);
        append(actions, save);
        append(form, address, roleLabel, detail, notice, actions);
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
        if (draft?.action === 'add-admin') {
          if (direct && !existingRecipient(draft.email)) {
            email.value = draft.email;
            chosen = 'team_admin';
            form.hidden = false;
            invite.setAttribute('aria-expanded', 'true');
            showGrant();
            message.textContent = 'Review the address and team before adding this Admin. No access has been granted.';
          } else {
            message.textContent = 'Direct Admin access is unavailable for this account or address. Review Members.';
          }
        }
        form.onsubmit = async event => {
          event.preventDefault();
          const recipient = email.value.trim().toLowerCase();
          const existing = existingRecipient(recipient);
          if (existing?.status === 'accepted') { message.textContent = 'This person already has team access.'; return; }
          if (existing?.status === 'pending' && !team.emailDeliveryAvailable) { message.textContent = 'This invitation is already available in Notifications → For You after sign-in.'; return; }
          if (sending) return;
          const pending = existing?.status === 'pending';
          const selected = pending ? existing.role : chosen;
          if (selected === 'team_admin' && !pending &&
              !await confirm('Invite ' + recipient + ' as Admin?', el('p', teamRoleDescription.team_admin), 'Invite as Admin')) return;
          email.disabled = role.disabled = save.disabled = true;
          if (direct) direct.disabled = true;
          save.textContent = 'Sending…';
          try {
            await sendInvitation(recipient, pending ? 'resend_invitation' : 'invite', selected);
          } finally {
            email.disabled = false;
            if (direct) direct.disabled = false;
            showGrant();
          }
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
      append(root, card);
      cards.push({ rows, controls, table: tableWrap, empty });
      if (draft?.action === 'device-2fa' && team.canManage) {
        activeTab = 'security';
        message.textContent = 'Requested device 2FA setting for ' + team.teamName + ' is ' + draft.required +
          '. Review the current setting below. Nothing has changed.';
      }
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
