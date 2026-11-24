import type { components } from '@aglit-ai/types/generated/public-api-types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
import { beginTopLoading } from '../ui/top-loading-bar';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Team = components['schemas']['TeamManagementTeam'];
type Reference = components['schemas']['TeamAccountPoolReference'];
type Snapshot = components['schemas']['TeamAccountPoolSnapshot'];
type Detection = {
  connectionId: string; name: string; providers: string[]; available: boolean;
  email?: string;
  models?: { id: string; name: string }[];
  quota?: {
    checkedAt: number;
    windows: { usedPercent: number; windowSeconds: number; resetAt?: number }[];
  };
};

const key = ({ deviceId, connectionId }: Reference) => JSON.stringify([deviceId, connectionId]);
const maxAccounts = 128;
const accountsPerPage = 8;

function saveError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  return /^(?:model|team) account pool changed/i.test(error.message)
    ? 'Team settings changed. Review the latest entries and try again.'
    : error.message;
}

function quotaWindowLabel(seconds: number) {
  for (const [duration, unit] of [[86400, 'd'], [3600, 'h'], [60, 'm']] as const) {
    if (seconds % duration === 0) return seconds / duration + unit;
  }
  return seconds + 's';
}

// A team computer that is offline or slow must not stall the tab.
const INVENTORY_TIMEOUT_MS = 8000;

export function mountTeamAccountPool(host: HTMLElement, team: Team, signal: AbortSignal, custom = false) {
  const includes = ({ connectionId }: { connectionId: string }) => connectionId.startsWith('local:custom:') === custom;
  const title = custom ? 'Custom Models' : 'Model Account Pool';
  host.classList.add('team-account-pool');
  const { element: el, append, confirmDialog, dialogFrame, dialogActions } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const status = el('p');
  status.setAttribute('role', 'status');
  const list = el('div');
  const pagination = el('div', undefined, 'team-pagination');
  pagination.setAttribute('role', 'group');
  pagination.setAttribute('aria-label', 'Model account pages');
  pagination.hidden = true;
  const previous = el('button', 'Previous');
  const nextPage = el('button', 'Next');
  const pageStatus = el('small');
  pageStatus.setAttribute('aria-live', 'polite');
  previous.type = nextPage.type = 'button';
  append(pagination, previous, pageStatus, nextPage);
  const header = el('div', undefined, 'team-settings-heading');
  const addButton = el('button', custom ? 'Add Model' : 'Add Account', 'primary');
  addButton.type = 'button';
  addButton.hidden = true;
  append(header, el('h3', title), addButton);
  append(host, header, status, list, pagination);

  let snapshot: Snapshot | undefined;
  let inventory = new Map<string, Detection[]>();
  let busy = true;
  let page = 0;
  const current = () => !signal.aborted && host.isConnected;
  const canManage = () => Boolean(snapshot?.canManage && team.canManage);
  const updateActions = () => {
    addButton.hidden = !team.canManage || snapshot?.canManage === false || !team.agents.length;
    addButton.disabled = busy;
    for (const button of list.querySelectorAll<HTMLButtonElement>('.team-pool-row-action')) button.disabled = busy;
  };
  const showDialog = (dialog: HTMLDialogElement, focus: HTMLElement) => {
    const root = host.getRootNode();
    append(root instanceof ShadowRoot ? root : host.ownerDocument.body, dialog);
    const clear = () => { dialog.remove(); signal.removeEventListener('abort', clear); };
    signal.addEventListener('abort', clear, { once: true });
    dialog.addEventListener('close', clear, { once: true });
    dialog.showModal();
    focus.focus();
  };

  function renderAccounts() {
    list.replaceChildren();
    const rows = team.agents.flatMap(device => {
      const registered = snapshot?.accounts.filter(account => account.deviceId === device.deviceId && includes(account)) ?? [];
      const visible = new Map<string, Detection | undefined>();
      for (const account of registered) visible.set(account.connectionId, undefined);
      for (const account of inventory.get(device.deviceId) ?? []) {
        if (includes(account) && (visible.has(account.connectionId) || custom && canManage())) visible.set(account.connectionId, account);
      }
      return [...visible].map(([connectionId, detection]) => ({ device, connectionId, detection }));
    });
    const pages = custom ? 1 : Math.max(1, Math.ceil(rows.length / accountsPerPage));
    page = Math.min(page, pages - 1);
    pagination.hidden = pages <= 1;
    previous.disabled = page === 0;
    nextPage.disabled = page + 1 === pages;
    pageStatus.textContent = 'Page ' + (page + 1) + ' of ' + pages;
    const shown = custom ? rows : rows.slice(page * accountsPerPage, (page + 1) * accountsPerPage);
    let lastDevice: string | undefined;
    let accounts: HTMLUListElement | undefined;
    for (const { device, connectionId, detection } of shown) {
      if (!accounts || lastDevice !== device.deviceId) {
        accounts = el('ul');
        append(list, el('h4', device.name), accounts);
        lastDevice = device.deviceId;
      }
      const reference = { deviceId: device.deviceId, connectionId };
      const referenceKey = key(reference);
      const fallbackName = (custom ? 'Shared model (' : 'Shared account (') + connectionId.slice(-12) + ')';
      const providers = detection?.providers.map(provider => {
        const known = normalizeProviderInput(provider);
        return known ? providerDisplayLabel(known) : provider;
      }) ?? [];
      const models = custom ? detection?.models?.map(value => value.id) ?? [] : providers;
      const description = [...new Set(models), detection?.available === true ? 'Available' : 'Unavailable'].join(' · ');
      const item = el('li', undefined, 'team-pool-entry');
      const container = el('div', undefined, 'team-pool-account');
      const copy = el('span');
      const label = custom ? detection?.name || fallbackName : detection?.email || 'Email unavailable';
      append(copy, el('strong', label), el('small', description));
      if (!custom && detection?.quota) {
        for (const window of detection.quota.windows) {
          const remaining = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(100 - window.usedPercent);
          const quota = el('small', quotaWindowLabel(window.windowSeconds) + ' quota · ' + remaining + '% left' +
            (window.resetAt === undefined ? '' : ' · Resets ' + new Date(window.resetAt).toLocaleString()));
          quota.title = 'Checked ' + new Date(detection.quota.checkedAt).toLocaleString();
          append(copy, quota);
        }
      }
      append(container, copy);
      append(item, container);
      if (canManage() && snapshot) {
        const shared = snapshot.accounts.some(account => key(account) === referenceKey);
        const action = el('button', shared ? 'Delete' : 'Share', 'team-pool-row-action');
        action.type = 'button';
        action.setAttribute('aria-label', (shared ? 'Delete ' : 'Share ') + label);
        action.onclick = async () => {
          if (busy || !current() || !snapshot) return;
          const base = snapshot;
          if (shared) {
            const noun = custom ? 'model' : 'account';
            const confirmed = await confirmDialog('Remove ' + noun + ' from team?',
              el('p', 'This stops sharing the ' + noun + ' with this team.'), 'Remove');
            if (!confirmed || busy || !current() || snapshot !== base) return;
            await persistAccounts(base.accounts.filter(account => key(account) !== referenceKey),
              custom ? 'Model removed.' : 'Account removed.');
          } else if (base.accounts.length >= maxAccounts) {
            status.textContent = 'The team can share up to 128 accounts and custom endpoints in total.';
          } else {
            await persistAccounts([...base.accounts, reference], 'Model shared.');
          }
        };
        append(item, action);
      }
      append(accounts, item);
    }
    updateActions();
  }

  addButton.onclick = async () => {
    if (busy || !current()) return;
    if (!snapshot) await load();
    if (!snapshot || !canManage() || !current()) return;
    if (custom) { openModelEditor(); return; }
    const base = snapshot;
    const existing = new Set(base.accounts.map(key));
    const choices = new Map<string, Reference>();
    const { dialog, content } = dialogFrame('Add Account');
    dialog.setAttribute('aria-label', 'Add Account');
    const form = el('form');
    const picker = el('select');
    picker.required = true;
    const placeholder = el('option', 'Choose an account');
    placeholder.value = '';
    append(picker, placeholder);
    for (const device of team.agents) {
      for (const account of inventory.get(device.deviceId) ?? []) {
        const reference = { deviceId: device.deviceId, connectionId: account.connectionId };
        const id = key(reference);
        if (!includes(account) || existing.has(id)) continue;
        choices.set(id, reference);
        const providers = account.providers.map(provider => {
          const known = normalizeProviderInput(provider);
          return known ? providerDisplayLabel(known) : provider;
        }).join(' / ');
        const option = el('option', [account.email ?? 'Email unavailable', providers, device.name].filter(Boolean).join(' · '));
        option.value = id;
        append(picker, option);
      }
    }
    const cancel = el('button', choices.size ? 'Cancel' : 'Close');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    if (choices.size) {
      const label = el('label', 'Detected account');
      append(label, picker);
      const submit = el('button', 'Add to pool', 'primary');
      submit.type = 'submit';
      const error = el('p');
      error.setAttribute('role', 'alert');
      append(form, label, error, dialogActions(cancel, submit));
      form.onsubmit = async event => {
        event.preventDefault();
        const account = choices.get(picker.value);
        if (!account || busy || !current() || snapshot !== base) return;
        if (base.accounts.length >= maxAccounts) {
          error.textContent = 'The team can share up to 128 accounts and custom endpoints in total.';
          return;
        }
        picker.disabled = submit.disabled = true;
        const added = await persistAccounts([...base.accounts, account], 'Account added to pool.');
        if (dialog.open) dialog.close();
        if (!added && current()) addButton.focus();
      };
      append(content, form);
    } else append(content, el('p', 'No additional model accounts were detected on this team’s computers.'), dialogActions(cancel));
    showDialog(dialog, choices.size ? picker : cancel);
  };

  previous.onclick = () => { page--; renderAccounts(); };
  nextPage.onclick = () => { page++; renderAccounts(); };

  async function load() {
    busy = true;
    status.textContent = '';
    updateActions();
    const endLoading = beginTopLoading(signal);
    try {
      const next = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = next;
      inventory = new Map();
      // The saved pool is usable now. Per-computer detection only adds names and
      // models, so it must not keep the tab loading or its actions disabled: one
      // offline computer used to hold the whole tab on "Loading…".
      busy = false;
      status.textContent = '';
      renderAccounts();
      updateActions();
      const devices = canManage() ? team.agents
        : team.agents.filter(device => next.accounts.some(account => account.deviceId === device.deviceId && includes(account)));
      const failures: string[] = [];
      for (let offset = 0; offset < devices.length && current(); offset += 4) {
        await Promise.all(devices.slice(offset, offset + 4).map(async device => {
          try {
            const result = await executeTool({
              toolName: 'p1_system',
              deviceId: device.deviceId,
              args: { action: 'model_proxy_read', model_action: 'team_pool_inventory', team_id: team.teamId },
              persistExecution: false,
              signal: AbortSignal.any([signal, AbortSignal.timeout(INVENTORY_TIMEOUT_MS)]),
              x_aglit_ai_tool_reason: 'List models on the team computer',
            });
            const entries = result.data && 'team_pool_inventory' in result.data
              ? result.data.team_pool_inventory : undefined;
            if (!result.success || result.isError || result.deferred || !Array.isArray(entries)) throw Error('Inventory unavailable');
            inventory.set(device.deviceId, entries);
            // Show each computer's models as soon as it answers.
            if (current() && snapshot === next) renderAccounts();
          } catch {
            failures.push(device.name);
          }
        }));
      }
      if (!current() || snapshot !== next) return;
      renderAccounts();
      updateActions();
      status.textContent = failures.length
        ? 'Detection unavailable on ' + failures.join(', ') + '. Saved entries are still listed.'
        : list.childElementCount ? ''
        : custom ? 'No custom models are shared with this team.'
        : 'No accounts are shared with this team.';
    } catch {
      if (!current()) return;
      snapshot = undefined;
      inventory.clear();
      renderAccounts();
      status.textContent = title + ' unavailable.';
    } finally {
      endLoading();
      busy = false;
      if (current()) updateActions();
    }
  }

  async function persistAccounts(accounts: Reference[], successMessage: string) {
    if (!snapshot || busy || !current()) return;
    const device = team.agents.find(agent => agent.deviceId === team.managerDeviceId) ?? team.agents[0];
    if (!device) return;
    busy = true;
    status.textContent = 'Saving ' + title + '…';
    updateActions();
    try {
      const result = await executeTool({
        toolName: 'p1_system',
        deviceId: device.deviceId,
        args: { action: 'model_proxy', model_action: 'team_pool_replace', team_id: team.teamId,
          expected_revision: snapshot.revision, accounts },
        persistExecution: true,
        x_aglit_ai_tool_reason: custom ? 'Update the team’s custom models' : 'Update the team model account pool',
      });
      if (!current()) return;
      if (!result.success || result.isError || result.deferred)
        throw Error(result.error || 'The save could not be confirmed.');
      const confirmed = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = confirmed;
      renderAccounts();
      const confirmedKeys = new Set(confirmed.accounts.map(key));
      const matches = accounts.length === confirmedKeys.size && accounts.every(account => confirmedKeys.has(key(account)));
      status.textContent = matches ? successMessage : 'Team sharing changed. Current entries are shown.';
      return matches;
    } catch (error) {
      if (!current()) return;
      await load();
      if (current()) status.textContent = saveError(error, 'Couldn’t confirm the change.');
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  }
  function openModelEditor() {
    const { dialog, content } = dialogFrame('Add Model');
    dialog.setAttribute('aria-label', 'Add Model');
    const form = el('form', undefined, 'team-custom-model-form');
    const target = el('select');
    target.required = true;
    for (const device of team.agents) {
      const option = el('option', device.name);
      option.value = device.deviceId;
      if (device.deviceId === team.managerDeviceId) option.selected = true;
      append(target, option);
    }
    const endpoint = el('input');
    endpoint.type = 'url';
    endpoint.required = true;
    endpoint.placeholder = 'http://127.0.0.1:8000';
    const model = el('input');
    model.required = true;
    model.maxLength = 128;
    const name = el('input');
    name.maxLength = 200;
    const field = (text: string, control: HTMLElement, hint?: string) => {
      const label = el('label', text);
      append(label, control);
      if (hint) append(label, el('small', hint));
      return label;
    };
    const cancel = el('button', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => dialog.close();
    const save = el('button', 'Save', 'primary');
    save.type = 'submit';
    const error = el('p');
    error.setAttribute('role', 'alert');
    append(form, field('Computer', target), field('Endpoint URL', endpoint, 'Use a localhost address on the selected computer.'),
      field('Model ID', model), field('Display name (optional)', name), error, dialogActions(cancel, save));
    append(content, form);
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || !current()) return;
      const modelId = model.value.trim();
      let url: URL;
      try {
        url = new URL(endpoint.value.trim());
        if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
            url.username || url.password || url.hash || url.search || !modelId) throw Error('Invalid endpoint or model.');
      } catch {
        error.textContent = 'Enter a localhost URL and a model ID.';
        return;
      }
      const deviceId = target.value;
      if (!team.agents.some(device => device.deviceId === deviceId)) return;
      if (!snapshot) await load();
      if (!current()) return;
      if (!snapshot || !canManage()) {
        error.textContent = 'Team model settings are unavailable.';
        return;
      }
      busy = true;
      updateActions();
      target.disabled = endpoint.disabled = model.disabled = name.disabled = cancel.disabled = save.disabled = true;
      save.textContent = 'Saving…';
      error.textContent = '';
      try {
        const result = await executeTool({
          toolName: 'p1_system', deviceId,
          args: { action: 'model_proxy', model_action: 'team_custom_model_save', team_id: team.teamId,
            endpoint_url: url.href, model_id: modelId, ...(name.value.trim() ? { name: name.value.trim() } : {}),
            expected_revision: snapshot.revision },
          persistExecution: true, x_aglit_ai_tool_reason: 'Add a custom model for the selected team',
        });
        if (!current()) return;
        if (!result.success || result.isError || result.deferred)
          throw Error(result.error || 'The model could not be confirmed.');
        await load();
        if (!current()) return;
        const registered = new Set(snapshot?.accounts.map(key));
        if (!inventory.get(deviceId)?.some(entry =>
          registered.has(key({ deviceId, connectionId: entry.connectionId })) && entry.models?.some(value => value.id === modelId))) {
          throw Error('The model could not be confirmed in the team inventory.');
        }
        status.textContent = 'Model added.';
        dialog.close();
        addButton.focus();
      } catch (failure) {
        if (!current()) return;
        await load();
        if (current()) error.textContent = saveError(failure, 'Couldn’t add this model.');
      } finally {
        busy = false;
        if (current()) updateActions();
        target.disabled = endpoint.disabled = model.disabled = name.disabled = cancel.disabled = save.disabled = false;
        save.textContent = 'Save';
      }
    };
    showDialog(dialog, endpoint);
  }
  void load();
}
