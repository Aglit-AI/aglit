import fs from 'node:fs';
import path from 'node:path';
import type { TaskReassignmentActivity } from '@aglit-ai/types';
import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import { parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { ReassignmentProject } from './task-reassignment-project';

export type ReassignmentTarget = { employeeId: string; deviceId: string; sessionId: string };
/** One staging request carries at most this much compressed snapshot (older receivers' whole limit). */
export const SINGLE_STAGE_BYTES = 16 * 1024 * 1024;
/** Size of each verified part when the receiver accepts chunked staging. */
export const STAGE_PART_BYTES = 8 * 1024 * 1024;
/** Whole compressed snapshot bound for chunked staging (native history itself stays <= 64 MiB). */
export const MAX_CHUNKED_SNAPSHOT_BYTES = 64 * 1024 * 1024;
export const MAX_STAGE_PARTS = MAX_CHUNKED_SNAPSHOT_BYTES / STAGE_PART_BYTES;
export type ReassignmentModel = { chatModel?: string; reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' };
export type TaskReassignment = {
  version: 1; requestId: string; taskId: string; ticketId?: string; sourceEmployeeId: string;
  sourceDeviceId: string; sourceSessionId: string; ownerId: string; ownerSessionId?: string;
  destination: ReassignmentTarget; fingerprint: string; reason: string;
  status: 'pending' | 'staged' | 'committed' | 'completed';
  originalStatus: string; originalWaitingReason?: string;
  updatedAt: number; retryAt?: number; error?: string; snapshotSha256?: string;
  /** The destination cannot activate. Keep the receipt until the source has resumed. */
  returning?: true;
  sourceName?: string; destinationName?: string; project?: ReassignmentProject;
  modelSettings?: ReassignmentModel;
  /** The receiver accepts UTF-8 history text, which gzip compresses better than base64 (~30% smaller measured). */
  historyText?: boolean;
  /** The receiver accepts the snapshot as verified parts, lifting the single-request 16 MiB bound. */
  chunkedStage?: boolean;
  /** After the cutover the receiver owns the lifecycle. The source record mirrors its
   * terminal state; `sourceSettledAt` ends the bounded recovery checks. */
  sourceSettledAt?: number; settleCheckAt?: number;
  /** Stable age across retries/restarts; legacy records adopt their last saved age. */
  startedAt?: number;
};

export function readReassignmentModel(model: unknown, effort: unknown): ReassignmentModel | undefined {
  if (model === undefined && effort === undefined) return undefined;
  if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(model)))
    throw Error('Invalid reassignment model');
  if (effort !== undefined && effort !== 'low' && effort !== 'medium' && effort !== 'high' && effort !== 'xhigh')
    throw Error('Invalid reassignment reasoning effort');
  return { ...(typeof model === 'string' ? { chatModel: model } : {}),
    ...(effort === undefined ? {} : { reasoningEffort: effort }) };
}

export function readTaskReassignmentConfig(sessionPath: string): {
  history: TaskReassignmentActivity[];
  useModelProxy?: boolean;
  origin?: ReassignmentTarget & { requestId: string };
} {
  try {
    const raw = fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8');
    const { value: config } = parseSessionConfigPayload<{
      taskReassignmentHistory?: unknown;
      providerSettings?: { useModelProxy?: unknown };
      reassignedFrom?: ReassignmentTarget & { requestId: string };
    }>(raw);
    const useModelProxy = config?.providerSettings?.useModelProxy;
    return {
      history: parseTaskReassignmentHistory(config?.taskReassignmentHistory),
      ...(typeof useModelProxy === 'boolean' ? { useModelProxy } : {}),
      origin: config?.reassignedFrom,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { history: [] };
    throw error;
  }
}

export function parseTaskReassignmentHistory(value: unknown): TaskReassignmentActivity[] {
  const validTarget = (target: unknown): target is TaskReassignmentActivity['source'] => {
    if (!target || typeof target !== 'object') return false;
    const entry = target as Record<string, unknown>;
    return [entry.deviceId, entry.employeeId, entry.sessionId].every(id =>
      typeof id === 'string' && id.trim().length > 0 && id.length <= 256
    ) && (entry.name === undefined || typeof entry.name === 'string' && entry.name.length <= 256);
  };
  return Array.isArray(value) ? value.filter((entry): entry is TaskReassignmentActivity =>
    entry && typeof entry.id === 'string' && entry.id.length <= 256 &&
    Number.isFinite(entry.at) && Math.abs(entry.at) <= 8.64e15 &&
    validTarget(entry.source) && validTarget(entry.destination)
  ) : [];
}

export function taskReassignmentActivity(task: TaskReassignment, at: number): TaskReassignmentActivity {
  return {
    id: task.requestId,
    at,
    source: { deviceId: task.sourceDeviceId, employeeId: task.sourceEmployeeId,
      sessionId: task.sourceSessionId, name: task.sourceName },
    destination: { ...task.destination, name: task.destinationName },
  };
}
const id = (value: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value)) throw Error('Invalid reassignment identity');
  return value;
};
export const taskReassignmentPath = (root: string, taskId: string) =>
  path.join(root, 'task-reassignments', 'outgoing', id(taskId) + '.json');
export function readTaskReassignment(root: string, taskId: string, includeReturning = false): TaskReassignment | null {
  const file = taskReassignmentPath(root, taskId);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file)
      throw Error('Invalid task reassignment record');
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskReassignment;
    if (value.version !== 1 || value.taskId !== taskId ||
        (value.returning !== undefined && value.returning !== true) ||
        !['pending', 'staged', 'committed', 'completed'].includes(value.status))
      throw Error('Invalid task reassignment record');
    return value.returning && !includeReturning ? null : value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export async function writeTaskReassignment(root: string, value: TaskReassignment) {
  const file = taskReassignmentPath(root, value.taskId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Canonical reassignment directory required');
  await replaceJsonFileDurably(file, JSON.stringify(value));
}
export function taskReassignmentTarget(root: string, taskId: string, source?: ReassignmentTarget): ReassignmentTarget | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(taskId)) return null;
  const value = readTaskReassignment(root, taskId);
  // Keep chat presentation on the source until the destination acknowledges activation.
  if (!value || value.status !== 'completed') return null;
  if (source && (value.sourceSessionId !== source.sessionId ||
      value.sourceEmployeeId !== source.employeeId || value.sourceDeviceId !== source.deviceId))
    return null;
  return value.destination;
}

export function isReassignedSourceChat(root: string, taskId: string, scope: ReassignmentTarget): boolean {
  return taskReassignmentTarget(root, taskId, scope) !== null;
}
export function assertIncomingTaskActivated(root: string, taskId: string, sessionId: string, runId?: string) {
  const file = path.join(root, 'task-reassignments', 'incoming', id(sessionId) + '.json');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file)
      throw Error('Invalid incoming task fence');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.taskId !== taskId || value.requestId !== sessionId) throw Error('Incoming task fence identity changed');
    if (value.status !== 'activated' &&
        (value.version !== 1 || value.status !== 'activating' || value.originalStatus !== 'active' ||
         value.activationRunId !== sessionId || value.activationRunId !== runId))
      throw Error('Task snapshot is staged; source ownership has not been transferred yet');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
export function assertTaskNotReassigning(root: string, taskId: string, sessionId?: string, runId?: string) {
  if (sessionId) assertIncomingTaskActivated(root, taskId, sessionId, runId);
  const value = readTaskReassignment(root, taskId);
  if (value) {
    const message = value.status === 'completed'
      ? 'This task moved to another employee. Open the receiving task to continue.'
      : 'This task is still being handed off. Your message has not reached an agent yet. Retry once the handoff settles.';
    throw Object.assign(Error(message), { code: 'task_reassigned', destination: value.destination });
  }
}
export function assertSessionNotReassigning(root: string, sessionPath: string, runId?: string) {
  const file = path.join(sessionPath, 'session-config.json');
  let config: { taskId?: string };
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (config.taskId) assertTaskNotReassigning(root, config.taskId, path.basename(sessionPath), runId);
}
