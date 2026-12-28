import { opendir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import { parseReassignmentProject, resolveReassignmentProject } from '../devices/task-reassignment-project';

// Never keep a session write fence open while waiting on a network volume.
// Share one outstanding probe across recoveries for the same employee and folder.
const pending = new Map<string, Promise<string>>();
export const projectVersion = (c: Record<string, unknown>) =>
  JSON.stringify([c.syncedProject, c.reassignedProject, c.project, c.workingDirectory]);

export async function recoveredProject(storage: FileStorageManager, employeeId: string, file: string) {
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const c = JSON.parse(raw);
  const version = projectVersion(c);
  const project = parseReassignmentProject(c.syncedProject ?? c.reassignedProject);
  const directory = c.workingDirectory || c.project;
  if (!project && typeof directory === 'string' && /[\\/]windows-drive[\\/]/i.test(directory))
    throw Error('Project alias requires a registered binding');
  if (!project && !directory) return { version, directory: undefined };
  const key = JSON.stringify([employeeId, project ?? directory]);
  let probe = pending.get(key);
  if (!probe) {
    probe = (async () => {
      const target = project ? await resolveReassignmentProject(storage, employeeId, project) : directory;
      if (typeof target !== 'string' || !path.isAbsolute(target)) throw Error('Invalid project directory');
      // A disconnected Mac share leaves an ordinary local directory behind.
      const root = target.match(/^.*\/project-mounts\/[^/]+\/aglit-smb-[a-f0-9-]{36}(?=\/|$)/i)?.[0];
      const device = root ? (await stat(root)).dev : undefined;
      if (root && device === (await stat(path.dirname(root))).dev) throw Error('Detached project');
      const handle = await opendir(target);
      try { await handle.read(); } finally { await handle.close(); }
      if (root && device !== (await stat(root)).dev) throw Error('Project changed');
      return target;
    })().finally(() => pending.delete(key));
    pending.set(key, probe);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const resolved = await Promise.race([probe, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('Project unavailable')), 5000);
    })]);
    return { version, directory: project ? resolved : undefined };
  } catch (error) {
    if (!project) throw error;
    throw Object.assign(Error('Waiting for sync'), { code: 'PROJECT_SYNC_UNAVAILABLE' });
  } finally { clearTimeout(timer); }
}

// Do not keep scheduler admission or a model slot while checking a disconnected
// workspace. Probe in the background and consume readiness exactly once.
// Normal startup revalidates the binding and permissions immediately before use.
const health = new Map<string, { retryAt: number; readyUntil: number }>();
let inFlight = 0;
export function projectReadyForRecovery(storage: FileStorageManager, employeeId: string, file: string, runId: string) {
  const key = JSON.stringify([employeeId, file, runId]);
  const now = Date.now();
  const state = health.get(key);
  if (state && state.readyUntil > now) {
    health.delete(key);
    return true;
  }
  if (inFlight >= 4 || state && state.retryAt > now) return false;
  const entry = { retryAt: Infinity, readyUntil: 0 };
  health.set(key, entry);
  inFlight++;
  void recoveredProject(storage, employeeId, file).then(result => {
    if (result.directory) entry.readyUntil = Date.now() + 30000;
  }).catch(() => undefined).finally(() => {
    inFlight--;
    entry.retryAt = Date.now() + 15000;
    setTimeout(() => {
      if (health.get(key) === entry) health.delete(key);
    }, 60000).unref();
  });
  return false;
}
