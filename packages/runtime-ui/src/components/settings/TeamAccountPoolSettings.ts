import type { components } from '@aglit-ai/types/generated/public-api-types';
import { normalizeProviderInput, providerDisplayLabel, type RuntimeApi } from '@aglit-ai/types';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { modelProxyAction } from '../setup/model-proxy-action';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
import { beginTopLoading } from '../ui/top-loading-bar';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Team = components['schemas']['TeamManagementTeam'];
type Reference = components['schemas']['TeamAccountPoolReference'];
type Snapshot = components['schemas']['TeamAccountPoolSnapshot'];
type Account = RuntimeApi.ModelConnection;

const key = ({ deviceId, connectionId }: Reference) => JSON.stringify([deviceId, connectionId]);
const maxAccounts = 128;
const employeesPerPage = 8;
/** Operator-granted team pool, offered by each team computer's runtime (desktop aglit-account-pool-connection.ts). */
const aglitAccountPoolId = 'local:aglit-account-pool';

function saveError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  return /^(?:model|team) account pool changed/i.test(error.message)
    ? 'Team settings changed. Review the latest entries and try again.'
    : error.message;
}

export function mountTeamAccountPool(host: HTMLElement, team: Team, signal: AbortSignal,
  openSetup: (device: Team['agents'][number], onClose: () => void) => Promise<void>) {
  host.classList.add('team-account-pool');
  const { element: el, append, confirmDialog, dialogFrame, dialogActions } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const status = el('p');
  status.setAttribute('role', 'status');
  const list = el('div');
  const pagination = el('div', undefined, 'team-pagination');
  pagination.setAttribute('role', 'group');
  pagination.setAttribute('aria-label', 'Employee model pages');
  pagination.hidden = true;
  const previous = el('button', 'Previous');
  const nextPage = el('button', 'Next');
  const pageStatus = el('small');
  pageStatus.setAttribute('aria-live', 'polite');
  previous.type = nextPage.type = 'button';
  append(pagination, previous, pageStatus, nextPage);
  const header = el('div', undefined, 'team-settings-heading');
  const addButton = el('button', 'Add custom model', 'primary');
  addButton.type = 'button';
  addButton.hidden = true;
  const refresh = el('button', 'Refresh');
  refresh.type = 'button';
  refresh.onclick = () => void load();
  const actions = el('div', undefined, 'team-pool-actions');
  append(actions, refresh, addButton);
  append(header, el('h3', 'Models and accounts'), actions);
  append(host, header, status, list, pagination);

  let snapshot: Snapshot | undefined;
  let catalogs = new Map<string, RuntimeApi.GetAgentModelCatalogOutput>();
  let loadGeneration = 0;
  let busy = true;
  let page = 0;
  const current = () => !signal.aborted && host.isConnected;
  const canManage = () => Boolean(snapshot?.canManage && team.canManage);
  const updateActions = () => {
    addButton.hidden = !team.canManage || snapshot?.canManage === false || !team.agents.length;
    refresh.disabled = addButton.disabled = busy;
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
    const connections = [...catalogs.values()].flatMap(catalog => catalog.accounts ?? []);
    const remoteAccounts = new Map(connections.flatMap(account => account.kind === 'remote' && account.device_id && account.source_connection_id
      ? [[key({ deviceId: account.device_id, connectionId: account.source_connection_id }), account] as const] : []));
    // Shared models = what every team computer can pick: accounts shared into the team pool plus the
    // Aglit Account Pool an operator granted to the whole team.
    const pooled = [...new Map(connections.filter(account => account.available &&
        (account.id.startsWith('local:team-pool:') || account.id === aglitAccountPoolId))
      .flatMap(account => account.models.map(model => [model.provider + ':' + model.id, model] as const))).values()];
    if (pooled.length) {
      const models = el('details', undefined, 'team-pool-models');
      append(models, el('summary', `Shared models (${pooled.length})`), modelList(pooled));
      append(list, models);
    }
    const pages = Math.max(1, Math.ceil(team.agents.length / employeesPerPage));
    page = Math.min(page, pages - 1);
    pagination.hidden = pages <= 1;
    previous.disabled = page === 0;
    nextPage.disabled = page + 1 === pages;
    pageStatus.textContent = 'Page ' + (page + 1) + ' of ' + pages;
    const shown = team.agents.slice(page * employeesPerPage, (page + 1) * employeesPerPage);
    for (const device of shown) {
      const registered = snapshot?.accounts.filter(account => account.deviceId === device.deviceId) ?? [];
      const accounts = catalogs.get(device.deviceId)?.accounts ?? [];
      const visible = new Map<string, Account | undefined>();
      for (const { connectionId } of registered) {
        const account = accounts.find(value => value.kind === 'local' &&
          (value.id === connectionId || value.connection_ids?.includes(connectionId))) ??
          remoteAccounts.get(key({ deviceId: device.deviceId, connectionId }));
        visible.set(connectionId, account);
      }
      if (canManage()) {
        for (const account of accounts) {
          if (account.kind !== 'local' || !account.models.length) continue;
          for (const id of account.connection_ids ?? [account.id]) {
            // The granted Aglit Account Pool already belongs to the team; it is not a computer's account to share.
            if (id.startsWith('local:') && !id.startsWith('local:team-pool:') && !id.startsWith('local:pool:') &&
                id !== aglitAccountPoolId)
              visible.set(id, account);
          }
        }
      }
      const heading = el('div', undefined, 'team-settings-heading');
      append(heading, el('h4', device.name));
      if (canManage()) {
        const setup = el('button', 'Add accounts or models', 'team-pool-row-action');
        setup.type = 'button';
        setup.setAttribute('aria-label', 'Add accounts or models for ' + device.name);
        setup.onclick = async () => {
          if (busy || !current()) return;
          busy = true;
          updateActions();
          try {
            await openSetup(device, () => { if (current()) void load(); });
          } catch (error) {
            if (current()) status.textContent = saveError(error, 'Unable to open model setup.');
          } finally {
            busy = false;
            if (current()) updateActions();
          }
        };
        append(heading, setup);
      }
      append(list, heading);
      if (!visible.size) {
        append(list, el('p', canManage() ? 'No accounts or models found.' : 'No accounts or models shared.', 'muted'));
        continue;
      }
      const rows = el('ul');
      append(list, rows);
      for (const [connectionId, account] of visible) append(rows, accountRow(device, connectionId, account));
    }
    if (!team.agents.length) append(list, el('p', 'No employees are enrolled on this team.'));
    updateActions();
  }

  function modelList(models: Account['models']) {
    const list = el('ul');
    for (const model of models) append(list, el('li', model.name || model.id));
    return list;
  }

  function accountRow(device: Team['agents'][number], connectionId: string, account?: Account) {
    const custom = connectionId.startsWith('local:custom:');
    const reference = { deviceId: device.deviceId, connectionId };
    const referenceKey = key(reference);
    const shared = snapshot?.accounts.some(entry => key(entry) === referenceKey) ?? false;
    const models = account?.models ?? [];
    const label = (custom && models[0]?.name) || account?.name || (custom ? 'Shared model' : 'Shared account');
    const providers = models.map(model => {
      const known = normalizeProviderInput(model.provider);
      return known ? providerDisplayLabel(known) : model.provider;
    });
    const availability = account ? account.available ? '' : 'Unavailable'
      : catalogs.has(device.deviceId) ? 'Details unavailable' : 'Catalog unavailable';
    const description = [...new Set(providers), shared ? 'Shared' : 'Private', availability].filter(Boolean).join(' · ');
    const item = el('li', undefined, 'team-pool-entry');
    const container = el('div', undefined, 'team-pool-account');
    const copy = el('span');
    if (!account) copy.title = connectionId;
    append(copy, el('strong', label), el('small', description));
    if (models.length) {
      const details = el('details', undefined, 'team-pool-models');
      append(details, el('summary', `${models.length} ${models.length === 1 ? 'model' : 'models'}`), modelList(models));
      append(copy, details);
    }
    append(container, copy);
    append(item, container);
    if (canManage() && snapshot) {
      const action = el('button', shared ? 'Remove' : 'Share', 'team-pool-row-action');
      action.type = 'button';
      action.setAttribute('aria-label', (shared ? 'Remove ' : 'Share ') + label);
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
          await persistAccounts([...base.accounts, reference], custom ? 'Model shared.' : 'Account shared.');
        }
      };
      append(item, action);
    }
    return item;
  }

  addButton.onclick = async () => {
    if (busy || !current()) return;
    if (!snapshot) await load();
    if (!snapshot || !canManage() || !current()) return;
    openModelEditor();
  };

  previous.onclick = () => { page--; renderAccounts(); };
  nextPage.onclick = () => { page++; renderAccounts(); };

  async function load() {
    const generation = ++loadGeneration;
    const loading = () => current() && generation === loadGeneration;
    busy = true;
    status.textContent = 'Loading models…';
    updateActions();
    const endLoading = beginTopLoading(signal);
    try {
      const [next, inventory] = await Promise.all([
        client.invoke('/team/account-pool', { teamId: team.teamId },
          { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }),
        loadRemoteDeviceInventory().catch(() => null),
      ]);
      if (!loading()) return;
      const targets = team.agents.filter(device => next.canManage || next.accounts.some(account => account.deviceId === device.deviceId));
      const found = new Map<string, RuntimeApi.GetAgentModelCatalogOutput>();
      for (let start = 0; start < targets.length && loading(); start += 4) {
        await Promise.all(targets.slice(start, start + 4).map(async device => {
          const employeeId = inventory?.devices.find(item => item.deviceId === device.deviceId && item.enabled !== false)?.employeeId;
          if (!employeeId) return;
          try {
            const { catalog_result: catalog } = await modelProxyAction({ model_action: 'catalog', employee_id: employeeId },
              device.deviceId, employeeId, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
            if (catalog?.success) found.set(device.deviceId, catalog);
          } catch { /* The other employees' catalogs can still be shown. */ }
        }));
      }
      if (!loading()) return;
      snapshot = next;
      catalogs = found;
      status.textContent = found.size === targets.length ? '' : 'Some employee model catalogs are unavailable.';
    } catch {
      if (!loading()) return;
      status.textContent = 'Team models are unavailable.';
    } finally {
      endLoading();
      if (loading()) {
        busy = false;
        renderAccounts();
      }
    }
  }

  async function persistAccounts(accounts: Reference[], successMessage: string) {
    if (!snapshot || busy || !current()) return;
    const device = team.agents.find(agent => agent.deviceId === team.managerDeviceId) ?? team.agents[0];
    if (!device) return;
    busy = true;
    status.textContent = 'Saving team models…';
    updateActions();
    try {
      const result = await executeTool({
        toolName: 'p1_system',
        deviceId: device.deviceId,
        args: { action: 'model_proxy', model_action: 'team_pool_replace', team_id: team.teamId,
          expected_revision: snapshot.revision, accounts },
        persistExecution: true,
        x_aglit_ai_tool_reason: 'Update the team model account pool',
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
    const { dialog, content } = dialogFrame('Add custom model');
    dialog.setAttribute('aria-label', 'Add custom model');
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
        if (!catalogs.get(deviceId)?.accounts?.some(entry =>
          (entry.connection_ids ?? [entry.id]).some(connectionId => registered.has(key({ deviceId, connectionId }))) &&
          entry.models.some(value => value.id === modelId))) {
          throw Error('The model could not be confirmed in the team catalog.');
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
