import type { components } from '@aglit-ai/types/generated/public-api-types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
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

function quotaWindowLabel(seconds: number) {
  for (const [duration, unit] of [[86400, 'd'], [3600, 'h'], [60, 'm']] as const) {
    if (seconds % duration === 0) return seconds / duration + unit;
  }
  return seconds + 's';
}

export function mountTeamAccountPool(host: HTMLElement, team: Team, signal: AbortSignal, custom = false) {
  const includes = ({ connectionId }: { connectionId: string }) => connectionId.startsWith('local:custom:') === custom;
  const title = custom ? 'Custom Models' : 'Model Account Pool';
  host.classList.add('team-account-pool');
  const { element: el, append, confirmDialog, dialogFrame, dialogActions } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const status = el('p', 'Loading ' + title + '…');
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
  const actions = el('div', undefined, 'team-pool-actions');
  const save = el('button', 'Save shared models', 'primary');
  const refresh = el('button', 'Refresh models');
  const addAccount = el('button', 'Add Account', 'primary');
  addAccount.type = save.type = refresh.type = 'button';
  addAccount.hidden = save.hidden = true;
  append(actions, ...(custom ? [save, refresh] : [addAccount]));
  append(host, el('h3', title), status, list, pagination, actions);
  const editor = el('details', undefined, 'team-custom-model-editor');
  const editorForm = el('form');
  const target = el('select');
  target.required = true;
  for (const device of team.agents) {
    const option = el('option', device.name);
    option.value = device.deviceId;
    option.selected = device.deviceId === team.managerDeviceId;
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
  const field = (text: string, control: HTMLElement) => {
    const label = el('label', text);
    append(label, control);
    return label;
  };
  const add = el('button', 'Add model', 'primary');
  add.type = 'submit';
  const formStatus = el('p');
  formStatus.setAttribute('role', 'status');
  append(editorForm, field('Team computer', target), field('Loopback endpoint URL', endpoint),
    field('Model ID', model), field('Display name (optional)', name), add, formStatus);
  append(editor, el('summary', 'Add custom model'), editorForm);
  if (custom && team.agents.length) append(host, editor);

  let snapshot: Snapshot | undefined;
  let inventory = new Map<string, Detection[]>();
  let selected = new Map<string, Reference>();
  let busy = true;
  let page = 0;
  let refreshRequired = false;
  const current = () => !signal.aborted && host.isConnected;
  const canManage = () => Boolean(snapshot?.canManage && team.canManage);
  const dirty = () => snapshot !== undefined &&
    (snapshot.accounts.filter(includes).length !== selected.size ||
      snapshot.accounts.some(account => includes(account) && !selected.has(key(account))));
  const updateActions = () => {
    save.hidden = !canManage();
    addAccount.hidden = custom || !team.canManage || snapshot?.canManage === false;
    addAccount.disabled = busy;
    for (const button of list.querySelectorAll<HTMLButtonElement>('.team-pool-remove')) button.disabled = busy || refreshRequired || dirty();
    save.disabled = busy || refreshRequired || !dirty() || !team.agents.length;
    refresh.disabled = busy || dirty() && !refreshRequired;
    for (const input of list.querySelectorAll('input')) input.disabled = busy || refreshRequired;
    editor.hidden = !canManage();
    target.disabled = endpoint.disabled = model.disabled = name.disabled = add.disabled = busy || refreshRequired || dirty();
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
      const item = el('li');
      const canSelect = custom && canManage();
      const container = el(canSelect ? 'label' : 'div', undefined, 'team-pool-account');
      if (canSelect) {
        const input = el('input');
        input.type = 'checkbox';
        input.checked = selected.has(referenceKey);
        input.onchange = () => {
          const otherAccounts = snapshot?.accounts.filter(account => !includes(account)).length ?? 0;
          if (input.checked && selected.size + otherAccounts >= maxAccounts) {
            input.checked = false;
            status.textContent = 'The team can share up to 128 accounts and custom endpoints in total.';
            return;
          }
          if (input.checked) selected.set(referenceKey, reference);
          else selected.delete(referenceKey);
          updateActions();
        };
        append(container, input);
      }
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
      if (!custom && canManage() && snapshot?.accounts.some(account => key(account) === referenceKey)) {
        item.classList.add('team-pool-entry');
        const remove = el('button', 'Delete', 'team-pool-remove');
        remove.type = 'button';
        remove.setAttribute('aria-label', 'Delete ' + (detection?.email || providers.join(' / ') || 'account') + ' from pool');
        remove.onclick = async () => {
          if (busy || dirty() || !current()) return;
          const revision = snapshot?.revision;
          const confirmed = await confirmDialog('Delete account from pool?',
            el('p', 'This stops sharing the account with this team. Its provider sign-in stays on ' + device.name + '.'), 'Delete from pool');
          if (!confirmed || busy || dirty() || !current() || !snapshot || snapshot.revision !== revision) return;
          await persistAccounts(snapshot.accounts.filter(account => key(account) !== referenceKey), 'Account deleted from pool.');
        };
        append(item, remove);
      }
      append(accounts, item);
    }
    updateActions();
  }

  addAccount.onclick = async () => {
    if (busy || !current()) return;
    if (!snapshot || refreshRequired) await load();
    if (!snapshot || !canManage() || !current()) return;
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
        if (!added && current()) addAccount.focus();
      };
      append(content, form);
    } else append(content, el('p', 'No additional model accounts were detected on this team’s computers.'), dialogActions(cancel));
    const root = host.getRootNode();
    const dialogParent = root instanceof ShadowRoot ? root : host.ownerDocument.body;
    append(dialogParent, dialog);
    const clear = () => { dialog.remove(); signal.removeEventListener('abort', clear); };
    signal.addEventListener('abort', clear, { once: true });
    dialog.addEventListener('close', clear, { once: true });
    dialog.showModal();
    (choices.size ? picker : cancel).focus();
  };

  previous.onclick = () => { page--; renderAccounts(); };
  nextPage.onclick = () => { page++; renderAccounts(); };

  async function load() {
    busy = true;
    refreshRequired = false;
    status.textContent = 'Loading ' + title + '…';
    updateActions();
    try {
      const next = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = next;
      selected = new Map(next.accounts.filter(includes).map(account => [key(account), account]));
      inventory = new Map();
      renderAccounts();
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
              x_aglit_ai_tool_reason: 'List models on the team computer',
            });
            const entries = result.data && 'team_pool_inventory' in result.data
              ? result.data.team_pool_inventory : undefined;
            if (!result.success || result.isError || result.deferred || !Array.isArray(entries)) throw Error('Inventory unavailable');
            inventory.set(device.deviceId, entries);
          } catch {
            failures.push(device.name);
          }
        }));
      }
      if (!current()) return;
      renderAccounts();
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
      status.textContent = title + ' unavailable. ' + (custom ? 'Refresh to retry.' : 'Use Add Account to retry.');
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  }

  save.onclick = () => {
    if (!snapshot || save.disabled || !current()) return;
    return persistAccounts([...snapshot.accounts.filter(account => !includes(account)), ...selected.values()],
      custom ? 'Shared models saved.' : 'Account pool saved.');
  };

  async function persistAccounts(accounts: Reference[], successMessage: string) {
    if (!snapshot || busy || refreshRequired || !current()) return;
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
        x_aglit_ai_tool_reason: custom ? 'Save shared custom models for the team' : 'Save the team model account pool',
      });
      if (!current()) return;
      if (!result.success || result.isError || result.deferred)
        throw Error(result.error || 'The save could not be confirmed.');
      const confirmed = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = confirmed;
      selected = new Map(confirmed.accounts.filter(includes).map(account => [key(account), account]));
      renderAccounts();
      const confirmedKeys = new Set(confirmed.accounts.map(key));
      const matches = accounts.length === confirmedKeys.size && accounts.every(account => confirmedKeys.has(key(account)));
      status.textContent = matches ? successMessage : 'Team sharing changed. Current entries are shown.';
      return matches;
    } catch (error) {
      if (!current()) return;
      refreshRequired = true;
      status.textContent = (error instanceof Error ? error.message : 'The save could not be confirmed.') +
        (custom ? ' Refresh before saving again.' : ' Use Add Account to reload the pool.');
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  }
  editorForm.onsubmit = async event => {
    event.preventDefault();
    if (!snapshot || add.disabled || !canManage() || !current() || !team.agents.some(device => device.deviceId === target.value)) return;
    const modelId = model.value.trim();
    let url: URL;
    try {
      url = new URL(endpoint.value.trim());
      if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
          url.username || url.password || url.hash || url.search || !modelId) throw Error('Invalid endpoint or model.');
    } catch {
      formStatus.textContent = 'Enter a loopback endpoint URL and a model ID.';
      return;
    }
    busy = true;
    updateActions();
    formStatus.textContent = 'Adding custom model…';
    try {
      const deviceId = target.value;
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
      if (!snapshot || !inventory.get(deviceId)?.some(entry =>
        selected.has(key({ deviceId, connectionId: entry.connectionId })) && entry.models?.some(value => value.id === modelId))) {
        throw Error('The model could not be confirmed in the team inventory.');
      }
      endpoint.value = model.value = name.value = '';
      formStatus.textContent = 'Custom model added.';
    } catch (error) {
      if (!current()) return;
      refreshRequired = true;
      formStatus.textContent = (error instanceof Error ? error.message : 'Couldn’t add this model.') + ' Refresh before retrying.';
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  };
  refresh.onclick = () => { if (!busy) { formStatus.textContent = ''; void load(); } };
  void load();
}
