import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseSessionConfigPayload, getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { identityRecords } from './folder-sync-management.cjs';
import { folderSync } from './folder-sync-service';
import { ReassignmentProjectAccessError } from './reassignment-project-diagnostics';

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

async function readSessionProject(sessionPath: string) {
  let raw: string;
  try { raw = await readFile(path.join(sessionPath, 'session-config.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  const { value: config } = parseSessionConfigPayload<{
    project?: string; workingDirectory?: string; syncedProject?: unknown; reassignedProject?: unknown;
  }>(raw);
  return { saved: parseReassignmentProject(config?.syncedProject ?? config?.reassignedProject),
    directory: config?.workingDirectory || config?.project };
}

export async function readReassignmentProject(storage: FileStorageManager, employeeId: string, sessionPath: string) {
  const session = await readSessionProject(sessionPath);
  if (!session) return;
  return session.saved ?? (session.directory ? findSyncedProjectForDirectory(storage, employeeId, session.directory) : undefined);
}

const nameKey = (value: string) => value.normalize('NFC').trim().toLowerCase();

/** The chat's folder when it is a real project folder. The filesystem root, the
 * home folder and the app's own data (employee root, session folders) are not. */
async function realProjectFolder(storage: FileStorageManager, directory: string) {
  if (!path.isAbsolute(directory)) return null;
  const selected = await realpath(directory).catch(() => null);
  if (!selected || !(await stat(selected).catch(() => null))?.isDirectory()) return null;
  const home = await realpath(os.homedir()).catch(() => os.homedir());
  const data = await realpath(storage.userDataPath).catch(() => storage.userDataPath);
  if (selected === path.parse(selected).root || path.relative(home, selected) === '' || inside(path.relative(data, selected)))
    return null;
  return { selected, home };
}

/** The Git checkout that holds a folder: its top folder and its origin repository name. */
async function findCheckout(selected: string, home: string) {
  for (let current = selected; current !== path.parse(current).root && path.relative(home, current) !== '';) {
    const marker = await lstat(path.join(current, '.git')).catch(() => null);
    if (marker) {
      const config = marker.isDirectory() ? await readFile(path.join(current, '.git', 'config'), 'utf8').catch(() => '') : '';
      const url = /^\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+?)\s*$/m.exec(config)?.[1] ?? '';
      const repository = url.replace(/[\\/]+$/, '').split(/[\\/:]/).pop()?.replace(/\.git$/i, '') ?? '';
      return { root: current, repository };
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** The project a hand-off must start in. A chat inside a synced project uses it.
 * A chat in another copy of a synced project (for example a local Git clone of
 * the same repository) maps to that project when exactly one enabled project has
 * the folder's or repository's name. A real project folder that matches no synced
 * project stops the hand-off: the destination would have no files to start in. */
export async function requireReassignmentProject(storage: FileStorageManager, employeeId: string, sessionPath: string) {
  const session = await readSessionProject(sessionPath);
  if (!session) return;
  if (session.saved) return session.saved;
  if (!session.directory) return;
  const found = await findSyncedProjectForDirectory(storage, employeeId, session.directory);
  if (found) return found;
  const folder = await realProjectFolder(storage, session.directory);
  if (!folder) return;
  const notSynced = 'This chat works in ' + folder.selected + ', which is not a synced project on this computer. ';

  const checkout = await findCheckout(folder.selected, folder.home);
  const base = checkout?.root ?? folder.selected;
  const names = new Set([path.basename(base), checkout?.repository ?? ''].map(nameKey).filter(Boolean));
  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, getLocalSessionDeviceId()).catch(error => {
    if (error instanceof Error && error.message === 'Model account owner sign-in required') return null;
    throw error;
  });
  const records = scope ? identityRecords(await sync.engine.records(), scope)
    .filter(record => record.folder.account_group_id && record.folder.enabled) : [];
  const registry = records.length ? await sync.account.snapshot() : { groups: [] };
  // Matched by registered name only: a followed project is mounted on demand,
  // so it has no local folder to compare until it is opened below.
  const matches = new Map<string, typeof records[number]>();
  for (const record of records) {
    const group = registry.groups.find(candidate => candidate.id === record.folder.account_group_id &&
      candidate.team_id === record.folder.team_id && candidate.enabled && !candidate.deleted);
    if (group && [record.folder.name, group.name].some(name => typeof name === 'string' && names.has(nameKey(name))))
      matches.set(group.id + '\0' + (group.team_id ?? ''), record);
  }
  if (!matches.size)
    throw Error(notSynced + 'Add it to Sync, or move the work into a synced project, so the other computer has the same files. Then reassign again.');
  if (matches.size > 1)
    throw Error(notSynced + 'More than one synced project is named like it, so the right one cannot be chosen. Open the chat in the synced project folder, then reassign again.');
  const [match] = matches.values();
  const root = match.folder.role === 'follow' ? await sync.engine.appliedProjectPath(match).catch(() => null)
    : match.folder.path || sync.engine.locations(match.employeeId, match.folder.id).source;
  if (!root) throw Error('The synced project ' + match.folder.name + ' cannot be opened on this computer. Check Sync and try again.');
  const relative = path.relative(base, folder.selected);
  if (relative && !(await stat(path.join(root, relative)).catch(() => null))?.isDirectory())
    throw Error(notSynced + 'The synced project ' + match.folder.name + ' has no ' + relative.split(path.sep).join('/') +
      ' folder yet. Check Sync, then reassign again.');
  return parseReassignmentProject({
    groupId: match.folder.account_group_id,
    teamId: match.folder.team_id,
    directory: relative.split(path.sep).join('/'),
  });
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
    const directory = sync.mounts.supports(record) ? sync.mounts.status(record).directory :
      record.folder.path || sync.engine.locations(record.employeeId, record.folder.id).source;
    const root = directory && await realpath(directory).catch(() => null);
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
  if (match.record.folder.role === 'follow' && !await sync.engine.appliedProjectPath(match.record))
    throw Error('The selected synced repo has no usable snapshot. Check Sync and try again.');
  return parseReassignmentProject({
    groupId: match.record.folder.account_group_id,
    teamId: match.record.folder.team_id,
    directory: match.relative.split(path.sep).join('/'),
  });
}

export class ReassignmentProjectResolutionError extends Error {
  constructor(readonly reason: 'registration' | 'snapshot' | 'directory', message: string) {
    super(message);
  }
}

/**
 * False only when the account's project list was read and holds no enabled project with
 * this id. A failed or empty read is not an answer, so a sign-out never reads as a removal.
 */
export async function isSyncedProjectRegistered(storage: FileStorageManager, project: ReassignmentProject) {
  const registry = await folderSync(storage).account.snapshot().catch(() => null);
  if (!registry?.groups.length) return true;
  return registry.groups.some(group => group.id === project.groupId && group.team_id === project.teamId &&
    group.enabled && !group.deleted);
}

export async function resolveReassignmentProject(storage: FileStorageManager, employeeId: string, project: ReassignmentProject) {
  parseReassignmentProject(project);
  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, getLocalSessionDeviceId());
  const registry = await sync.account.snapshot();
  if (!registry.groups.some(group => group.id === project.groupId && group.team_id === project.teamId && group.enabled && !group.deleted))
    throw new ReassignmentProjectResolutionError('registration', 'The registered project is not available on the destination');
  const matches = identityRecords(await sync.engine.records(), scope).filter(({ folder }) =>
    folder.account_group_id === project.groupId && folder.team_id === project.teamId);
  // An earlier registration can leave a second record for one project. Records that
  // open the same source are interchangeable, so the chat is not stopped by them.
  const enabled = matches.filter(({ folder }) => folder.enabled);
  // A follow record's own path is a leftover replica folder; the share it opens is set by its source.
  const match = enabled.length && enabled.every(({ folder }) => folder.role === enabled[0].folder.role &&
    (folder.role === 'follow' || folder.path === enabled[0].folder.path) &&
    JSON.stringify(folder.source) === JSON.stringify(enabled[0].folder.source))
    ? enabled[0] : undefined;
  const directory = match
    ? await sync.engine.appliedProjectPath(match).catch(error => {
      throw new ReassignmentProjectAccessError(error);
    }) : null;
  if (!directory) throw new ReassignmentProjectResolutionError('snapshot', 'The registered project is not ready on the destination ('
    + (match ? 'project share is not applied on this computer'
      : matches.length === 1 ? 'local follow record is disabled'
      : matches.length + ' local records for different sources match this device identity') + ')');
  try {
    const root = await realpath(directory);
    if (!(await stat(root)).isDirectory()) throw new ReassignmentProjectResolutionError('directory', 'The synced project directory is unavailable');
    let resolved = root;
    if (project.directory) for (const part of project.directory.split('/')) {
      resolved = path.join(resolved, part);
      if (!(await lstat(resolved)).isDirectory()) throw new ReassignmentProjectResolutionError('directory', 'The synced working directory is unavailable');
    }
    const canonical = await realpath(resolved);
    const relative = path.relative(root, canonical);
    if (!inside(relative)) throw new ReassignmentProjectResolutionError('directory', 'The synced working directory leaves the registered project');
    if (process.platform === 'win32' && match?.folder.role === 'follow') {
      const selected = path.join(directory, relative);
      if (!await sync.mounts.hasWindowsDrive(employeeId, project.groupId, project.teamId, selected, project.directory))
        throw new ReassignmentProjectResolutionError('directory', 'The Windows project connection changed');
      return selected;
    }
    return canonical;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new ReassignmentProjectResolutionError('directory', 'The synced working directory is unavailable');
    if (error instanceof ReassignmentProjectResolutionError) throw error;
    throw new ReassignmentProjectAccessError(error);
  }
}

export async function describeSyncedProjectGitHost(storage: FileStorageManager, employeeId: string, binding: unknown) {
  const project = parseReassignmentProject(binding);
  if (!project) return;
  const sync = folderSync(storage);
  const scope = await sync.scope(employeeId, getLocalSessionDeviceId());
  const records = identityRecords(await sync.engine.records(), scope);
  if (!records.some(({ folder }) => folder.enabled && folder.role === 'follow' &&
    folder.account_group_id === project.groupId && folder.team_id === project.teamId)) return;
  const registry = await sync.account.snapshot();
  const group = registry.groups.find(candidate => candidate.id === project.groupId &&
    candidate.team_id === project.teamId && candidate.enabled && !candidate.deleted);
  if (!group || group.source.device_id === scope.deviceId) return;
  return `This is a synced folder, not a Git checkout. Run Git on the project's host (registered device ID: ${JSON.stringify(group.source.device_id)}) via authorized SSH. Match this ID in the current environment's SSH device inventory; do not clone the project, copy .git, or ask which checkout to use. If you cannot reach the registered host, report the exact access blocker.`;
}
