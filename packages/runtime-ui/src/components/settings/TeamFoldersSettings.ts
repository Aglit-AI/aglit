import type { components } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { executeTool } from '../../hooks/useToolsAPI';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';

type Team = components['schemas']['TeamManagementTeam'];
type Folder = components['schemas']['AccountFolderSyncGroup'];

export function mountTeamFolders(host: HTMLElement, team: Team, signal: AbortSignal) {
  const { element: el, append, confirmDialog } = managementComponents(host);
  const status = el('p');
  status.setAttribute('role', 'status');
  append(host, el('h3', 'Synced folders'), status);
  if (!team.canManageDevices) {
    status.textContent = 'The account that owns these computers can view and manage their synced folders.';
    return;
  }

  append(host, el('p', 'Folder Sync shares project files across team computers. Each computer uses its own Git sign-in and SSH keys.', 'muted'));
  const list = el('ul', undefined, 'team-folder-list');
  const actions = el('div', undefined, 'team-pool-actions');
  const refresh = el('button', 'Refresh folders');
  refresh.type = 'button';
  append(actions, refresh);
  const add = el('details');
  const form = el('form', undefined, 'access-add');
  const label = el('label', 'Folder name');
  const name = el('input');
  name.required = true;
  name.maxLength = 100;
  append(label, name);
  const create = el('button', 'Create synced folder', 'primary');
  create.type = 'submit';
  append(form, label, create);
  append(add, el('summary', 'Add folder'), form);
  if (team.agents.length) append(actions, add);
  append(host, list, actions);

  const client = createDesktopPublicApiClient();
  const current = () => !signal.aborted && host.isConnected;
  let busy = false;
  let folders: Folder[] = [];
  const roster = new Map(team.agents.map(device => [device.deviceId, device.name]));
  const setBusy = (value: boolean) => {
    busy = value;
    refresh.disabled = create.disabled = name.disabled = value;
    for (const button of list.querySelectorAll('button')) button.disabled = value;
  };
  const chooseDevice = async (source?: string) => {
    const { devices } = await loadRemoteDeviceInventory();
    signal.throwIfAborted();
    const teamDevices = devices.filter(device => roster.has(device.deviceId) && device.enabled !== false && device.employeeId);
    const preferred = [source, team.managerDeviceId];
    const possible = preferred.flatMap(id => teamDevices.filter(device => device.deviceId === id)).concat(teamDevices);
    const device = possible.find(device => device.isHealthy !== false) ?? possible[0];
    if (!device?.employeeId) throw Error('Connect an enrolled team computer to manage folders.');
    return { deviceId: device.deviceId, employeeId: device.employeeId };
  };
  const load = async () => {
    const registry = await client.invoke('/users/me/folder-sync/groups', {},
      { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (!current()) return;
    folders = registry.groups.filter(group => group.team_id === team.teamId && !group.deleted)
      .sort((left, right) => left.name.localeCompare(right.name));
    list.replaceChildren();
    for (const folder of folders) {
      const item = el('li');
      const copy = el('span');
      const source = roster.get(folder.source.device_id);
      const detail = [source, folder.enabled ? 'Sync on' : 'Paused'].filter(Boolean).join(' · ');
      append(copy, el('strong', folder.name), el('small', detail));
      const remove = el('button', 'Remove from sync');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + folder.name + ' from sync');
      remove.disabled = busy;
      remove.onclick = async () => {
        if (busy || !current()) return;
        const confirm = await confirmDialog('Remove synced folder?', el('p',
          'Stop syncing ' + folder.name + ' for this team. Existing files stay on their computers.'), 'Remove from sync');
        if (!confirm) return;
        void perform(async () => {
          const target = await chooseDevice(folder.source.device_id);
          const result = await executeTool({ toolName: 'p1_system', ...target,
            args: { action: 'remove_project', employee_id: target.employeeId, team_id: team.teamId, project_id: folder.id },
            persistExecution: true, x_aglit_ai_tool_reason: 'Remove the selected folder from team sync' });
          if (!result.success || result.isError || result.deferred || !result.data || !('success' in result.data) || !result.data.success)
            throw Error(result.error || 'Folder removal could not be confirmed.');
          await load();
          if (folders.some(value => value.id === folder.id)) throw Error('Folder removal has not appeared in the team registry.');
          window.dispatchEvent(new Event('aglit-projects-changed'));
          return 'Folder removed from sync.';
        });
      };
      append(item, copy, remove);
      append(list, item);
    }
  };

  async function perform(action: () => Promise<string | undefined>) {
    if (busy || !current()) return;
    setBusy(true);
    status.textContent = 'Checking synced folders…';
    try {
      const notice = await action();
      if (current()) status.textContent = notice ?? (folders.length ? '' : 'No folders are synced with this team.');
    } catch (error) {
      if (current()) status.textContent = error instanceof Error ? error.message : 'Couldn’t load synced folders.';
    } finally {
      if (current()) setBusy(false);
    }
  }
  const refreshFolders = () => perform(async () => { await load(); return undefined; });
  refresh.onclick = () => { void refreshFolders(); };
  form.onsubmit = event => {
    event.preventDefault();
    const folderName = name.value.trim();
    if (!folderName) return;
    void perform(async () => {
      const target = await chooseDevice();
      const result = await executeTool({ toolName: 'p1_system', ...target,
        args: { action: 'initialize_project', employee_id: target.employeeId, team_id: team.teamId, name: folderName },
        persistExecution: true, x_aglit_ai_tool_reason: 'Create a synced folder for the selected team' });
      const output = result.data;
      if (!result.success || result.isError || result.deferred || !output || !('success' in output) || !output.success || !('project_id' in output))
        throw Error(result.error || 'Folder creation could not be confirmed.');
      await load();
      if (!folders.some(folder => folder.id === output.project_id)) throw Error('The new folder has not appeared in the team registry.');
      if (!current()) return;
      name.value = '';
      add.open = false;
      window.dispatchEvent(new Event('aglit-projects-changed'));
      return 'Folder registered for team sync.';
    });
  };
  void refreshFolders();
}
