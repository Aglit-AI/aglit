import type { ReactNode } from 'react';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { readableToolSummary } from './readable-tool-summary';

type Data = Record<string, unknown>;
const record = (value: unknown): Data | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : null;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const basename = (value: unknown) => text(value).replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() ?? '';

/** p1_system project actions handled by project-preferences.ts. */
export const PROJECT_ACTIONS = new Set(['get_team_projects', 'initialize_project', 'rename_project', 'remove_project', 'rebind_project']);
export function projectActionOf(toolId: string, action: unknown): string | null {
  if (toolId === 'p1_system' && typeof action === 'string' && PROJECT_ACTIONS.has(action)) return action;
  const flattened = toolId.startsWith('p1_system_') ? toolId.slice('p1_system_'.length) : '';
  return PROJECT_ACTIONS.has(flattened) ? flattened : null;
}

type Project = { id: string; name: string; path: string; enabled: boolean | null; requiresMount: boolean };

/** Decode live, MCP and restored results; error results carry no project fields. */
export function readProjectResult(value: unknown, depth = 0): Data | null {
  if (depth > 10 || value == null) return null;
  if (typeof value === 'string') {
    const payload = value.trim().replace(/^Tool execution successful:\s*/u, '').replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '');
    try { return readProjectResult(JSON.parse(payload), depth + 1); } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const item of value) { const found = readProjectResult(item, depth + 1); if (found) return found; }
    return null;
  }
  const data = record(value);
  if (!data) return null;
  if (['team_projects', 'project_name', 'project_id'].some(key => key in data) && 'success' in data) return data;
  for (const nested of [data.structuredContent, data.result, record(data._meta)?.result, data.content, data.text, data.output]) {
    const found = readProjectResult(nested, depth + 1);
    if (found) return found;
  }
  return null;
}

const projectsOf = (value: unknown): Project[] => Array.isArray(value) ? value.flatMap(item => {
  const row = record(item);
  if (!row || !text(row.id)) return [];
  return [{ id: text(row.id), name: text(row.name) || basename(row.path) || 'Unnamed project', path: text(row.path),
    enabled: typeof row.enabled === 'boolean' ? row.enabled : null, requiresMount: row.requires_mount === true }];
}) : [];

// Names seen in earlier results of this chat, so a later remove/rebind by id reads as a name.
const knownProjectNames = new Map<string, string>();
const rememberProjects = (projects: Project[]) => {
  for (const project of projects) knownProjectNames.set(project.id, project.name);
  while (knownProjectNames.size > 500) knownProjectNames.delete(knownProjectNames.keys().next().value!);
};

function useTeamLabel(teamId: string): string {
  const name = useRemoteBootstrapStore(state => teamId && !teamId.startsWith('personal:')
    ? state.remoteHeaderDevices.find(device => device.employeeTeam?.id === teamId)?.employeeTeam?.name?.trim() : undefined);
  if (!teamId || teamId.startsWith('personal:')) return 'Personal projects';
  return name ? 'Team ' + name : 'Team ' + teamId.slice(0, 8);
}

const quote = (name: string) => '‘' + name + '’';
const verbs: Record<string, { request: string; done: string; failed: string }> = {
  get_team_projects: { request: 'List synced projects', done: 'Listed synced projects', failed: 'Couldn’t list synced projects' },
  initialize_project: { request: 'Add synced project', done: 'Added synced project', failed: 'Couldn’t add project' },
  rename_project: { request: 'Rename project', done: 'Renamed project', failed: 'Couldn’t rename project' },
  remove_project: { request: 'Remove project', done: 'Removed project', failed: 'Couldn’t remove project' },
  rebind_project: { request: 'Move project source', done: 'Moved project source', failed: 'Couldn’t move project source' },
};

function Row({ name, children }: { name: string; children: ReactNode }) {
  return <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2"><dt className="tool-preview-secondary">{name}</dt><dd className="min-w-0 break-words">{children}</dd></div>;
}

export function ProjectActionPreview({ action, args, result, response, isError }: {
  action: string; args: Data; result: unknown; response: boolean; isError?: boolean;
}) {
  // A response card can render before its result is recorded; treat it as the request until then.
  if (response && result == null && isError !== true) response = false;
  const data = response ? readProjectResult(result) : null;
  const projects = projectsOf(data?.team_projects);
  rememberProjects(projects);
  const team = useTeamLabel(text(args.team_id));
  const failed = response && (isError === true || data?.success === false || !data);
  const errorText = failed ? readableToolSummary(result) || 'The project action did not return a result.' : '';
  const projectId = text(data?.project_id) || text(args.project_id);
  const openedOne = action === 'get_team_projects' && !!text(args.project_id);
  // Prefer the name the backend confirmed; then a name seen earlier in this chat; then the folder name.
  const subject = text(data?.project_name) || knownProjectNames.get(projectId) ||
    (action === 'initialize_project' ? text(args.name) : '') || basename(args.path);
  const verb = openedOne
    ? { request: 'Open shared project', done: 'Opened shared project', failed: 'Couldn’t open shared project' }
    : verbs[action];
  const lead = failed ? verb.failed : response ? verb.done : verb.request;
  const headline = (action === 'get_team_projects' && !openedOne ? lead
    : subject ? lead + ' ' + quote(subject) : lead.replace(/ project$/u, ' the selected project')) +
    (action === 'rename_project' && text(args.name) && (!response || failed) ? ' to ' + quote(text(args.name)) : '');
  const location = (response && !failed && ['initialize_project', 'rename_project'].includes(action) ? text(data?.selected) : '') || text(args.path);
  const listed = action === 'remove_project' ? 'Remaining' : 'Projects';
  return <section aria-label="Project action" className="min-w-0 text-[10px] leading-[14px]">
    <div className="max-h-36 space-y-2 overflow-y-auto break-words">
      <p className="text-[11px] font-semibold">{headline}</p>
      <dl className="space-y-1">
        <Row name="Team">{team}</Row>
        {location ? <Row name={action === 'rebind_project' ? 'New source' : 'Folder'}><span className="font-mono">{location}</span></Row> : null}
        {response && !failed && data?.sync_enabled === false && action !== 'remove_project' ? <Row name="Sync">Off</Row> : null}
        {response && !failed && text(data?.recovery_path) ? <Row name="Recovery"><span className="font-mono">{text(data?.recovery_path)}</span></Row> : null}
      </dl>
      {failed ? <p className="tool-preview-text-danger">{errorText}</p> : null}
      {!response && action === 'remove_project' ? <p className="tool-preview-secondary">Removes the project from account sync. Local files stay on this computer.</p> : null}
      {!response && action === 'get_team_projects' && !openedOne ? <p className="tool-preview-secondary">Read the projects this computer syncs for the team.</p> : null}
      {response && !failed && !openedOne ? <div className="border-t tool-preview-border pt-2">
        <p className="mb-1 font-medium">{projects.length ? listed + ' · ' + projects.length : action === 'remove_project' ? 'No other synced projects.' : 'No synced projects.'}</p>
        <ul className="space-y-1">
          {projects.slice(0, 8).map(project => <li key={project.id} className="flex min-w-0 items-baseline gap-2">
            <span className={'min-w-0 truncate' + (project.id === projectId && action !== 'remove_project' ? ' font-semibold' : '')} title={project.path || project.name}>{project.name}</span>
            <span className="shrink-0 tool-preview-secondary">{[project.enabled === false ? 'sync off' : '', project.requiresMount ? 'not mounted' : ''].filter(Boolean).join(' · ')}</span>
          </li>)}
        </ul>
        {projects.length > 8 ? <p className="mt-1 tool-preview-secondary">{projects.length - 8} more in Response.</p> : null}
      </div> : null}
      {response && !failed && data?.sync_unavailable === true ? <p className="tool-preview-text-warning">Account sync was unavailable, so this list may be incomplete.</p> : null}
    </div>
  </section>;
}
