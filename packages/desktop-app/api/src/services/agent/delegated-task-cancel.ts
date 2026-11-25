import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import type { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { readTaskReassignmentConfig } from '../devices/task-reassignment-state';

/**
 * A task that moved to another employee can be cancelled from the computer it came
 * from without an approval on the computer that now runs it (approved by Allen,
 * 2026-11-25). The exception is exactly this wide and no wider:
 *
 *  - the request arrives on the signed channel of an enrolled computer of the same
 *    team (`enrolledEmployeeTaskSourceDeviceId`),
 *  - this computer's own incoming transfer record says the task came from that
 *    computer, and its chat's transfer history names the same source employee,
 *  - the request is `update status=completed resolution=cancelled` and nothing else.
 *
 * Every other forwarded change keeps this computer's normal approval.
 */
const CANCEL_KEYS = new Set(['action', 'taskId', 'task_id', 'status', 'resolution', 'resolutionNote', 'x_aglit_ai_tool_reason']);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);

/** The task this request cancels, or null when it asks for anything else. */
export function reassignedTaskCancelId(args: Record<string, unknown> | null | undefined): string | null {
  if (!args || args.action !== 'update' || args.status !== 'completed' || args.resolution !== 'cancelled') return null;
  if (Object.keys(args).some(key => !CANCEL_KEYS.has(key))) return null;
  if (args.resolutionNote !== undefined && (typeof args.resolutionNote !== 'string' || args.resolutionNote.length > 2000)) return null;
  if (args.x_aglit_ai_tool_reason !== undefined && typeof args.x_aglit_ai_tool_reason !== 'string') return null;
  if (args.taskId !== undefined && args.task_id !== undefined && args.taskId !== args.task_id) return null;
  const taskId = args.taskId ?? args.task_id;
  return identifier(taskId) ? taskId : null;
}

export type ReassignedTaskCancelAdmission =
  | { outcome: 'admitted'; taskId: string }
  /** The task already ended here. Its result is reported unchanged, never rewritten as cancelled. */
  | { outcome: 'already_closed'; taskId: string; task: { id: string; status: string; resolution?: string; resolutionNote?: string } }
  /** This computer holds no such task: it never took the hand-off, or no longer has it. */
  | { outcome: 'missing'; taskId: string; message: string }
  | { outcome: 'refused'; taskId: string | null; status: 400 | 403 | 409; message: string };

type IncomingRecord = { version?: unknown; requestId?: unknown; taskId?: unknown; sourceDeviceId?: unknown;
  employeeId?: unknown; status?: unknown };
function readIncoming(root: string, requestId: string): IncomingRecord | null {
  const file = path.join(root, 'task-reassignments', 'incoming', requestId + '.json');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file) return null;
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as IncomingRecord : null;
  } catch { return null; }
}

export async function admitReassignedTaskCancel(storage: FileStorageManager, employeeId: string,
  args: Record<string, unknown>, source: { deviceId: string; employeeId: string }): Promise<ReassignedTaskCancelAdmission> {
  const taskId = reassignedTaskCancelId(args);
  if (!taskId || !identifier(source.deviceId) || !identifier(source.employeeId))
    return { outcome: 'refused', taskId, status: 400, message: 'Only a cancel of a reassigned task can be sent this way.' };
  const task = await container.resolve(TaskService).getTaskForLifecycle(taskId);
  if (!task) return { outcome: 'missing', taskId,
    message: 'Task not found: this computer does not hold task ' + taskId + '. It never took the hand-off, or no longer has it.' };
  const refused = (status: 403 | 409, message: string): ReassignedTaskCancelAdmission => ({ outcome: 'refused', taskId, status, message });
  const sessionId = task.chatSessionId;
  if (getTaskDefinitionEmployeeId(task) !== employeeId || !identifier(sessionId))
    return refused(403, 'This task was not handed to this employee by the requesting computer.');
  const incoming = readIncoming(storage.userDataPath, sessionId);
  if (!incoming || incoming.version !== 1 || incoming.requestId !== sessionId || incoming.taskId !== taskId ||
      incoming.employeeId !== employeeId || incoming.sourceDeviceId !== source.deviceId)
    return refused(403, 'This task was not handed to this employee by the requesting computer.');
  if (incoming.status !== 'activated')
    return refused(409, 'This computer has not taken over the task yet; cancel it on the computer it came from.');
  // The chat keeps who handed the task over. A record that names another employee
  // or another computer refuses; older chats without it rest on the transfer record.
  const transfer = readTaskReassignmentConfig(resolveSessionPath(storage, { sessionId, employeeId }));
  const recorded = transfer.history.find(entry => entry.id === sessionId)?.source ??
    (transfer.origin?.requestId === sessionId ? transfer.origin : undefined);
  if (recorded && (recorded.deviceId !== source.deviceId || recorded.employeeId !== source.employeeId))
    return refused(403, 'This task was not handed to this employee by the requesting employee.');
  const status: string = task.status;
  if (status === 'completed' || status === 'cancelled') {
    const { resolution, resolutionNote } = task as { resolution?: unknown; resolutionNote?: unknown };
    return { outcome: 'already_closed', taskId, task: { id: task.id, status,
      ...(typeof resolution === 'string' ? { resolution } : {}),
      ...(typeof resolutionNote === 'string' ? { resolutionNote: resolutionNote.slice(0, 2000) } : {}) } };
  }
  return { outcome: 'admitted', taskId };
}

const MAX_AUDIT_BYTES = 5 * 1024 * 1024;
/** Device-owned, append-only: who cancelled a moved task from its original computer. */
export function recordReassignedTaskCancel(profile: string, entry: {
  outcome: 'admitted' | 'already_closed' | 'missing' | 'refused'; taskId: string | null; employeeId: string;
  sourceDeviceId: string; sourceEmployeeId: string; requester: string; detail?: string;
}): void {
  const line = JSON.stringify({ at: new Date().toISOString(), event: 'reassigned_task_cancel', ...entry,
    ...(entry.detail ? { detail: entry.detail.slice(0, 300) } : {}) }) + '\n';
  try {
    const file = path.join(profile, 'security', 'reassigned-task-cancel-audit.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fs.statSync(file).size + line.length > MAX_AUDIT_BYTES) fs.renameSync(file, file + '.1'); } catch { /* New file. */ }
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.warn('[ReassignedTaskCancel] Audit entry not written:', error instanceof Error ? error.message : 'unknown');
  }
  console.info('[ReassignedTaskCancel] ' + entry.outcome + ' task=' + entry.taskId + ' sourceDevice=' + entry.sourceDeviceId);
}
