import type { P1FileOutput } from '@aglit-ai/types';
import { p1_fileTools } from '../../../generated/tool-client';

export type ProjectDirectory = Extract<P1FileOutput, { action: 'browse' }>;
export const projectName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;

const isSystemProjectName = (value: string) => {
  const name = value.trim();
  return name.startsWith('.') || name.startsWith('_') || /^provider accounts(?: \([0-9a-f]+\))?$/i.test(name) || /\bcredentials$/i.test(name);
};

export const isVisibleProjectDirectory = (path: string, name = projectName(path)) =>
  !isSystemProjectName(name) && !path.split(/[\\/]/).some(isSystemProjectName);

export function isVisibleRegisteredProject(project: { id: string; name: string; path: string; requires_mount?: boolean }) {
  if (isVisibleProjectDirectory(project.path, project.name)) return true;
  if (project.requires_mount !== true || isSystemProjectName(project.name)) return false;
  // A registered follower can point at a private placeholder until its project is opened by ID.
  const parts = project.path.split(/[\\/]/).filter(Boolean);
  const [app, drive, state, employee, binding, source] = parts.slice(-6);
  return app === '.aglit-ai' && /^drive(?:-dev|-staging)?$/.test(drive) && state === 'state' &&
    /^[a-z0-9][a-z0-9_.-]*$/i.test(employee) && binding.startsWith(`${project.id}.`) && source === 'source' &&
    !parts.slice(0, -6).some(isSystemProjectName);
}

export const projectSeparator = (path: string) => path.includes('\\') ? '\\' : '/';
export function directoryCompletionQuery(input: string) {
  const value = input.trimStart();
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  if (index < 0) return { parent: value === '~' ? '~' : undefined, prefix: value === '~' ? '' : value };
  const rootLength = /^[A-Za-z]:[\\/]/.test(value) ? 3 : 1;
  return { parent: value.slice(0, Math.max(index, rootLength)), prefix: value.slice(index + 1) };
}
export async function browseProject(employeeId: string, path?: string): Promise<ProjectDirectory> {
  const result = await p1_fileTools.file({ action: 'browse', ...(path ? { path } : {}) }, 'Browse project folders from Console', {
    employeeId, sessionId: 'hidden', source: 'user', userInitiated: true, userHidden: true,
  });
  if (!result.success) throw Error(result.error || 'Couldn’t open this folder.');
  const data = result.data;
  if (!data || !('directories' in data) || !Array.isArray(data.directories) || !('path' in data) || typeof data.path !== 'string' || !('parent' in data) || typeof data.parent !== 'string')
    throw Error('This computer needs an update to browse folders.');
  if (!isVisibleProjectDirectory(data.path)) throw Error('Choose a project folder outside system folders.');
  return { ...data, directories: data.directories.filter(folder => isVisibleProjectDirectory(folder.path, folder.name)) } as ProjectDirectory;
}
