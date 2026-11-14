import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';

export type ReassignmentTarget = { employeeId: string; deviceId: string; sessionId: string };
export type TaskReassignment = {
  version: 1; requestId: string; taskId: string; sourceEmployeeId: string;
  sourceDeviceId: string; sourceSessionId: string; ownerId: string; ownerSessionId?: string;
  destination: ReassignmentTarget; fingerprint: string; reason: string;
  status: 'pending' | 'staged' | 'committed' | 'completed';
  originalStatus: string; updatedAt: number; retryAt?: number; error?: string; snapshotSha256?: string;
};
const id = (value: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value)) throw Error('Invalid reassignment identity');
  return value;
};
export const taskReassignmentPath = (root: string, taskId: string) =>
  path.join(root, 'task-reassignments', 'outgoing', id(taskId) + '.json');
export function readTaskReassignment(root: string, taskId: string): TaskReassignment | null {
  const file = taskReassignmentPath(root, taskId);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file)
      throw Error('Invalid task reassignment record');
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskReassignment;
    if (value.version !== 1 || value.taskId !== taskId ||
        !['pending', 'staged', 'committed', 'completed'].includes(value.status))
      throw Error('Invalid task reassignment record');
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export async function writeTaskReassignment(root: string, value: TaskReassignment) {
  const file = taskReassignmentPath(root, value.taskId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Canonical reassignment directory required');
  await replaceJsonFileDurably(file, JSON.stringify(value));
}
export function taskReassignmentTarget(root: string, taskId: string): ReassignmentTarget | null {
  const value = readTaskReassignment(root, taskId);
  return value && ['committed', 'completed'].includes(value.status) ? value.destination : null;
}
const activation = new AsyncLocalStorage<string>();
export function withTaskReassignmentActivation<T>(root: string, taskId: string, sessionId: string, work: () => Promise<T>) {
  return activation.run(JSON.stringify([root, taskId, sessionId]), work);
}
export function assertIncomingTaskActivated(root: string, taskId: string, sessionId: string) {
  const file = path.join(root, 'task-reassignments', 'incoming', id(sessionId) + '.json');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file)
      throw Error('Invalid incoming task fence');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.taskId !== taskId || value.requestId !== sessionId) throw Error('Incoming task fence identity changed');
    if (value.status !== 'activated' && activation.getStore() !== JSON.stringify([root, taskId, sessionId]))
      throw Error('Task snapshot is staged; source ownership has not been transferred yet');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
export function assertTaskNotReassigning(root: string, taskId: string, sessionId?: string) {
  if (sessionId) assertIncomingTaskActivated(root, taskId, sessionId);
  const value = readTaskReassignment(root, taskId);
  if (value) throw Object.assign(Error('Task execution moved or is moving to another employee. Use its reassigned task/chat.'), {
    code: 'task_reassigned', destination: value.destination,
  });
}
export function assertSessionNotReassigning(root: string, sessionPath: string) {
  const file = path.join(sessionPath, 'session-config.json');
  let config: { taskId?: string };
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (config.taskId) assertTaskNotReassigning(root, config.taskId, path.basename(sessionPath));
}
