import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseSessionConfigPayload, getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { identityRecords } from './folder-sync-management.cjs';
import { folderSync } from './folder-sync-service';

export const REASSIGNMENT_PROJECT_NOT_READY = 'REASSIGNMENT_PROJECT_NOT_READY';
export type ReassignmentProject = { groupId: string; teamId?: string; directory: string };

export function parseReassignmentProject(value: unknown): ReassignmentProject | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid reassignment project');
  const { groupId, teamId, directory } = value as Partial<ReassignmentProject>;
  if (typeof groupId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(groupId) ||
      (teamId !== undefined && (typeof teamId !== 'string' || !/^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}|personal:[a-f0-9]{64})$/.test(teamId))) ||
      typeof directory !== 'string' || directory.length > 1024 ||
      Object.keys(value).some(key => !['groupId', 'teamId', 'directory'].includes(key)) ||
      (directory !== '' && directory.split('/').some(part =>
        !part || part === '.' || part === '..' || /[:\\\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    throw Error('Invalid reassignment project');
  }
  return { groupId, ...(teamId === undefined ? {} : { teamId }), directory };
}

const inside = (relative: string) => relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);

export async function readReassignmentProject(storage: FileStorageManager, employeeId: string, sessionPath: string) {
  let raw: string;
  try { raw = await readFile(path.join(sessionPath, 'session-config.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const { value: config } = parseSessionConfigPayload<{
    project?: string; workingDirectory?: string; syncedProject?: unknown; reassignedProject?: unknown;
  }>(raw);
  const saved = parseReassignmentProject(config?.syncedProject ?? config?.reassignedProject);
  const directory = config?.workingDirectory || config?.project;
  return saved ?? (directory ? findSyncedProjectForDirectory(storage, employeeId, directory) : undefined);
}

export async function findSyncedProjectForDirectory(storage: FileStorageManager, employeeId: string, directory: string) {
  if (!path.isAbsolute(directory)) return;
  const selected = await realpath(directory).catch(() => null);
  if (!selected) return;

  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, getLocalSessionDeviceId()).catch(error => {
    if (error instanceof Error && error.message === 'Model account owner sign-in required') return null;
    throw error;
  });
  if (!scope) return;
  const projects = identityRecords(await sync.engine.records(), scope).filter(record => record.folder.account_group_id);
  const matches = [];
  for (const record of projects) {
    const root = await realpath(record.folder.path || sync.engine.locations(record.employeeId, record.folder.id).source).catch(() => null);
    if (!root) continue;
    const relative = path.relative(root, selected);
    if (inside(relative)) matches.push({ record, root, relative });
  }
  if (!matches.length) return;
  const registry = await sync.account.snapshot();
  const active = matches.filter(({ record }) => record.folder.enabled && registry.groups.some(group =>
    group.id === record.folder.account_group_id && group.team_id === record.folder.team_id && group.enabled && !group.deleted));
  active.sort((a, b) => b.root.length - a.root.length);
  const match = active[0];
  if (!match || active[1]?.root === match.root) throw Error('Select one enabled synced project for this directory');
  if (match.record.folder.role === 'follow') {
    const folders = await sync.engine.list(match.record.scope);
    const folder = folders.find(folder => folder.id === match.record.folder.id &&
      folder.account_group_id === match.record.folder.account_group_id && folder.team_id === match.record.folder.team_id);
    if (!folder?.enabled || !folder.last_synced_at || !folder.revision)
      throw Error('The selected synced repo is still receiving its first snapshot. Wait for Sync to finish and try again.');
  }
  return parseReassignmentProject({
    groupId: match.record.folder.account_group_id,
    teamId: match.record.folder.team_id,
    directory: match.relative.split(path.sep).join('/'),
  });
}

export async function resolveReassignmentProject(storage: FileStorageManager, employeeId: string, project: ReassignmentProject) {
  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, getLocalSessionDeviceId());
  const registry = await sync.account.snapshot();
  if (!registry.groups.some(group => group.id === project.groupId && group.team_id === project.teamId && group.enabled && !group.deleted))
    throw Error('The registered project is not available on the destination');
  const settings = await sync.list(scope, project.teamId);
  const matches = settings.folders.filter(folder => folder.account_group_id === project.groupId && folder.team_id === project.teamId);
  const folder = matches[0];
  if (settings.account_error || matches.length !== 1 || !folder.enabled || folder.status !== 'current')
    throw Error('The registered project is not ready on the destination');
  const root = await realpath(folder.local_path);
  if (!(await stat(root)).isDirectory()) throw Error('The synced project directory is unavailable');
  let resolved = root;
  if (project.directory) for (const part of project.directory.split('/')) {
    resolved = path.join(resolved, part);
    if (!(await lstat(resolved)).isDirectory()) throw Error('The synced working directory is unavailable');
  }
  const canonical = await realpath(resolved);
  if (!inside(path.relative(root, canonical))) throw Error('The synced working directory leaves the registered project');
  return canonical;
}
