import type { components } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { p1_systemTools } from '../../generated/tool-client';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { isVisibleRegisteredProject } from '../chat/new-chat/projectDirectory';

type Team = components['schemas']['TeamManagementTeam'];

export function mountTeamProjects(host: HTMLElement, team: Team, signal: AbortSignal) {
  const { element: el, append, confirmDialog } = managementComponents(host);
  const status = el('p');
  status.setAttribute('role', 'status');
  const list = el('ul', undefined, 'team-folder-list');
  const refresh = el('button', 'Refresh');
  refresh.type = 'button';
  const heading = el('div', undefined, 'team-roster-heading');
  append(heading, el('h3', 'Projects'), refresh);
  append(host, heading, status, list);

  const form = el('form', undefined, 'team-setting-form');
  const label = el('label', 'Project name');
  const name = el('input');
  name.required = true;
  name.maxLength = 100;
  append(label, name);
  const create = el('button', 'Create project', 'primary');
  create.type = 'submit';
  append(form, label, create);
  if (team.canManageDevices && team.agents.length) append(host, form);

  const current = () => !signal.aborted && host.isConnected;
  let busy = false;
  const readTargets = async () => {
    const { devices } = await loadRemoteDeviceInventory();
    signal.throwIfAborted();
    return team.agents.flatMap(agent => {
      const device = devices.find(item => item.deviceId === agent.deviceId && item.enabled !== false);
      return device?.employeeId ? [{ deviceId: agent.deviceId, employeeId: device.employeeId, deviceName: device.deviceName }] : [];
    });
  };

  async function load() {
    const targets = await readTargets();
    const projects = new Map<string, { id: string; name: string; enabled: boolean; source_device_id?: string }>();
    const connections = new Map<string, Map<string, string>>();
    const statusNames = new Map(Object.entries({
      current: 'Connected', sharing: 'Sharing', pending: 'Waiting for connection',
      syncing: 'Syncing', paused: 'Paused', conflict: 'Review conflicting edits',
      limited: 'Transfer limit reached', blocked: 'Needs attention',
    }));
    let incomplete = targets.length < team.agents.length;
    for (let start = 0; start < targets.length && current(); start += 4) {
      await Promise.all(targets.slice(start, start + 4).map(async target => {
        try {
          const result = await p1_systemTools.system({
            action: 'get_team_projects', employee_id: target.employeeId, team_id: team.teamId, team_only: true,
          }, 'List projects for the selected team', {
            deviceId: target.deviceId, employeeId: target.employeeId, persistExecution: false, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          });
          const data = result.data;
          if (!result.success || result.isError || !data || !('team_projects' in data) || !Array.isArray(data.team_projects))
            throw Error('Project list unavailable.');
          incomplete ||= data.sync_unavailable === true;
          for (const project of data.team_projects) {
            if (!isVisibleRegisteredProject(project)) continue;
            const states = connections.get(project.id) ?? new Map<string, string>();
            const state = 'sync_status' in project ? project.sync_status : undefined;
            states.set(target.deviceId, !project.enabled ? 'Paused' :
              data.sync_unavailable ? 'Unavailable' : statusNames.get(String(state)) ?? 'Status unknown');
            connections.set(project.id, states);
            if (!projects.has(project.id) || project.source_device_id === target.deviceId)
              projects.set(project.id, project);
          }
        } catch { incomplete = true; }
      }));
    }
    if (!current()) return;
    list.replaceChildren();
    for (const project of [...projects.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const row = el('li');
      const copy = el('span');
      append(copy, el('strong', project.name));
      if (!project.enabled) append(copy, el('small', 'Sync paused'));
      const states = connections.get(project.id);
      for (const device of targets) {
        const state = states?.get(device.deviceId);
        if (state) append(copy, el('small', device.deviceName + ' · ' + state));
      }
      append(row, copy);
      const source = targets.find(device => device.deviceId === project.source_device_id);
      if (team.canManageDevices && source) {
        const remove = el('button', 'Remove from sync');
        remove.type = 'button';
        remove.setAttribute('aria-label', 'Remove ' + project.name + ' from sync');
        remove.onclick = async () => {
          if (busy || !current() || !await confirmDialog('Remove project from sync?',
            el('p', 'Stop syncing ' + project.name + ' for this team. Existing files stay on their computers.'), 'Remove from sync')) return;
          void run(async () => {
            const result = await p1_systemTools.system({
              action: 'remove_project', employee_id: source.employeeId, team_id: team.teamId, project_id: project.id,
            }, 'Remove the selected project from team sync', { ...source, persistExecution: true });
            if (!result.success || result.isError || result.deferred) throw Error(result.error || 'Project removal could not be confirmed.');
            window.dispatchEvent(new Event('aglit-projects-changed'));
          });
        };
        append(row, remove);
      }
      append(list, row);
    }
    status.textContent = incomplete ? 'Some team computers are unavailable. The project list may be incomplete.'
      : projects.size ? '' : 'No projects are registered for this team.';
  }

  async function run(change?: () => Promise<void>) {
    if (busy || !current()) return;
    busy = refresh.disabled = create.disabled = name.disabled = list.inert = true;
    status.textContent = change ? 'Updating projects…' : 'Loading projects…';
    try {
      await change?.();
      await load();
    } catch (error) {
      if (current()) status.textContent = error instanceof Error ? error.message : 'Projects are unavailable.';
    } finally {
      busy = refresh.disabled = create.disabled = name.disabled = list.inert = false;
    }
  }

  refresh.onclick = () => void run();
  form.onsubmit = event => {
    event.preventDefault();
    const projectName = name.value.trim();
    if (!projectName) return;
    void run(async () => {
      const targets = await readTargets();
      const target = targets.find(item => item.deviceId === team.managerDeviceId) ?? targets[0];
      if (!target) throw Error('Connect an enrolled team computer to create a project.');
      const result = await p1_systemTools.system({
        action: 'initialize_project', employee_id: target.employeeId, team_id: team.teamId, name: projectName,
      }, 'Create a project for the selected team', { deviceId: target.deviceId, employeeId: target.employeeId, persistExecution: true });
      if (!result.success || result.isError || result.deferred) throw Error(result.error || 'Project creation could not be confirmed.');
      name.value = '';
      window.dispatchEvent(new Event('aglit-projects-changed'));
    });
  };
  void run();
}
