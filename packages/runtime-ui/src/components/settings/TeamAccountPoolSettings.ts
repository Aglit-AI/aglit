import type { components } from '@aglit-ai/types/generated/public-api-types';
import { normalizeProviderInput, providerDisplayLabel } from '@aglit-ai/types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Team = components['schemas']['TeamManagementTeam'];
type Reference = components['schemas']['TeamAccountPoolReference'];
type Snapshot = components['schemas']['TeamAccountPoolSnapshot'];
type Detection = { connectionId: string; name: string; providers: string[]; available: boolean };

const key = ({ deviceId, connectionId }: Reference) => JSON.stringify([deviceId, connectionId]);
const maxAccounts = 128;

export function mountTeamAccountPool(host: HTMLElement, team: Team, signal: AbortSignal) {
  const { element: el, append } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const status = el('p', 'Loading team account pool…');
  status.setAttribute('role', 'status');
  const list = el('div');
  const actions = el('div', undefined, 'team-pool-actions');
  const save = el('button', 'Save account pool', 'primary');
  const refresh = el('button', 'Refresh accounts');
  save.type = refresh.type = 'button';
  save.hidden = true;
  append(actions, save, refresh);
  append(host, el('h3', 'Team Account Pool'), status, list, actions);

  let snapshot: Snapshot | undefined;
  let inventory = new Map<string, Detection[]>();
  let selected = new Map<string, Reference>();
  let busy = true;
  let refreshRequired = false;
  const current = () => !signal.aborted && host.isConnected;
  const canManage = () => Boolean(snapshot?.canManage && team.canManage);
  const dirty = () => snapshot !== undefined &&
    (snapshot.accounts.length !== selected.size || snapshot.accounts.some(account => !selected.has(key(account))));
  const updateActions = () => {
    save.hidden = !canManage();
    save.disabled = busy || refreshRequired || !dirty() || !team.agents.length;
    refresh.disabled = busy || dirty() && !refreshRequired;
    for (const input of list.querySelectorAll('input')) input.disabled = busy || refreshRequired;
  };

  function renderAccounts() {
    list.replaceChildren();
    for (const device of team.agents) {
      const registered = snapshot?.accounts.filter(account => account.deviceId === device.deviceId) ?? [];
      const visible = new Map<string, Detection | undefined>();
      for (const account of registered) visible.set(account.connectionId, undefined);
      for (const account of inventory.get(device.deviceId) ?? []) {
        if (canManage() || visible.has(account.connectionId)) visible.set(account.connectionId, account);
      }
      if (!visible.size) continue;
      const accounts = el('ul');
      append(list, el('h4', device.name), accounts);
      for (const [connectionId, detection] of visible) {
        const reference = { deviceId: device.deviceId, connectionId };
        const referenceKey = key(reference);
        const fallbackName = 'Shared account (' + connectionId.slice(-12) + ')';
        const providers = detection?.providers.map(provider => {
          const known = normalizeProviderInput(provider);
          return known ? providerDisplayLabel(known) : provider;
        }) ?? [];
        const description = [...new Set(providers), detection?.available === true ? 'Available' : 'Unavailable'].join(' · ');
        const item = el('li');
        const container = el(canManage() ? 'label' : 'div', undefined, 'team-pool-account');
        if (canManage()) {
          const input = el('input');
          input.type = 'checkbox';
          input.checked = selected.has(referenceKey);
          input.onchange = () => {
            if (input.checked && selected.size >= maxAccounts) {
              input.checked = false;
              status.textContent = 'The team account pool can hold up to 128 accounts.';
              return;
            }
            if (input.checked) selected.set(referenceKey, reference);
            else selected.delete(referenceKey);
            updateActions();
          };
          append(container, input);
        }
        const copy = el('span');
        append(copy, el('strong', detection?.name || fallbackName), el('small', description));
        append(container, copy);
        append(item, container);
        append(accounts, item);
      }
    }
  }

  async function load() {
    busy = true;
    refreshRequired = false;
    status.textContent = 'Loading team account pool…';
    updateActions();
    try {
      const next = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = next;
      selected = new Map(next.accounts.map(account => [key(account), account]));
      inventory = new Map();
      renderAccounts();
      const devices = canManage() ? team.agents
        : team.agents.filter(device => next.accounts.some(account => account.deviceId === device.deviceId));
      const failures: string[] = [];
      for (let offset = 0; offset < devices.length && current(); offset += 4) {
        await Promise.all(devices.slice(offset, offset + 4).map(async device => {
          try {
            const result = await executeTool({
              toolName: 'p1_system',
              deviceId: device.deviceId,
              args: { action: 'model_proxy_read', model_action: 'team_pool_inventory', team_id: team.teamId },
              persistExecution: false,
              x_aglit_ai_tool_reason: 'List provider accounts for the team account pool',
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
        ? 'Account detection unavailable on ' + failures.join(', ') + '. Saved accounts are still listed.'
        : list.childElementCount ? ''
        : canManage() ? 'No provider accounts detected on this team’s computers.' : 'No accounts are shared with this team.';
    } catch {
      if (!current()) return;
      snapshot = undefined;
      list.replaceChildren();
      status.textContent = 'Team Account Pool unavailable. Refresh accounts to retry.';
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  }

  save.onclick = async () => {
    if (!snapshot || save.disabled || !current()) return;
    const device = team.agents.find(agent => agent.deviceId === team.managerDeviceId) ?? team.agents[0];
    const accounts = [...selected.values()];
    busy = true;
    status.textContent = 'Saving account pool…';
    updateActions();
    try {
      const result = await executeTool({
        toolName: 'p1_system',
        deviceId: device.deviceId,
        args: { action: 'model_proxy', model_action: 'team_pool_replace', team_id: team.teamId,
          expected_revision: snapshot.revision, accounts },
        persistExecution: true,
        x_aglit_ai_tool_reason: 'Save the team account pool',
      });
      if (!current()) return;
      if (!result.success || result.isError || result.deferred)
        throw Error(result.error || 'The account pool save could not be confirmed.');
      const confirmed = await client.invoke('/team/account-pool', { teamId: team.teamId },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (!current()) return;
      snapshot = confirmed;
      selected = new Map(confirmed.accounts.map(account => [key(account), account]));
      renderAccounts();
      status.textContent = accounts.length === selected.size && accounts.every(account => selected.has(key(account)))
        ? 'Account pool saved.' : 'The team account pool changed. Current accounts are shown.';
    } catch (error) {
      if (!current()) return;
      refreshRequired = true;
      status.textContent = (error instanceof Error ? error.message : 'The account pool save could not be confirmed.') +
        ' Refresh accounts before saving again.';
    } finally {
      busy = false;
      if (current()) updateActions();
    }
  };
  refresh.onclick = () => { if (!busy) void load(); };
  void load();
}
