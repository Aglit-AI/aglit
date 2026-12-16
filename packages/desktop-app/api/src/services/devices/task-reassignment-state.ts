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
  /** Exact local run selected by an explicit Resume before transfer cutover. */
  resumeRunId?: string;
  sourceName?: string; destinationName?: string; project?: ReassignmentProject;
  modelSettings?: ReassignmentModel;
  /** The receiver accepts UTF-8 history text, which gzip compresses better than base64 (~30% smaller measured). */
  historyText?: boolean;
  /** Local Claude binding pinned before release. Never used as a path on either device. */
  claudeSessionId?: string;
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

const displayLabel = (value: unknown) =>
  typeof value === 'string' && value.trim() && value.length <= 128 ? value.trim() : undefined;
const labels = (modelValue: unknown, effortValue: unknown) => {
  const model = displayLabel(modelValue), reasoningEffort = displayLabel(effortValue);
  return model || reasoningEffort ? { ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) } : undefined;
};

/** What the sending chat ran, for the hand-off card. Display only. The latest reply's own
 * metadata wins; the chat's saved choice covers a chat with no reply yet. */
export function readReassignmentSourceModel(sessionPath: string): { model?: string; reasoningEffort?: string } | undefined {
  const fromReply = lastReplyModel(sessionPath);
  if (fromReply) return fromReply;
  try {
    const { value: config } = parseSessionConfigPayload<{ providerSettings?: { chatModel?: unknown; reasoningEffort?: unknown } }>(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8'));
    return labels(config?.providerSettings?.chatModel, config?.providerSettings?.reasoningEffort);
  } catch { return undefined; }
}

/** Model and reasoning on the chat's latest assistant reply, from its newest timeline chunks.
 * An unreadable timeline just leaves the hand-off card without a model. */
function lastReplyModel(sessionPath: string): { model?: string; reasoningEffort?: string } | undefined {
  try {
    const directory = path.join(sessionPath, 'timeline');
    const chunks = fs.readdirSync(directory).filter(name => /^chunk-\d+\.jsonl$/.test(name)).sort().reverse().slice(0, 3);
    for (const chunk of chunks) {
      const file = path.join(directory, chunk);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) continue;
      for (const line of fs.readFileSync(file, 'utf8').split('\n').reverse()) {
        if (!line.includes('"assistant"')) continue;
        let entry: { role?: unknown; metadata?: Record<string, unknown> };
        try { entry = JSON.parse(line); } catch { continue; }
        if (entry.role !== 'assistant') continue;
        const found = labels(entry.metadata?.model ?? entry.metadata?.chatModel,
          entry.metadata?.reasoningEffort ?? entry.metadata?.reasoning_effort);
        if (found?.model) return found;
      }
    }
  } catch { /* No timeline yet. */ }
  return undefined;
}

export function parseTaskReassignmentHistory(value: unknown): TaskReassignmentActivity[] {
  const validTarget = (target: unknown): target is TaskReassignmentActivity['source'] => {
    if (!target || typeof target !== 'object') return false;
    const entry = target as Record<string, unknown>;
    return [entry.deviceId, entry.employeeId, entry.sessionId].every(id =>
      typeof id === 'string' && id.trim().length > 0 && id.length <= 256
    ) && (entry.name === undefined || typeof entry.name === 'string' && entry.name.length <= 256) &&
      [entry.model, entry.reasoningEffort].every(label => label === undefined || displayLabel(label) !== undefined);
  };
  return Array.isArray(value) ? value.filter((entry): entry is TaskReassignmentActivity =>
    entry && typeof entry.id === 'string' && entry.id.length <= 256 &&
    Number.isFinite(entry.at) && Math.abs(entry.at) <= 8.64e15 &&
    validTarget(entry.source) && validTarget(entry.destination)
  ) : [];
}

/** Early receivers persisted the source scope before storing handoff activities. */
export function getTaskReassignmentHistory(
  config: ReturnType<typeof readTaskReassignmentConfig>,
  destination: TaskReassignmentActivity['destination'],
  createdAt?: string
) {
  if (config.history.length || config.origin?.requestId !== destination.sessionId || !createdAt) return config.history;
  return parseTaskReassignmentHistory([{
    id: destination.sessionId,
    at: new Date(createdAt).getTime(),
    source: config.origin,
    destination,
  }]);
}

export function taskReassignmentActivity(
  task: TaskReassignment, at: number, sourceModel?: { model?: string; reasoningEffort?: string },
): TaskReassignmentActivity {
  const destinationModel = task.modelSettings;
  return {
    id: task.requestId,
    at,
    source: { deviceId: task.sourceDeviceId, employeeId: task.sourceEmployeeId,
      sessionId: task.sourceSessionId, name: task.sourceName, ...sourceModel },
    destination: { ...task.destination, name: task.destinationName,
      ...(destinationModel?.chatModel ? { model: destinationModel.chatModel } : {}),
      ...(destinationModel?.reasoningEffort ? { reasoningEffort: destinationModel.reasoningEffort } : {}) },
  };
}
const id = (value: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value)) throw Error('Invalid reassignment identity');
  return value;
};
export const taskReassignmentPath = (root: string, taskId: string) =>
  path.join(root, 'task-reassignments', 'outgoing', id(taskId) + '.json');
const historicalReassignmentPath = (root: string, taskId: string, sessionId: string) =>
  path.join(root, 'task-reassignments', 'history', id(taskId), id(sessionId) + '.json');

function readReassignmentFile(file: string, taskId: string, includeReturning = false): TaskReassignment | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file)
      throw Error('Invalid task reassignment record');
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskReassignment;
    if (value.version !== 1 || value.taskId !== taskId ||
        (value.returning !== undefined && value.returning !== true) ||
        (value.resumeRunId !== undefined &&
          (typeof value.resumeRunId !== 'string' || !value.resumeRunId ||
            (value.status !== 'pending' && value.status !== 'staged'))) ||
        !['pending', 'staged', 'committed', 'completed'].includes(value.status))
      throw Error('Invalid task reassignment record');
    return value.returning && !includeReturning ? null : value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export function readTaskReassignment(root: string, taskId: string, includeReturning = false) {
  return readReassignmentFile(taskReassignmentPath(root, taskId), taskId, includeReturning);
}

const displayReceiptMisses = new Map<string, number>();
const DISPLAY_RECEIPT_MISS_TTL_MS = 5_000;
const MAX_DISPLAY_RECEIPT_MISSES = 4_096;

/** Board reads may briefly reuse an absent receipt. Lifecycle and execution fences read disk. */
export function readTaskReassignmentForDisplay(root: string, taskId: string) {
  const file = taskReassignmentPath(root, taskId);
  const now = performance.now();
  const expiresAt = displayReceiptMisses.get(file);
  if (expiresAt !== undefined && expiresAt > now) return null;
  displayReceiptMisses.delete(file);

  const receipt = readReassignmentFile(file, taskId, true);
  if (!receipt) {
    if (displayReceiptMisses.size >= MAX_DISPLAY_RECEIPT_MISSES) {
      const oldest = displayReceiptMisses.keys().next().value;
      if (oldest !== undefined) displayReceiptMisses.delete(oldest);
    }
    displayReceiptMisses.set(file, now + DISPLAY_RECEIPT_MISS_TTL_MS);
  }
  return receipt?.returning ? null : receipt;
}

export function readSessionReassignment(root: string, taskId: string, sessionId: string) {
  const active = readTaskReassignment(root, taskId);
  if (active?.sourceSessionId === sessionId) return active;
  return readReassignmentFile(historicalReassignmentPath(root, taskId, sessionId), taskId);
}

export function readCompletedSessionHandoff(root: string, taskId: string, source: ReassignmentTarget) {
  if (![taskId, source.sessionId].every(value => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value))) return null;
  const value = readSessionReassignment(root, taskId, source.sessionId);
  // Preserve the existing presentation cutover after destination activation is acknowledged.
  return value?.status === 'completed' && value.sourceSessionId === source.sessionId &&
    value.sourceEmployeeId === source.employeeId && value.sourceDeviceId === source.deviceId ? value : null;
}

export async function archiveCompletedTaskReassignment(root: string, value: TaskReassignment) {
  const file = historicalReassignmentPath(root, value.taskId, value.sourceSessionId);
  if (value.status !== 'completed') throw Error('Only completed handoffs can be archived');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Canonical reassignment history required');
  const prior = readReassignmentFile(file, value.taskId);
  if (prior && prior.requestId !== value.requestId) throw Error('Historical handoff identity changed');
  if (!prior) await replaceJsonFileDurably(file, JSON.stringify(value));
}

const completedReceiptWrites = new Map<string, Promise<unknown>>();

async function serializeCompletedReceiptWrite<T>(root: string, taskId: string, write: () => Promise<T>) {
  const key = taskReassignmentPath(root, taskId);
  const previous = completedReceiptWrites.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(write);
  completedReceiptWrites.set(key, pending);
  try {
    return await pending;
  } finally {
    if (completedReceiptWrites.get(key) === pending) completedReceiptWrites.delete(key);
  }
}

export function updateTaskReassignmentSettlement(
  root: string,
  value: TaskReassignment,
  settlement: Pick<TaskReassignment, 'settleCheckAt' | 'sourceSettledAt'>
) {
  return serializeCompletedReceiptWrite(root, value.taskId, async () => {
    const active = readTaskReassignment(root, value.taskId);
    if (active?.requestId !== value.requestId || active.status !== 'completed') return false;
    await writeTaskReassignment(root, { ...active, ...settlement });
    return true;
  });
}

export function releaseArchivedTaskReassignment(root: string, value: TaskReassignment) {
  return serializeCompletedReceiptWrite(root, value.taskId, async () => {
    const active = readTaskReassignment(root, value.taskId);
    const archived = readReassignmentFile(historicalReassignmentPath(root, value.taskId, value.sourceSessionId), value.taskId);
    if (active?.requestId !== value.requestId || active.status !== 'completed' || archived?.requestId !== value.requestId)
      throw Error('Archived handoff identity changed');
    fs.unlinkSync(taskReassignmentPath(root, value.taskId));
  });
}

export async function writeTaskReassignment(root: string, value: TaskReassignment) {
  const file = taskReassignmentPath(root, value.taskId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Canonical reassignment directory required');
  try {
    await replaceJsonFileDurably(file, JSON.stringify(value));
  } finally {
    displayReceiptMisses.delete(file);
  }
}
export function taskReassignmentTarget(root: string, taskId: string, source?: ReassignmentTarget): ReassignmentTarget | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(taskId)) return null;
  if (source) return readCompletedSessionHandoff(root, taskId, source)?.destination ?? null;
  const value = readTaskReassignment(root, taskId);
  return value?.status === 'completed' ? value.destination : null;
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
  const value = readTaskReassignment(root, taskId) ??
    (sessionId ? readSessionReassignment(root, taskId, sessionId) : null);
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
