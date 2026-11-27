import type { P1FileOutput } from '@aglit-ai/types';
import { p1_fileTools } from '../../../generated/tool-client';

export type ProjectDirectory = Extract<P1FileOutput, { action: 'browse' }>;
export const projectName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;

const isSystemProjectName = (name: string) =>
  name.startsWith('_') || /^provider accounts(?: \([0-9a-f]+\))?$/i.test(name) || /\bcredentials$/i.test(name);

export const isVisibleProjectDirectory = (path: string, name = projectName(path)) =>
  !isSystemProjectName(name) && !isSystemProjectName(projectName(path));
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
  return data as ProjectDirectory;
}
